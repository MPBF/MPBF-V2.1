import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { Pool } from "pg";
import express from "express";
import { createNotificationsRouter } from "../server/notifications/routes";
import { dispatchOne } from "../server/notifications/delivery";
import { GraphError, type GraphCall } from "../server/notifications/provider";
import { attendanceBatchId, attendanceDispatchAllowed, attendanceEligible, collectAttendanceCandidates,
  enqueueAttendanceCandidate, readAttendanceSettings, reminderDue, runAttendanceNotifications,
  saveAttendanceSettings, shiftBounds, type AttendanceCandidate } from "../server/notifications/attendance";
import type { Database } from "../server/integrations/common";
import { readAttendanceReadiness } from "../server/notifications/attendance-readiness";
import { serialReadiness } from "./fixtures/attendance-readiness-serial";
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
  const previewGraph = jest.fn<GraphCall>();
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
    await pool.query(readFileSync("migrations/0027_attendance_authority.sql","utf8"));
    const app = express();
    app.use(express.json());
    app.use((req: any,_res,next) => {req.user={id:1,permissions:JSON.parse(String(req.headers["x-permissions"] || '["admin"]'))};next();});
    app.use("/notifications",createNotificationsRouter(db,previewGraph));
    app.use((e: any,_req: any,res: any,_next: any) => res.status(e.status || (e.name === "ZodError" ? 400 : 500)).json({message:e.message}));
    server=app.listen(0);
    await new Promise<void>(resolve => server.once("listening",resolve));
    origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  });
  beforeEach(async () => {
    jest.replaceProperty(process,"env",{NODE_ENV:"production",SESSION_SECRET:"fixture-session-secret"});
    previewGraph.mockClear();
    await pool.query(`TRUNCATE notification_attendance_claims,notification_messages,notification_batches,notification_templates,notification_consents,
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
  afterEach(() => { jest.restoreAllMocks(); });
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
  const readiness = (at = now, day = "2026-11-12") => readAttendanceReadiness(db,day,25,0,"worker",at);
  describe("preview consistency across committed concurrent edits", () => {
    const leave = `INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date)
      VALUES(2,'leave','approved','2026-11-12','2026-11-12')`;
    const cases = [
      {
        name:"settings",
        boundary:/SELECT \* FROM notification_attendance_settings WHERE id=1$/,
        edit:`UPDATE notification_attendance_settings SET enabled=false,revision=revision+1; ${leave}`,
        mixedReasons:["approved_leave"],
        afterReasons:["automation_disabled","approved_leave"],
      },
      {
        name:"assignment",
        boundary:/SELECT a\.id,a\.user_id,d\.start_time,d\.end_time FROM user_shift_assignments a/,
        edit:`UPDATE shift_definitions SET start_time='20:00',end_time='04:00';
          UPDATE notification_attendance_settings SET enabled=false,revision=revision+1`,
        mixedReasons:["assignment_ineligible"],
        afterReasons:["automation_disabled","reminder_not_due"],
      },
      {
        name:"session",
        boundary:/SELECT s\.user_id,s\.shift_assignment_id,s\.shift_date::text/,
        edit:`INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at)
          VALUES(2,1,'2026-11-12','2026-11-12T16:00Z','2026-11-13T00:00Z','2026-11-12T15:30Z'); ${leave}`,
        mixedReasons:["approved_leave"],
        afterReasons:["approved_leave","already_checked_in"],
      },
    ];
    describe.each(["autocommit","repeatable read"] as const)("%s reader", isolation => {
      it.each(cases)("characterizes a committed $name edit between read batches",async scenario => {
        const before = await readiness();
        expect(before.rows.find(r=>r.kind==="start")?.reasons).toEqual([]);
        const reader = await pool.connect();
        const writer = await pool.connect();
        const network = jest.spyOn(globalThis,"fetch").mockRejectedValue(new Error("Preview must not send"));
        let edits = 0;
        try {
          const readerPid = (await reader.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
          expect((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid).not.toBe(readerPid);
          if (isolation === "repeatable read")
            await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          else
            expect((await reader.query("SHOW transaction_isolation")).rows[0].transaction_isolation).toBe("read committed");
          const interleaved = {query:jest.fn(async (sql: string,args?: any[]) => {
            expect(sql.trim()).toMatch(/^SELECT\b/);
            expect(sql).not.toMatch(/\bFOR\s+(UPDATE|SHARE)\b/i);
            const result = await reader.query(sql,args);
            if (scenario.boundary.test(sql)) {
              // Deterministic barrier: the selected batch has finished, but the
              // next batch cannot begin until a separate backend commits BOTH
              // edits atomically. There is no committed intermediate state.
              edits++;
              await writer.query("BEGIN");
              await writer.query(scenario.edit);
              await writer.query("COMMIT");
            }
            return result;
          })};
          const during = await readAttendanceReadiness(interleaved,"2026-11-12",25,0,"worker",now);
          const after = await readiness();
          expect(edits).toBe(1);
          expect(interleaved.query).toHaveBeenCalledTimes(10);
          expect(after.rows.find(r=>r.kind==="start")?.reasons).toEqual(scenario.afterReasons);
          expect(after).not.toEqual(before);
          expect(during.evaluated_at).toBe(now.toISOString());
          if (isolation === "autocommit") {
            expect(during.rows.find(r=>r.kind==="start")?.reasons).toEqual(scenario.mixedReasons);
            expect(during).not.toEqual(before);
            expect(during).not.toEqual(after);
          } else {
            // Test-only control, not a production transaction/isolation change.
            expect(during).toEqual(before);
          }
          for (const table of ["notification_batches","notification_messages","notification_attendance_claims","integration_audit"])
            expect((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(0);
          expect(network).not.toHaveBeenCalled();
          expect(previewGraph).not.toHaveBeenCalled();
        } finally {
          try { await writer.query("ROLLBACK"); }
          finally {
            try { if (isolation === "repeatable read") await reader.query("ROLLBACK"); }
            finally { reader.release(); writer.release(); network.mockRestore(); }
          }
        }
      });
    });
  });
  it("previews eligible reminders without creating batches, messages, audit entries or provider calls",async () => {
    const selectOnly = {query:async (sql: string,args?: any[]) => {
      expect(sql.trim()).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/FOR (UPDATE|SHARE)/);
      return db.query(sql,args);
    }};
    const result = await readAttendanceReadiness(selectOnly,"2026-11-12",25,0,"worker",now);
    expect(result.total).toBe(1);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.find(r=>r.kind==="start")).toMatchObject({reasons:[],message_status:null});
    expect(result.rows.find(r=>r.kind==="check_in")?.reasons).toContain("event_missing");
    for (const table of ["notification_batches","notification_messages","integration_audit"])
      expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
    expect(JSON.stringify(result)).not.toMatch(/0551234567|966551234567|fixture|consent_phone/);
  });
  it.each([
    ["UPDATE notification_consents SET consented=false","consent_missing"],
    ["UPDATE users SET phone='0557654321' WHERE id=2","phone_changed"],
    ["UPDATE users SET phone='bad' WHERE id=2","phone_invalid"],
    ["UPDATE users SET status='inactive' WHERE id=2","assignment_ineligible"],
    ["UPDATE shift_definitions SET is_active=false","assignment_ineligible"],
    ["UPDATE user_shift_assignments SET assigned_at='2026-11-12T17:00Z'","assignment_ineligible"],
    ["UPDATE user_shift_assignments SET unassigned_at='2026-11-12T10:00Z'","assignment_ineligible"],
    ["UPDATE notification_templates SET status='PAUSED'","template_not_ready"],
    ["UPDATE notification_templates SET parameter_count=2","template_not_ready"],
    ["UPDATE notification_templates SET supported=false","template_not_ready"],
    ["UPDATE notification_templates SET category='MARKETING'","template_not_ready"],
    ["UPDATE roles SET permissions='[]' WHERE id=1","issuer_not_authorized"],
    ["UPDATE notification_settings SET enabled=false","channel_not_ready"],
    ["UPDATE notification_attendance_settings SET enabled=false","automation_disabled"],
    ["UPDATE notification_attendance_settings SET reminders=false","kind_disabled"],
    ["INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date) VALUES(2,'leave','approved','2026-11-12','2026-11-12')","approved_leave"],
  ])("explains exclusions before a batch exists: %s",async (sql,reason) => {
    await pool.query(sql);
    expect((await readiness()).rows.find(r=>r.kind==="start")?.reasons).toContain(reason);
    expect(await enqueueAttendanceCandidate(db,candidate,now)).toBe(false);
  });
  it("distinguishes future, expired and preactivation reminders and existing message states",async () => {
    expect((await readiness(new Date("2026-11-12T15:29:59Z"))).rows.find(r=>r.kind==="start")?.reasons).toContain("reminder_not_due");
    expect((await readiness(new Date("2026-11-12T15:32:00Z"))).rows.find(r=>r.kind==="start")?.reasons).toContain("reminder_expired");
    await enqueueAttendanceCandidate(db,candidate,now);
    const row = (await readiness(new Date("2026-11-12T15:32:00Z"))).rows.find(r=>r.kind==="start");
    expect(row).toMatchObject({message_status:"queued",reasons:["reminder_expired"]});
    await pool.query("UPDATE notification_attendance_settings SET activated_at='2026-11-12T15:31Z'");
    expect((await readiness()).rows.find(r=>r.kind==="start")?.reasons).toContain("before_activation");
  });
  it("explains overnight open sessions, missing checkouts and expired confirmations",async () => {
    await session();
    const endRows = (await readiness(new Date("2026-11-12T23:45:30Z"))).rows;
    expect(endRows.find(r=>r.kind==="end")).toMatchObject({reasons:[],shift_date:"2026-11-12",event_at:bounds.end_at});
    expect(endRows.find(r=>r.kind==="start")?.reasons).toContain("already_checked_in");
    expect(endRows.find(r=>r.kind==="check_out")?.reasons).toContain("event_missing");
    expect((await readiness(new Date("2026-11-13T15:50Z"))).rows.find(r=>r.kind==="check_in")?.reasons).toContain("event_expired");
  });
  it("evaluates confirmations against saved session bounds after shift times change",async () => {
    await session();
    await pool.query("UPDATE shift_definitions SET start_time='20:00',end_time='04:00'");
    const row = (await readiness(new Date("2026-11-12T15:51Z"))).rows.find(r=>r.kind==="check_in");
    expect(row).toMatchObject({event_at:"2026-11-12T15:50:00.000Z",reasons:[]});
  });
  it("does not infer approved leave from pending or undated requests and includes employees without assignments",async () => {
    await pool.query(`INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date)
      VALUES(2,'leave','approved',NULL,NULL),(2,'leave','pending','2026-11-12','2026-11-12')`);
    expect((await readiness()).rows.find(r=>r.kind==="start")?.reasons).toEqual([]);
    await pool.query("DELETE FROM user_shift_assignments");
    expect((await readiness()).rows).toHaveLength(4);
    expect((await readiness()).rows.every(r=>r.reasons.includes("assignment_ineligible"))).toBe(true);
  });
  it.each(["view_notifications","manage_alerts","manage_attendance","manage_hr",""])("denies readiness for non-WhatsApp grants: %s",async grant => {
    const response = await fetch(`${origin}/notifications/attendance/readiness?date=2026-11-12`,
      {headers:{"x-permissions":JSON.stringify(grant ? [grant] : [])}});
    expect(response.status).toBe(403);
  });
  it.each(["view_alerts","manage_whatsapp","send_notifications","admin"])("permits WhatsApp readers without changing settings: %s",async grant => {
    const read = await fetch(`${origin}/notifications/attendance/readiness?date=2026-11-12&search=worker`,
      {headers:{"x-permissions":JSON.stringify([grant])}});
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect((await read.json()).rows).toHaveLength(4);
    expect(previewGraph).not.toHaveBeenCalled();
    expect((await pool.query("SELECT * FROM notification_batches")).rows).toHaveLength(0);
  });
  it("validates calendar dates and bounds, paginates employees and fails explicitly before migration",async () => {
    for (const query of ["date=2026-02-30","date=2026-13-01","limit=26","offset=-1"]) {
      expect((await fetch(`${origin}/notifications/attendance/readiness?${query}`)).status).toBe(400);
    }
    expect((await readAttendanceReadiness(db,"2026-11-12",1,0,"",now)).rows.every(r=>r.user_id===1)).toBe(true);
    expect((await readAttendanceReadiness(db,"2026-11-12",1,1,"",now)).rows.every(r=>r.user_id===2)).toBe(true);
    expect((await readAttendanceReadiness(db,"2026-11-12",1,2,"",now)).rows).toEqual([]);
    await pool.query("DELETE FROM notification_attendance_settings");
    expect((await fetch(`${origin}/notifications/attendance/readiness`)).status).toBe(503);
  });
  it("keeps page reads constant and fast with 5,000 synthetic employees and 20,000 sessions",async () => {
    // All setup writes are confined to the disposable test schema. No new indexes.
    await pool.query(`INSERT INTO users
      SELECT n,'synthetic-'||n,'Synthetic '||n,'موظف تجريبي '||n,'0551234567','active',2
      FROM generate_series(100,5099) n;
      INSERT INTO notification_consents(user_id,consented,phone)
      SELECT id,true,'966551234567' FROM users WHERE id>=100;
      INSERT INTO shift_definitions VALUES('day','07:00','15:00',true);
      INSERT INTO user_shift_assignments
      SELECT n*2+s,n,CASE WHEN s=0 THEN 'night' ELSE 'day' END,'2026-11-01',NULL
      FROM generate_series(100,5099) n CROSS JOIN generate_series(0,1) s;
      INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at,check_out_at)
      SELECT a.user_id,a.id,'2026-11-12',b.start_at,b.start_at+interval '8 hours',
        b.start_at-interval '10 minutes',CASE WHEN n=0 THEN NULL ELSE b.start_at+interval '8 hours' END
      FROM user_shift_assignments a CROSS JOIN generate_series(0,1) n
      CROSS JOIN LATERAL (SELECT '2026-11-12'::date + CASE WHEN a.shift_id='night'
        THEN '19:00'::time ELSE '07:00'::time END - n*interval '1 hour') t(local_start)
      CROSS JOIN LATERAL (SELECT t.local_start AT TIME ZONE 'Asia/Riyadh' AS start_at) b
      WHERE a.user_id>=100;
      INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date)
      SELECT id,'leave',CASE WHEN id%3=0 THEN 'approved' ELSE 'pending' END,'2026-11-12','2026-11-12'
      FROM users WHERE id>=100 AND id%5=0;
      INSERT INTO notification_batches(id,fingerprint,created_by)
      SELECT md5('unrelated-'||n)::uuid,'synthetic',1 FROM generate_series(1,30000) n;
      INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category,status)
      SELECT id,100,'Synthetic','966551234567','attendance','ar','[]','fixture','attendance','read'
      FROM notification_batches;
      ANALYZE;`);
    const selectOnly = {query:jest.fn(async (sql: string,args?: any[]) => {
      expect(sql.trim()).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|CALL|FOR\s+SHARE)\b/i);
      return pool.query(sql,args);
    })};
    const at = new Date("2026-11-12T23:45:30Z");
    const network = jest.spyOn(globalThis,"fetch").mockRejectedValue(new Error("Readiness must never contact a provider"));
    try {
      for (const limit of [1,10,25]) {
        selectOnly.query.mockClear();
        const started = performance.now();
        const result = await readAttendanceReadiness(selectOnly,"2026-11-12",limit,2450,"synthetic",at);
        const elapsed = performance.now()-started;
        expect(result.total).toBe(5000);
        expect(result.rows).toHaveLength(limit*12);
        expect(new Set(result.rows.map(r=>r.user_id)).size).toBe(limit);
        expect(selectOnly.query).toHaveBeenCalledTimes(10);
        expect(elapsed).toBeLessThan(1500);
        // Compare every row, reason order, event timestamp and message status to
        // the former serial assembly, not just counts or selected fields.
        const serial = await serialReadiness(selectOnly,"2026-11-12",limit,2450,"synthetic",at);
        expect(result).toEqual(serial);
        console.info(`Synthetic readiness: employees=${limit}, rows=${result.rows.length}, reads=10, elapsed_ms=${Math.round(elapsed)}`);
      }
      expect(network).not.toHaveBeenCalled();
      expect(previewGraph).not.toHaveBeenCalled();
      expect((await pool.query("SELECT count(*)::int AS n FROM notification_messages")).rows[0].n).toBe(30000);
      expect((await pool.query("SELECT count(*)::int AS n FROM notification_batches")).rows[0].n).toBe(30000);
      expect((await pool.query("SELECT count(*)::int AS n FROM integration_audit")).rows[0].n).toBe(0);
    } finally { network.mockRestore(); }
  });
  it("preserves saved occurrences, latest message status, empty pages and assignment boundary semantics",async () => {
    await session("2026-11-13T00:00Z");
    await pool.query(`INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at)
      VALUES(2,1,'2026-11-12','2026-11-12T15:00Z','2026-11-12T23:00Z','2026-11-12T14:50Z');
      UPDATE shift_definitions SET start_time='20:00',end_time='04:00';
      INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at)
      VALUES(2,1,'2026-11-11','2026-11-12T17:00Z','2026-11-13T01:00Z','2026-11-12T16:50Z');`);
    const checkin = {...candidate,kind:"check_in" as const,event_at:"2026-11-12T15:50:00Z"};
    await pool.query("INSERT INTO notification_batches(id,fingerprint,created_by) VALUES($1,'fixture',1)",[attendanceBatchId(checkin)]);
    // Different recipients in one batch are legal; the old lookup selects the
    // latest message by batch, not by recipient or delivery precedence.
    await pool.query(`INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category,status)
      VALUES($1,2,'Worker','966551234567','attendance','ar','[]','fixture','attendance','delivered'),
        ($1,1,'Admin','966551234567','attendance','ar','[]','fixture','attendance','failed')`,[attendanceBatchId(checkin)]);
    const at = new Date("2026-11-12T23:45:30Z");
    const compare = async (search = "worker",offset = 0) => {
      const result = await readAttendanceReadiness(db,"2026-11-12",25,offset,search,at);
      expect(result).toEqual(await serialReadiness(db,"2026-11-12",25,offset,search,at));
      return result;
    };
    const result = await compare();
    expect(result.rows).toHaveLength(6);
    expect(result.rows.filter(r=>r.kind==="check_in").map(r=>r.message_status)).toEqual([null,"failed"]);
    expect(result.rows.find(r=>r.kind==="start")?.reasons).toContain("already_checked_in");
    expect((await compare("missing")).rows).toEqual([]);
    expect((await compare("worker",10)).rows).toEqual([]);
    await compare(""); // includes the administrator with no assigned shift
    for (const sql of [
      "UPDATE user_shift_assignments SET assigned_at='2026-11-12T17:00Z'",
      "UPDATE user_shift_assignments SET assigned_at='2026-11-01',unassigned_at='2026-11-12T17:00Z'",
      "UPDATE user_shift_assignments SET unassigned_at='2026-11-12T23:45:30Z'",
      "UPDATE users SET status='inactive' WHERE id=2",
      "UPDATE notification_attendance_settings SET enabled=false,confirmations=false,reminders=false",
    ]) {
      await pool.query(sql);
      await compare();
    }
  });
});
