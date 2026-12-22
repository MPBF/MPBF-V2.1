import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { attendance_sessions } from "../shared/schema";
import { db } from "./db";
import { logSafeError } from "./utils/safe-error-log";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Caller holds the same per-user lock as punches and corrections. No fake checkout. */
export async function expireAttendanceForUser(tx: Transaction, userId: number, now: Date) {
  await tx.update(attendance_sessions).set({ session_status: "missing_checkout", closed_at: now })
    .where(and(eq(attendance_sessions.user_id, userId), isNull(attendance_sessions.check_out_at),
      eq(attendance_sessions.session_status, "open"), lt(attendance_sessions.window_end_at, now)));
}

export async function reconcileAttendanceSessions(userId?: number) {
  const pending = userId === undefined
    ? await db.selectDistinct({ userId: attendance_sessions.user_id }).from(attendance_sessions)
      .where(and(isNull(attendance_sessions.check_out_at), eq(attendance_sessions.session_status, "open"),
        lt(attendance_sessions.window_end_at, new Date()))).orderBy(attendance_sessions.user_id).limit(100)
    : [{ userId }];
  for (const entry of pending) await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${18497}, ${entry.userId})`);
    await expireAttendanceForUser(tx, entry.userId, new Date());
  });
}

export function startAttendanceSessionExpiry() {
  let stopped = false, running = false;
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try { await reconcileAttendanceSessions(); }
    catch (error) { logSafeError(error); }
    finally { running = false; }
  };
  const timer = setInterval(() => void run(), 60_000);
  timer.unref();
  // Defer the initial sweep so autoscale cold-start requests and healthchecks
  // do not compete with background expiry transactions during boot.
  const initialTimer = setTimeout(() => void run(), 15_000);
  initialTimer.unref();
  return () => { stopped = true; clearTimeout(initialTimer); clearInterval(timer); };
}
