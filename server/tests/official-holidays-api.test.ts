import { jest, beforeAll, afterAll, beforeEach, test, expect } from "@jest/globals";
import type { Server } from "node:http";
import express from "express";

const mockStore = new Map<string, { value: string; updated_by: number | null; updated_at: Date }>();

jest.mock("../db", () => {
  const makeDb = () => ({
    execute: jest.fn(async () => ({ rows: [] })),
    select: jest.fn((shape?: Record<string, unknown>) => ({
      from: jest.fn(() => ({
        where: jest.fn(() => {
          const resolveRows = () => {
            const keys = ["official_holidays_approved", "official_holidays_draft", "attendance_session_policy", "weekly_holiday_day", "overtime_factor", "enable_holiday_overtime"];
            if (shape && "nameAr" in shape) {
              return [{ nameAr: "المدير المعتمد", name: "Approver", username: "approver" }];
            }
            if (shape && "key" in shape) {
              return keys
                .filter((key) => mockStore.has(key))
                .map((key) => {
                  const row = mockStore.get(key)!;
                  return { key, value: row.value, updatedAt: row.updated_at, updatedBy: row.updated_by };
                });
            }
            if (shape && "value" in shape) {
              const row = mockStore.get("official_holidays_approved");
              return row ? [{ value: row.value }] : [];
            }
            return [];
          };
          const rows = resolveRows();
          const result: any = Promise.resolve(rows);
          result.limit = jest.fn(async () => rows.slice(0, 1));
          return result;
        }),
      })),
    })),
    insert: jest.fn(() => ({
      values: jest.fn((vals: any) => ({
        onConflictDoUpdate: jest.fn(async () => {
          mockStore.set(vals.setting_key, {
            value: vals.setting_value,
            updated_by: vals.updated_by ?? null,
            updated_at: vals.updated_at ?? new Date(),
          });
        }),
      })),
    })),
    transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => fn(makeDb())),
  });
  return { db: makeDb() };
});

jest.mock("../auth", () => {
  const permit = (...keys: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.user?.permissions.some((key) => keys.includes(key)) ? next() : res.status(403).json({ message: "Forbidden" });
  return { requireAnyPermission: permit };
});

import factoryAttendanceRouter from "../factory-attendance";

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = Number(req.header("x-user"));
    if (id) {
      req.user = {
        id,
        permissions: (req.header("x-permissions") ?? "").split(",").filter(Boolean),
      } as never;
    }
    next();
  });
  app.use("/factory-attendance", factoryAttendanceRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(() => {
  mockStore.clear();
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

const settingsHeaders = { "content-type": "application/json", "x-user": "10", "x-permissions": "manage_settings" };
const approverHeaders = { "content-type": "application/json", "x-user": "20", "x-permissions": "approve_official_holidays" };
const basicUserHeaders = { "content-type": "application/json", "x-user": "30", "x-permissions": "view_hr" };

test("enforces separate approval permission and preview-hash verification for official holidays", async () => {
  // Unrelated user cannot view
  const forbidden = await fetch(`${base}/factory-attendance/official-holidays`, { headers: basicUserHeaders });
  expect(forbidden.status).toBe(403);

  // Settings manager can save draft and preview, but CANNOT approve
  const saveRes = await fetch(`${base}/factory-attendance/official-holidays/draft`, {
    method: "PUT",
    headers: settingsHeaders,
    body: JSON.stringify({
      holidays: [
        { id: "nat-2026", type: "national_day", startDate: "2026-09-23", endDate: "2026-09-23" },
        { id: "eid-2026", type: "eid_al_fitr", startDate: "2026-09-24", endDate: "2026-09-25" },
      ],
    }),
  });
  expect(saveRes.status).toBe(200);
  const saved = (await saveRes.json()) as any;
  expect(saved.hasPendingDraft).toBe(true);
  expect(saved.canEditDraft).toBe(true);
  expect(saved.canApprove).toBe(false);

  const previewRes = await fetch(`${base}/factory-attendance/official-holidays/preview`, {
    method: "POST",
    headers: settingsHeaders,
    body: JSON.stringify({}),
  });
  expect(previewRes.status).toBe(200);
  const preview = (await previewRes.json()) as any;
  expect(preview.totalDays).toBe(3);
  expect(preview.overlappingRestDays).toBe(1); // 2026-09-25 is Friday
  expect(preview.addedDates).toEqual(["2026-09-23", "2026-09-24", "2026-09-25"]);

  // Settings manager trying to approve is rejected with 403
  const denyApprove = await fetch(`${base}/factory-attendance/official-holidays/approve`, {
    method: "POST",
    headers: settingsHeaders,
    body: JSON.stringify({ draftHash: preview.draftHash }),
  });
  expect(denyApprove.status).toBe(403);

  // Approver-only user CANNOT edit draft or main factory settings
  const denyDraft = await fetch(`${base}/factory-attendance/official-holidays/draft`, {
    method: "PUT",
    headers: approverHeaders,
    body: JSON.stringify({ holidays: [] }),
  });
  expect(denyDraft.status).toBe(403);

  const denyMainSettings = await fetch(`${base}/factory-attendance`, { headers: approverHeaders });
  expect(denyMainSettings.status).toBe(403);

  // Approver trying to approve with stale hash is rejected with 409
  const staleApprove = await fetch(`${base}/factory-attendance/official-holidays/approve`, {
    method: "POST",
    headers: approverHeaders,
    body: JSON.stringify({ draftHash: "0".repeat(64) }),
  });
  expect(staleApprove.status).toBe(409);

  // Approver approves with exact previewed draftHash
  const approveRes = await fetch(`${base}/factory-attendance/official-holidays/approve`, {
    method: "POST",
    headers: approverHeaders,
    body: JSON.stringify({ draftHash: preview.draftHash }),
  });
  expect(approveRes.status).toBe(200);
  const approvedState = (await approveRes.json()) as any;
  expect(approvedState.approved.approvedRevision).toBe(1);
  expect(approvedState.approved.approvedBy).toBe(20);
  expect(approvedState.approved.holidays).toHaveLength(2);
  expect(approvedState.hasPendingDraft).toBe(false);
});
