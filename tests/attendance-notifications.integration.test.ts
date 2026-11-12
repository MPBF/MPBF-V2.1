import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import express from "express";
import { createNotificationsRouter } from "../server/notifications/routes";
import { dispatchOne } from "../server/notifications/delivery";
import { GraphError, type GraphCall } from "../server/notifications/provider";
import { attendanceBatchId, attendanceDispatchAllowed, attendanceEligible, collectAttendanceCandidates,
  enqueueAttendanceCandidate, readAttendanceSettings, reminderDue, runAttendanceNotifications,
  saveAttendanceSettings, shiftBounds, type AttendanceCandidate } from "../server/notifications/attendance";
import type { Database } from "../server/integrations/common";
jest.mock("../server/db", () => ({ pool: {} }));
jest.mock("../server/auth", () => ({
  requireAnyPermission: (...grants: string[]) => (req: any, res: any, next: any) =>
    grants.some(p => req.user?.permissions.includes(p)) ? next() : res.sendStatus(403),
}));
const socket = process.env.NOTIFICATIONS_TEST_SOCKET;
if (socket && !/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable local PostgreSQL socket required");
const now = new Date("2026-11-12T15:30:30Z");
const bounds = shiftBounds("2026-11-12","19:00","03:00");
const candidate: AttendanceCandidate = {user_id:2,assignment_id:1,shift_date:"2026-11-12",...bounds,kind:"start",event_at:bounds.start_at};
const config = {enabled:true,confirmations:true,reminders:true,start_minutes:30,end_minutes:15,
  check_in_template:1,check_out_template:1,start_template:1,end_template:1};
describe("attendance notification clock and keys", () => {
  it("keeps overnight shift date and advances only the actual end timestamp", () => {
    expect(bounds).toEqual({start_at:"2026-11-12T16:00:00.000Z",end_at:"2026-11-13T00:00:00.000Z"});
  });
  it("uses stable occurrence keys across configuration changes and distinct keys per event", () => {
    expect(attendanceBatchId({...candidate})).toBe(attendanceBatchId(candidate));
    expect(attendanceBatchId({...candidate,kind:"end"})).not.toBe(attendanceBatchId(candidate));
  });
  it("does not catch up stale or preactivation reminders", () => {
    const settings = {...config,activated_at:"2026-11-11T00:00:00Z"};
    expect(reminderDue(candidate,settings,now)).toBe(true);
    expect(reminderDue(candidate,settings,new Date("2026-11-12T15:29:59Z"))).toBe(false);
    expect(reminderDue(candidate,settings,new Date("2026-11-12T15:32:00Z"))).toBe(false);
    expect(reminderDue(candidate,{...settings,activated_at:now.toISOString()},now)).toBe(false);
  });
});
(socket ? describe : describe.skip)("attendance automation on isolated PostgreSQL", () => {
  let pool: Pool, db: Database, server: ReturnType<ReturnType<typeof express>["listen"]>, origin: string;
  const schema = `attendance_notification_test_${process.pid}`;
  beforeAll(async () => {
    pool = new Pool({host:socket!,port:5432,database:"postgres",user:"runner",options:`-c search_path=${schema}`,max:5});
    db = pool as unknown as Database;
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE roles(id int PRIMARY KEY,permissions json);
      CREATE TABLE users(id int PRIMARY KEY,username text,display_name text,display_name_ar text,phone text,status text,role_id int);
      CREATE TABLE shift_definitions(id text PRIMARY KEY,start_time text,end_time text,is_active boolean);
      CREATE TABLE user_shift_assignments(id int PRIMARY KEY,user_id int,shift_id text,assigned_at timestamptz,unassigned_at timestamptz);
      CREATE TABLE administrative_requests(id serial PRIMARY KEY,user_id int,type text,status text,leave_start_date date,leave_end_date date);
      CREATE TABLE attendance_sessions(id serial PRIMARY KEY,user_id int,shift_assignment_id int,shift_date date,
        shift_start_at timestamptz,shift_end_at timestamptz,check_in_at timestamptz,check_out_at timestamptz);`);
    await pool.query(readFileSync("migrations/0024_notifications_integrations.sql","utf8"));
    await pool.query(readFileSync("migrations/0025_attendance_notifications.sql","utf8"));
    const app = express();
    app.use(express.json());
    app.use((req: any,_res,next) => {req.user={id:1,permissions:JSON.parse(String(req.headers["x-permissions"] || '["admin"]'))};next();});
    app.use("/notifications",createNotificationsRouter(db));
    app.use((e: any,_req: any,res: any,_next: any) => res.status(e.status || (e.name === "ZodError" ? 400 : 500)).json({message:e.message}));
    server=app.listen(0);
    await new Promise<void>(resolve => server.once("listening",resolve));
    origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  });
  beforeEach(async () => {
    await pool.query(`TRUNCATE notification_messages,notification_batches,notification_templates,notification_consents,
      integration_audit,users,roles,shift_definitions,user_shift_assignments,administrative_requests,attendance_sessions RESTART IDENTITY CASCADE;
      INSERT INTO roles VALUES(1,'["admin"]'),(2,'[]');
      INSERT INTO users VALUES(1,'admin','Admin','مسؤول',NULL,'active',1),(2,'worker','Worker','موظف','0551234567','active',2);
      INSERT INTO shift_definitions VALUES('night','19:00','03:00',true);
      INSERT INTO user_shift_assignments VALUES(1,2,'night','2026-11-01',NULL);
      INSERT INTO notification_templates(id,meta_id,name,language,status,category,body,parameter_count,supported,components)
        VALUES(1,'meta1','attendance','ar','APPROVED','UTILITY','Hello {{1}} date {{2}} time {{3}}.',3,true,'[]');
      INSERT INTO notification_consents(user_id,consented,phone) VALUES(2,true,'966551234567');
      INSERT INTO notification_attendance_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
      UPDATE notification_settings SET enabled=true,waba_id='123',phone_number_id='456',app_secret_ciphertext='fixture',verify_token_ciphertext='fixture';
      UPDATE notification_attendance_settings SET enabled=true,confirmations=true,reminders=true,start_minutes=30,end_minutes=15,
        check_in_template=1,check_out_template=1,start_template=1,end_template=1,updated_by=1,activated_at='2026-11-11',revision=1;`);
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });
  const settings = () => readAttendanceSettings(db);
  async function session(checkout: string | null = null) {
    await pool.query(`INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at,check_out_at)
      VALUES(2,1,'2026-11-12',$1,$2,'2026-11-12T15:50:00Z',$3)`,[bounds.start_at,bounds.end_at,checkout]);
  }
  it("defaults to disabled in a fresh installation", async () => {
    await pool.query("DELETE FROM notification_attendance_settings");
    await pool.query(readFileSync("migrations/0025_attendance_notifications.sql","utf8"));
    expect((await settings()).enabled).toBe(false);
    expect(await runAttendanceNotifications(db,now)).toBe(0);
  });
  it("enqueues one batch across concurrent scheduler runs and reactivation revisions", async () => {
    await Promise.all([runAttendanceNotifications(db,now),runAttendanceNotifications(db,now)]);
    await pool.query("UPDATE notification_attendance_settings SET revision=revision+1");
    await runAttendanceNotifications(db,now);
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(1);
    const messages=(await pool.query("SELECT * FROM notification_messages")).rows;
    expect(messages).toHaveLength(1);
    expect(messages[0].parameters).toEqual(["موظف","2026-11-12","19:00"]);
  });
  it.each([
    "UPDATE notification_consents SET consented=false",
    "UPDATE users SET phone='0557654321' WHERE id=2",
    "UPDATE users SET status='inactive' WHERE id=2",
    "UPDATE user_shift_assignments SET unassigned_at='2026-11-12T10:00Z'",
    "UPDATE shift_definitions SET is_active=false",
    "UPDATE notification_templates SET status='PAUSED'",
    "UPDATE roles SET permissions='[]' WHERE id=1",
    "INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date) VALUES(2,'leave','approved','2026-11-12','2026-11-12')",
  ])("suppresses ineligible recipients or configuration: %s", async sql => {
    await pool.query(sql);
    expect(await runAttendanceNotifications(db,now)).toBe(0);
  });
  it("does not guess dates for legacy leave or apply pending leave", async () => {
    await pool.query(`INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date)
      VALUES(2,'leave','approved',NULL,NULL),(2,'leave','pending','2026-11-12','2026-11-12')`);
    expect(await runAttendanceNotifications(db,now)).toBe(1);
  });
  it("requires assignment eligibility for the shift start, not merely for the reminder time", async () => {
    await pool.query("UPDATE user_shift_assignments SET assigned_at='2026-11-12T17:00Z'");
    expect(await runAttendanceNotifications(db,now)).toBe(0);
  });
  it("sends no start reminder after check-in and keeps overnight end reminders on the start day", async () => {
    await session();
    expect(await enqueueAttendanceCandidate(db,candidate,now)).toBe(false);
    const end: AttendanceCandidate={...candidate,kind:"end",event_at:bounds.end_at};
    const endNow=new Date("2026-11-12T23:45:30Z");
    expect(await attendanceEligible(db,end,await settings(),endNow)).toBe(true);
    expect(await enqueueAttendanceCandidate(db,end,endNow)).toBe(true);
    await pool.query("UPDATE attendance_sessions SET check_out_at='2026-11-12T23:46Z'");
    expect(await attendanceDispatchAllowed(db,attendanceBatchId(end),endNow)).toBe(false);
  });
  it("observes only committed attendance and retries scheduling safely after a rollback", async () => {
    const client=await pool.connect();
    const later=new Date("2026-11-12T15:51Z");
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at)
        VALUES(2,1,'2026-11-12',$1,$2,'2026-11-12T15:50Z')`,[bounds.start_at,bounds.end_at]);
      expect((await collectAttendanceCandidates(db,await settings(),later)).filter(c=>c.kind==="check_in")).toHaveLength(0);
    } finally { await client.query("ROLLBACK");client.release(); }
    await session();
    expect(await runAttendanceNotifications(db,later)).toBe(1);
    expect(await runAttendanceNotifications(db,later)).toBe(0);
  });
  it("rolls back a failed enqueue without affecting committed attendance and recovers once",async () => {
    await session();
    const failing: Database = {
      query:(sql,args)=>db.query(sql,args),
      connect:async () => {
        const client=await db.connect();
        return {release:()=>client.release(),query:async (sql,args) => {
          if (sql.includes("INSERT INTO notification_messages")) throw new Error("Isolated enqueue failure");
          return client.query(sql,args);
        }};
      },
    };
    const later=new Date("2026-11-12T15:51Z");
    await expect(runAttendanceNotifications(failing,later)).rejects.toThrow("Isolated enqueue failure");
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
    expect((await pool.query("SELECT * FROM attendance_sessions")).rows).toHaveLength(1);
    expect(await runAttendanceNotifications(db,later)).toBe(1);
    expect(await runAttendanceNotifications(db,later)).toBe(0);
  });
  it("creates distinct check-in and checkout confirmations after committed punches", async () => {
    await session("2026-11-13T00:00Z");
    expect(await runAttendanceNotifications(db,new Date("2026-11-13T00:01Z"))).toBe(2);
    const messages=(await pool.query("SELECT parameters FROM notification_messages ORDER BY id")).rows;
    expect(messages[1].parameters).toEqual(["موظف","2026-11-12","03:00"]);
  });
  it("dispatches approved templates through a fake provider and records acceptance, not delivery", async () => {
    await enqueueAttendanceCandidate(db,candidate,now);
    const graph = jest.fn<GraphCall>().mockResolvedValue({messages:[{id:"fixture-provider-1"}]});
    expect(await dispatchOne(db,graph,now)).toBe(true);
    expect(graph).toHaveBeenCalledTimes(1);
    expect(graph.mock.calls[0][1]?.body).toMatchObject({
      type:"template",to:"966551234567",template:{name:"attendance",language:{code:"ar"}},
    });
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("accepted");
  });
  it("allows queued reminders to drain until the shift starts, but never after it", async () => {
    await enqueueAttendanceCandidate(db,candidate,now);
    expect(await attendanceDispatchAllowed(db,attendanceBatchId(candidate),new Date("2026-11-12T15:50Z"))).toBe(true);
    expect(await attendanceDispatchAllowed(db,attendanceBatchId(candidate),new Date(bounds.start_at))).toBe(false);
  });
  it("does not automatically retry an uncertain attendance send",async () => {
    await enqueueAttendanceCandidate(db,candidate,now);
    const graph=jest.fn<GraphCall>().mockRejectedValue(new GraphError("NETWORK_OUTCOME_UNKNOWN",false));
    await dispatchOne(db,graph,now);
    await dispatchOne(db,graph,now);
    expect(graph).toHaveBeenCalledTimes(1);
    expect((await pool.query("SELECT status,retryable FROM notification_messages")).rows[0]).toMatchObject({status:"unknown",retryable:false});
  });
  it.each([
    "UPDATE notification_consents SET consented=false",
    "UPDATE users SET phone='0557654321' WHERE id=2",
    "UPDATE roles SET permissions='[]' WHERE id=1",
  ])("revalidates recipient consent and issuer permission at dispatch: %s",async sql => {
    await enqueueAttendanceCandidate(db,candidate,now);
    await pool.query(sql);
    const graph=jest.fn<GraphCall>();
    await dispatchOne(db,graph,now);
    expect(graph).not.toHaveBeenCalled();
    expect((await pool.query("SELECT retryable FROM notification_messages")).rows[0].retryable).toBe(false);
  });
  it("does not send confirmations for attendance recorded before activation", async () => {
    await session();
    await pool.query("UPDATE notification_attendance_settings SET activated_at='2026-11-12T16:00Z'");
    expect(await runAttendanceNotifications(db,new Date("2026-11-12T16:01Z"))).toBe(0);
  });
  it.each([
    "UPDATE notification_attendance_settings SET enabled=false",
    "UPDATE notification_attendance_settings SET revision=revision+1",
    "UPDATE notification_templates SET status='REJECTED'",
    "UPDATE shift_definitions SET end_time='04:00'",
    "INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date) VALUES(2,'leave','approved','2026-11-12','2026-11-12')",
  ])("rechecks eligibility before delivery: %s",async sql => {
    await enqueueAttendanceCandidate(db,candidate,now);
    await pool.query(sql);
    expect(await attendanceDispatchAllowed(db,attendanceBatchId(candidate),now)).toBe(false);
    const graph=jest.fn<(...args:any[])=>Promise<any>>();
    await dispatchOne(db,graph,now);
    expect(graph).not.toHaveBeenCalled();
    expect((await pool.query("SELECT status FROM notification_messages")).rows[0].status).toBe("cancelled");
  });
  it("permits preparation without templates and audits it while remaining disabled",async () => {
    const saved=await saveAttendanceSettings(db,1,{...config,enabled:false,check_in_template:null,check_out_template:null,start_template:null,end_template:null});
    expect(saved.enabled).toBe(false);
    expect((await pool.query("SELECT * FROM integration_audit")).rows).toHaveLength(1);
  });
  it("rejects activation without approved templates or a configured channel", async () => {
    await expect(saveAttendanceSettings(db,1,{...config,start_template:null})).rejects.toMatchObject({status:400});
    await pool.query("UPDATE notification_settings SET enabled=false");
    await expect(saveAttendanceSettings(db,1,config)).rejects.toMatchObject({status:409});
  });
  it("restricts settings changes to management and separates private inbox from WhatsApp access",async () => {
    const privateOnly=await fetch(`${origin}/notifications/attendance`,{headers:{"x-permissions":'["view_notifications"]'}});
    expect(privateOnly.status).toBe(403);
    const read=await fetch(`${origin}/notifications/attendance`,{headers:{"x-permissions":'["view_alerts"]'}});
    expect(read.status).toBe(200);
    const update=await fetch(`${origin}/notifications/attendance`,{method:"PUT",headers:{"content-type":"application/json","x-permissions":'["view_alerts"]'},body:JSON.stringify(config)});
    expect(update.status).toBe(403);
    const invalid=await fetch(`${origin}/notifications/attendance`,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({...config,start_minutes:0})});
    expect(invalid.status).toBe(400);
  });
});
