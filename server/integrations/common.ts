import type { NextFunction, Request, Response } from "express";
export interface Queryable { query(text: string, values?: any[]): Promise<{ rows: any[] }> }
export interface Client extends Queryable { release(): void }
export interface Database extends Queryable { connect(): Promise<Client> }
export function httpError(status: number, message: string, message_en: string) {
  return Object.assign(new Error(message), { status, message_en });
}
export const endpoint = (action: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { void action(req, res).catch(next); };
export async function audit(db: Queryable, actor: number | null, action: string, resource: string) {
  await db.query("INSERT INTO integration_audit(actor_id,action,resource) VALUES($1,$2,$3)", [actor, action, resource]);
}
export async function transaction<T>(db: Database, action: (client: Client) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}
