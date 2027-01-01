/** Deleting an account erases the person's attendance and keeps their work records under «النظام». */
export const SYSTEM_ACCOUNT = "__system__";

type Query = { query(text: string, values?: unknown[]): Promise<{ rows: any[] }> };

// Order matters: correction logs describe the events and sessions removed after them.
const ATTENDANCE_TABLES = [
  "attendance_correction_logs", "attendance_events", "attendance_day_exceptions", "attendance_sessions",
  "user_shift_assignments", "user_violations", "employee_salaries",
];

/** Must run inside a transaction. Returns false when the account no longer exists. */
export async function deleteUserAccount(tx: Query, id: number): Promise<boolean> {
  if (!(await tx.query("SELECT 1 FROM users WHERE id=$1 FOR UPDATE", [id])).rows.length) return false;
  await tx.query(`INSERT INTO users(username,display_name,display_name_ar,status,is_system_user,include_in_attendance)
    VALUES($1,'System','النظام','inactive',true,false) ON CONFLICT(username) DO NOTHING`, [SYSTEM_ACCOUNT]);
  const system: number = (await tx.query("SELECT id FROM users WHERE username=$1 AND is_system_user", [SYSTEM_ACCOUNT])).rows[0]?.id;
  if (!system || system === id) throw new Error("The reserved system account is unavailable");

  for (const table of ATTENDANCE_TABLES) await tx.query(`DELETE FROM ${table} WHERE user_id=$1`, [id]);

  // Request de-duplication keys are unique per actor.
  await tx.query(`DELETE FROM factory_operations a WHERE actor_id=$1
    AND EXISTS(SELECT 1 FROM factory_operations b WHERE b.actor_id=$2 AND b.request_id=a.request_id)`, [id, system]);
  await tx.query("UPDATE customers SET sales_rep_id=NULL WHERE sales_rep_id=$1", [id]);

  // Every other "who did it" column moves to the system account, including tables added later.
  // user_id / recipient / sender rows belong to the person and follow the database's own delete rules.
  const references = (await tx.query(`SELECT format('%s',c.conrelid::regclass) "table",format('%I',a.attname) "column"
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND c.confrelid='users'::regclass
      AND a.attname NOT IN ('user_id','recipient_id','sender_id','sales_rep_id')`)).rows as { table: string; column: string }[];
  for (const { table, column } of references)
    await tx.query(`UPDATE ${table} SET ${column}=$2 WHERE ${column}=$1`, [id, system]);

  // Touching old rolls must not publish them as new work in production monitoring.
  await tx.query("DELETE FROM factory_production_events WHERE transaction_id=pg_current_xact_id()");

  await tx.query("DELETE FROM users WHERE id=$1", [id]);
  return true;
}
