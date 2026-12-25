import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const dispatch = jest.fn(async (..._args: unknown[]) => {});
jest.mock("../integrations/webhooks", () => ({ dispatchWebhookEvent: (...args: unknown[]) => dispatch(...args) }));

import { setWebhookDatabase } from "../integrations/events";
import { mutate, queueEvent, type Connection, type ConnectionPool } from "../production/core";

const actor = { id: 1 } as Parameters<typeof mutate>[1];
const input = { request_id: "request-1" };

/** Minimal stand-in that remembers the saved operation, like factory_operations. */
function fakePool(): ConnectionPool {
  let saved: unknown;
  const connection: Connection = {
    async query(text, values) {
      if (text.startsWith("SELECT operation")) return { rows: saved ? [saved] : [] };
      if (text.startsWith("INSERT INTO factory_operations"))
        saved = { operation: values![2], fingerprint: values![3], result: JSON.parse(values![4]) };
      return { rows: [] };
    },
    release() {},
  };
  return { connect: async () => connection };
}

describe("outbound webhook events", () => {
  beforeEach(() => {
    dispatch.mockClear();
    setWebhookDatabase({} as Parameters<typeof setWebhookDatabase>[0]);
  });

  it("sends once after commit and not again when the request is replayed", async () => {
    const pool = fakePool();
    const action = async (tx: Connection) => {
      queueEvent(tx, "production.roll_recorded", { roll_id: 7 });
      expect(dispatch).not.toHaveBeenCalled();
      return { ok: true };
    };
    await mutate(pool, actor, "film:1", input, action);
    await mutate(pool, actor, "film:1", input, action);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0].slice(1)).toEqual(["production.roll_recorded", { roll_id: 7 }]);
  });

  it("sends nothing when the change is rolled back", async () => {
    await expect(mutate(fakePool(), actor, "film:1", input, async tx => {
      queueEvent(tx, "production.roll_recorded", { roll_id: 7 });
      throw new Error("rejected");
    })).rejects.toThrow("rejected");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("never fails the business operation when delivery fails", async () => {
    dispatch.mockRejectedValueOnce(new Error("offline"));
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(mutate(fakePool(), actor, "film:1", input, async tx => {
      queueEvent(tx, "production.roll_recorded", { roll_id: 7 });
      return { ok: true };
    })).resolves.toEqual({ ok: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
