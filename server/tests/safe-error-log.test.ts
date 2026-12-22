import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import express, { type Request, type Response, type NextFunction } from "express";

import { apiErrorHandler } from "../middleware/api-error-handler";
import { logSafeError, safeErrorCode } from "../utils/safe-error-log";

// Entirely synthetic canaries: never load the app, database, or environment.
const canaries = ["SYNTHETIC_CUSTOMER", "0559876543", "876543.21", "synthetic-secret-token"];
const sql = `insert into customers (name, phone, balance, token) values ($1,$2,$3,$4)
params: ${canaries.join(",")}`;

describe("central error logging privacy", () => {
  let errorLog: jest.SpiedFunction<typeof console.error>;
  beforeEach(() => {
    errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { jest.restoreAllMocks(); });

  function recorded() {
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0]).toHaveLength(1);
    const output = errorLog.mock.calls[0][0];
    expect(typeof output).toBe("string");
    for (const value of [...canaries, "insert into", "params:", "customers", "$1"]) {
      expect(output).not.toContain(value);
    }
    const entry = JSON.parse(output);
    expect(Object.keys(entry).sort()).toEqual(["code", "event", "traceId"]);
    expect(entry.traceId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(output.length).toBeLessThan(150);
    return entry;
  }

  test("projects only a recognized code from a nested ORM/database error", () => {
    const databaseError = Object.assign(new Error(sql), {
      code: "23505", detail: sql, query: sql, parameters: canaries,
    });
    const error = new Error(sql, { cause: new Error(sql, { cause: databaseError }) });
    error.stack = sql;
    const traceId = logSafeError(error);
    expect(recorded()).toEqual({ event: "api_error", code: "23505", traceId });
  });

  test("never truncates-and-logs long SQL or its parameter tail", () => {
    logSafeError(new Error(`${sql.repeat(10_000)}\n${canaries.join(" ")}`));
    expect(recorded().code).toBe("UNKNOWN_ERROR");
  });

  test.each([sql, null, undefined, 87654321, { message: sql, code: "0559876543" },
    { code: "TOKEN", cause: { code: "23505\n" + sql } }])(
    "does not serialize arbitrary thrown values or unknown codes (%#)", (error) => {
      logSafeError(error);
      expect(recorded().code).toBe("UNKNOWN_ERROR");
    },
  );

  test("does not call getters or serialization hooks", () => {
    const trap = jest.fn(() => { throw new Error(sql); });
    const error = { get message() { return trap(); }, get code() { return trap(); },
      get cause() { return trap(); }, toJSON: trap, toString: trap };
    logSafeError(error);
    expect(recorded().code).toBe("UNKNOWN_ERROR");
    expect(trap).not.toHaveBeenCalled();
  });

  test("bounds cause traversal and tolerates cycles and hostile proxies", () => {
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(safeErrorCode(cyclic)).toBe("UNKNOWN_ERROR");
    const trap = jest.fn(() => { throw new Error(sql); });
    expect(safeErrorCode(new Proxy({}, { getOwnPropertyDescriptor: trap }))).toBe("UNKNOWN_ERROR");
    let deep: unknown = { code: "23505" };
    for (let i = 0; i < 100; i++) deep = { cause: deep };
    expect(safeErrorCode(deep)).toBe("UNKNOWN_ERROR");
    expect(safeErrorCode({ code: sql, cause: { code: "40P01" } })).toBe("40P01");
  });

  test("generates distinct trace IDs and sanitizes startup failures too", () => {
    const first = logSafeError(new Error(sql), "server_start_error");
    const entry = recorded();
    expect(entry.event).toBe("server_start_error");
    errorLog.mockClear();
    const second = logSafeError(new Error(sql));
    expect(recorded().traceId).toBe(second);
    expect(second).not.toBe(first);
  });

  describe("actual Express error boundary without application services", () => {
    let server: http.Server;
    let baseUrl: string;
    let thrown: unknown;

    beforeAll(async () => {
      const app = express();
      app.use((_req: Request, _res: Response, next: NextFunction) => next(thrown));
      app.use(apiErrorHandler);
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });

    test("returns the same safe internal error and correlates the log using a server-generated header", async () => {
      thrown = new Error(sql, { cause: { code: "23505", detail: sql } });
      const response = await fetch(baseUrl + "/api/orders?private=" + canaries[0], {
        headers: { "X-Error-Trace-Id": canaries[3], "X-Request-Id": canaries[2] },
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ message: "حدث خطأ داخلي", code: "23505" });
      expect(response.headers.get("X-Error-Trace-Id")).toBe(recorded().traceId);
    });

    test.each([401, 403])("preserves the safe authorization response (%i) without logging server error noise", async (status) => {
      thrown = Object.assign(new Error("غير مصرح"), { status });
      const response = await fetch(baseUrl + "/api/private");
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ message: "غير مصرح" });
      expect(errorLog).not.toHaveBeenCalled();
    });

    test("preserves validation details without logging them as server errors", async () => {
      const issues = [{ code: "custom", path: ["name"], message: "قيمة غير صالحة" }];
      thrown = { name: "ZodError", issues, message: sql };
      const response = await fetch(baseUrl + "/api/orders");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "البيانات المدخلة غير صالحة", details: issues });
      expect(errorLog).not.toHaveBeenCalled();
    });

    test("preserves the started-production protection response without logging server error noise", async () => {
      thrown = new Error(sql, { cause: { code: "P0011" } });
      const response = await fetch(baseUrl + "/api/orders");
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: "لا يمكن تعديل خطة أو حالة أمر بدأ تنفيذه أو حذف سجلاته؛ استخدم إجراءات الإنتاج",
        message_en: "A started production plan cannot be edited or deleted. Use the production actions.",
      });
      expect(errorLog).not.toHaveBeenCalled();
    });

    test.each([
      ["tax_number_length", "الرقم الضريبي يجب أن يتكون من 10 إلى 20 رقماً فقط", "Tax number must contain 10 to 20 digits only."],
      ["unified_number_format", "الرقم الموحد يجب أن يتكون من 10 أرقام ويبدأ بالرقم 7", "Unified number must be 10 digits starting with 7."],
      ["other_constraint", "بعض القيم المدخلة لا تطابق شروط البيانات المسموح بها", "Some entered values do not satisfy the allowed data constraints."],
    ])("maps PostgreSQL 23514 (%s) to a clear 400 response without logging server error noise", async (constraint, message, message_en) => {
      thrown = new Error(sql, { cause: { code: "23514", constraint } });
      const response = await fetch(baseUrl + "/api/customers");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message, message_en });
      expect(errorLog).not.toHaveBeenCalled();
    });

    test.each([["/api/orders", "16"], ["/api/customer-products/1", "16"], ["/api/other", "10"]])(
      "preserves payload-size response for %s without logging server error noise", async (path, limit) => {
        thrown = Object.assign(new Error(sql), { status: 413 });
        const response = await fetch(baseUrl + path);
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
          message: `حجم البيانات أكبر من الحد المسموح به (${limit} ميجابايت)`,
        });
        expect(errorLog).not.toHaveBeenCalled();
      },
    );
  });

  test("logs safely without writing headers after the response has started", () => {
    const res = { headersSent: true, setHeader: jest.fn(), status: jest.fn() };
    apiErrorHandler(new Error(sql), {} as Request, res as unknown as Response, jest.fn());
    recorded();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
