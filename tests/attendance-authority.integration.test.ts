import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { transaction, type Database } from "../server/integrations/common";
import { createWhatsAppBridge } from "../server/notifications/bridge";
import { attendanceBatchId, enqueueAttendanceCandidate, shiftBounds, type AttendanceCandidate } from "../server/notifications/attendance";
import { applyAttendanceAuthority, attendanceOccurrenceKey, callAttendanceAuthority, requestAttendanceAuthority,
  type AttendanceAuthorityCall, type AttendanceAuthorityInput } from "../server/notifications/attendance-authority";
import { dispatchOne } from "../server/notifications/delivery";
import { enqueueMessages, previewMessage } from "../server/notifications/service";
import { GraphError, type GraphCall } from "../server/notifications/provider";

const socket = process.env.NOTIFICATIONS_TEST_SOCKET;
if (socket && !/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable local PostgreSQL required");
const syncSecret = "fixture-attendance-sync-secret-12345678";
const fixtureEnv = {NODE_ENV:"production",SESSION_SECRET:"fixture-session-secret",WHATSAPP_SYNC_SECRET:syncSecret,
  WHATSAPP_PRIMARY_URL:"https://fixture.example"};
const now = new Date("2026-11-12T15:30:30Z");
const candidate: AttendanceCandidate = {user_id:2,assignment_id:1,shift_date:"2026-11-12",
  ...shiftBounds("2026-11-12","19:00","03:00"),kind:"start",event_at:"2026-11-12T16:00:00Z"};
const asDb = (pool: Pool) => pool as unknown as Database;

(socket ? describe : describe.skip)("attendance sending authority across TWO disposable databases",() => {
  let admin: Pool, production: Pool, development: Pool;
  let server: ReturnType<ReturnType<typeof express>["listen"]>, origin: string;
  const names = [`attendance_primary_${process.pid}`,`attendance_development_${process.pid}`];
  const graph = jest.fn<GraphCall>();
  let offline = false, loseResponse: string | null = null;
  const localFetcher: typeof fetch = async (url,init) => {
    expect(String(url)).toBe("https://fixture.example/api/notifications/bridge/attendance/claim");
    expect(init?.redirect).toBe("error");
    if (offline) throw new Error("Fixture authority offline");
    const response = await fetch(`${origin}/api/notifications/bridge/attendance/claim`,init);
    if (JSON.parse(String(init?.body)).action === loseResponse) {
      loseResponse = null;
      throw new Error("Fixture response lost AFTER authority commit");
    }
    return response;
  };
  const remote: AttendanceAuthorityCall = (_tx,input) => requestAttendanceAuthority(input,localFetcher);
  const local: AttendanceAuthorityCall = (tx,input) => applyAttendanceAuthority(tx,input,"production");
  const queue = (pool = production,c = candidate,call = pool === production ? local : remote) =>
    enqueueAttendanceCandidate(asDb(pool),c,now,call);
  const send = (pool = production,call = pool === production ? local : remote) =>
    dispatchOne(asDb(pool),graph,now,call);
  const primary = (value: string) => production.query(
    "UPDATE notification_attendance_authority SET primary_environment=$1,updated_at=clock_timestamp() WHERE id=1",[value]);
  const count = async (pool: Pool,table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  const queueManual = async (pool: Pool) => {
    const payload = {template_id:1,user_ids:[2],parameters:["Worker","2026-11-12","19:00"],category:"attendance" as const};
    const preview = await previewMessage(asDb(pool),payload,false,{id:1,permissions:["admin"]});
    return enqueueMessages(asDb(pool),1,randomUUID(),{...payload,preview_token:preview.preview_token},["admin"]);
  };
  const input = (action: AttendanceAuthorityInput["action"] = "reserve"): AttendanceAuthorityInput => ({
    action,waba_id:"123",phone_number_id:"456",
    occurrence_key:attendanceOccurrenceKey({phone_number_id:"456"},"0551234567",candidate),
    ...(action === "reserve" ? {} : {attempt_token:randomUUID()}),
  });
  beforeAll(async () => {
    admin = new Pool({host:socket!,port:5432,database:"postgres",user:"runner"});
    for (const [i,name] of names.entries()) {
      await admin.query(`CREATE DATABASE ${name}`);
      const pool = new Pool({host:socket!,port:5432,database:name,user:"runner",max:6});
      if (i === 0) production = pool; else development = pool;
      await pool.query(`CREATE TABLE roles(id int PRIMARY KEY,permissions json);
        CREATE TABLE users(id int PRIMARY KEY,username text,display_name text,display_name_ar text,phone text,status text,role_id int);
        CREATE TABLE shift_definitions(id text PRIMARY KEY,start_time text,end_time text,is_active boolean);
        CREATE TABLE user_shift_assignments(id int PRIMARY KEY,user_id int,shift_id text,assigned_at timestamptz,unassigned_at timestamptz);
        CREATE TABLE administrative_requests(id serial PRIMARY KEY,user_id int,type text,status text,leave_start_date date,leave_end_date date);
        CREATE TABLE attendance_sessions(id serial PRIMARY KEY,user_id int,shift_assignment_id int,shift_date date,
          shift_start_at timestamptz,shift_end_at timestamptz,check_in_at timestamptz,check_out_at timestamptz);`);
      for (const migration of ["0024_notifications_integrations","0025_attendance_notifications","0027_attendance_authority"])
        await pool.query(readFileSync(`migrations/${migration}.sql`,"utf8"));
    }
    const app = express();
    app.use(express.json());
    app.use("/api/notifications/bridge",createWhatsAppBridge(asDb(production)));
    app.use((e:any,_req:any,res:any,_next:any) => res.status(e.status || (e.name === "ZodError" ? 400 : 500))
      .json({message:e.message}));
    server = app.listen(0,"127.0.0.1");
    await new Promise<void>(resolve => server.once("listening",resolve));
    origin = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  beforeEach(async () => {
    jest.replaceProperty(process,"env",fixtureEnv);
    offline = false; loseResponse = null;
    graph.mockReset().mockResolvedValue({messages:[{id:"wamid.fixture.authority"}]});
    for (const pool of [production,development]) {
      await pool.query(`TRUNCATE notification_attendance_claims,notification_messages,notification_batches,
        notification_templates,notification_consents,integration_audit,users,roles,shift_definitions,
        user_shift_assignments,administrative_requests,attendance_sessions RESTART IDENTITY CASCADE;
        UPDATE notification_attendance_authority SET primary_environment='production';
        INSERT INTO roles VALUES(1,'["admin"]'),(2,'[]');
        INSERT INTO users VALUES(1,'admin','Admin','مسؤول',NULL,'active',1),(2,'worker','Worker','موظف','0551234567','active',2);
        INSERT INTO shift_definitions VALUES('night','19:00','03:00',true);
        INSERT INTO user_shift_assignments VALUES(1,2,'night','2026-11-01',NULL);
        INSERT INTO notification_templates(id,meta_id,name,language,status,category,body,parameter_count,supported,components)
          VALUES(1,'meta1','attendance','ar','APPROVED','UTILITY','Hello {{1}} date {{2}} time {{3}}.',3,true,'[]');
        INSERT INTO notification_consents(user_id,consented,phone) VALUES(2,true,'966551234567');
        INSERT INTO notification_attendance_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
        UPDATE notification_settings SET enabled=true,waba_id='123',phone_number_id='456',
          app_secret_ciphertext='fixture',verify_token_ciphertext='fixture';
        UPDATE notification_attendance_settings SET enabled=true,confirmations=true,reminders=true,start_minutes=30,end_minutes=15,
          check_in_template=1,check_out_template=1,start_template=1,end_template=1,
          updated_by=1,activated_at='2026-11-11',revision=1;`);
    }
  });
  afterEach(() => { jest.restoreAllMocks(); });
  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    for (const pool of [production,development]) if (pool) await pool.end();
    if (admin) {
      for (const name of names) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });

  it("defaults production as sole sender even with both local automations enabled",async () => {
    const attempts = await Promise.all([queue(),queue(development),queue(),queue(development)]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await count(development,"notification_batches")).toBe(0);
    expect(await count(development,"notification_attendance_claims")).toBe(0);
    await Promise.all([send(),send(),send(development)]);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("keeps identity across database IDs, phone formats, template and revision changes",async () => {
    await queue(); await send();
    await primary("development");
    await development.query(`UPDATE user_shift_assignments SET id=77; UPDATE users SET phone='966551234567' WHERE id=2;
      UPDATE notification_attendance_settings SET revision=99`);
    expect(await queue(development,{...candidate,assignment_id:77})).toBe(false);
    expect(await count(development,"notification_batches")).toBe(0);
    expect(graph).toHaveBeenCalledTimes(1);
    expect(attendanceOccurrenceKey({phone_number_id:"456"},"0551234567",candidate))
      .toBe(attendanceOccurrenceKey({phone_number_id:"456"},"966551234567",{...candidate,start_at:"2026-11-12T19:00:00+03:00"}));
  });
  it("safely retries reservation after a lost response and recovers after downtime",async () => {
    await primary("development");
    offline = true;
    await expect(queue(development)).rejects.toMatchObject({status:503});
    expect(await count(development,"notification_messages")).toBe(0);
    offline = false; loseResponse = "reserve";
    await expect(queue(development)).rejects.toMatchObject({status:503});
    expect(await count(production,"notification_attendance_claims")).toBe(1);
    expect(await queue(development)).toBe(true);
    expect(await queue(development)).toBe(false);
    offline = true;
    await expect(send(development)).rejects.toMatchObject({status:503});
    expect(graph).not.toHaveBeenCalled();
    expect((await development.query("SELECT status FROM notification_messages")).rows[0].status).toBe("queued");
    offline = false;
    await send(development); await send(development);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("never reuses a consumed permission after losing its response or restarting",async () => {
    await primary("development"); await queue(development);
    loseResponse = "attempt";
    await expect(send(development)).rejects.toMatchObject({status:503});
    await send(development);
    expect(graph).not.toHaveBeenCalled();
    await primary("production");
    expect(await queue()).toBe(false);
    expect((await production.query("SELECT state FROM notification_attendance_claims")).rows[0].state).toBe("attempted");
  });
  it("resumes a queued development message after disconnecting and recreating its database pool",async () => {
    await primary("development"); await queue(development);
    await development.end();
    development = new Pool({host:socket!,port:5432,database:names[1],user:"runner",max:6});
    await send(development);
    await development.end();
    development = new Pool({host:socket!,port:5432,database:names[1],user:"runner",max:6});
    await send(development);
    expect(graph).toHaveBeenCalledTimes(1);
    await primary("production");
    expect(await queue()).toBe(false);
  });
  it("transfers unsent reservations on handover and blocks an old queued sender",async () => {
    await queue();
    await primary("development");
    expect(await queue(development)).toBe(true);
    await Promise.all([send(),send(development)]);
    expect(graph).toHaveBeenCalledTimes(1);
    expect((await production.query("SELECT status,error_code FROM notification_messages")).rows[0])
      .toMatchObject({status:"cancelled",error_code:"ATTENDANCE_NOT_PRIMARY"});
    await primary("production");
    expect(await queue()).toBe(false);
    expect(await count(production,"notification_attendance_claims")).toBe(1);
  });
  it("prevents a second send while an old-primary provider request is still in flight",async () => {
    await queue();
    let release!: (value:any) => void, started!: () => void;
    const inFlight = new Promise<void>(resolve => { started = resolve; });
    graph.mockImplementationOnce(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const sending = send();
    await inFlight;
    try {
      await primary("development");
      expect(await queue(development)).toBe(false);
      await send(development);
      expect(graph).toHaveBeenCalledTimes(1);
    } finally { release({messages:[{id:"wamid.in-flight"}]}); await sending; }
  });
  it.each(["NETWORK_OUTCOME_UNKNOWN","PROVIDER_RESPONSE_UNKNOWN"])("retains uncertain outcomes across handover: %s",async code => {
    await queue();
    graph.mockRejectedValueOnce(new GraphError(code,false));
    await send();
    await production.query("UPDATE notification_attendance_settings SET enabled=false");
    await primary("development");
    expect(await queue(development)).toBe(false);
    await primary("production");
    await production.query("UPDATE notification_attendance_settings SET enabled=true,revision=revision+1");
    await send();
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("blocks duplicates if the provider accepted but saving the acknowledgement failed",async () => {
    await queue();
    const broken: Database = {
      query:(sql,args) => production.query(sql,args),
      connect:async () => {
        const client = await production.connect();
        return {
          release:() => client.release(),
          query:async (sql,args) => {
            if (sql.includes("SET provider_id=$2,status='accepted'")) throw new Error("Fixture acknowledgement write failed");
            return client.query(sql,args);
          },
        };
      },
    };
    await expect(dispatchOne(broken,graph,now,local)).rejects.toThrow("Fixture acknowledgement write failed");
    await production.query("UPDATE notification_messages SET attempt_started_at=clock_timestamp()-interval '6 minutes'");
    await send();
    expect((await production.query("SELECT status FROM notification_messages")).rows[0].status).toBe("unknown");
    await primary("development");
    expect(await queue(development)).toBe(false);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it("allows explicit retry of definite rejection and ignores a delayed old rejection token",async () => {
    await queue();
    graph.mockRejectedValueOnce(new GraphError("131026",true));
    await send();
    const row = (await production.query("SELECT * FROM notification_messages")).rows[0];
    expect(row).toMatchObject({status:"failed",retryable:true});
    await send();
    expect(graph).toHaveBeenCalledTimes(1); // Never automatic retry.
    await production.query("UPDATE notification_messages SET status='queued' WHERE id=$1",[row.id]);
    await send();
    const claim = (await production.query("SELECT * FROM notification_attendance_claims")).rows[0];
    await transaction(asDb(production),tx => local(tx,{...input("reject"),attempt_token:randomUUID()}));
    expect((await production.query("SELECT * FROM notification_attendance_claims")).rows[0]).toEqual(claim);
    await primary("development");
    expect(await queue(development)).toBe(false);
    expect(graph).toHaveBeenCalledTimes(2);
  });
  it("permits manually confirmed attendance-category messages even during authority failure",async () => {
    await primary("development"); await queue(development);
    await queueManual(development);
    offline = true;
    await send(development);
    expect(graph).toHaveBeenCalledTimes(1);
    expect((await development.query(`SELECT m.status FROM notification_messages m JOIN notification_batches b ON b.id=m.batch_id
      WHERE b.attendance_context IS NULL`)).rows[0].status).toBe("accepted");
  });
  it("fails closed for missing migration without breaking manually confirmed sending",async () => {
    await production.query("ALTER TABLE notification_attendance_claims RENAME TO fixture_hidden_claims");
    try {
      await expect(queue()).rejects.toMatchObject({status:503});
      await queueManual(production);
      await send();
      expect(graph).toHaveBeenCalledTimes(1);
    } finally { await production.query("ALTER TABLE fixture_hidden_claims RENAME TO notification_attendance_claims"); }
  });
  it("keeps a cloned development database non-authoritative and requires production confirmation",async () => {
    jest.replaceProperty(process,"env",{...fixtureEnv,NODE_ENV:"development"});
    const fetcher = jest.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({allowed:false,reason:"NOT_PRIMARY"})));
    expect((await callAttendanceAuthority(asDb(development),input(),fetcher)).allowed).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const response = await fetch(`${origin}/api/notifications/bridge/attendance/claim`,{
      method:"POST",headers:{Authorization:`Bearer ${syncSecret}`,"Content-Type":"application/json"},body:JSON.stringify(input()),
    });
    expect(response.status).toBe(409);
    expect(await count(production,"notification_attendance_claims")).toBe(0);
  });
  it("does not grant permissions on replaying attempt tokens, and keeps claims after process interruption",async () => {
    const reservation = input();
    await transaction(asDb(production),tx => local(tx,reservation));
    const attempt = {...reservation,action:"attempt" as const,attempt_token:randomUUID()};
    const results = await Promise.all(Array.from({length:5},() => transaction(asDb(production),tx => local(tx,attempt))));
    expect(results.filter(r => r.allowed)).toHaveLength(1);
    expect((await transaction(asDb(production),tx => local(tx,attempt))).allowed).toBe(false);
    await primary("development");
    expect((await remote(asDb(development),reservation)).allowed).toBe(false);
    expect(graph).not.toHaveBeenCalled();
  });
  it("rejects unauthenticated, mismatched-account, spoofed-environment and malformed claims",async () => {
    for (const [body,authorization,status] of [
      [input(),"Bearer wrong",401],
      [{...input(),phone_number_id:"999"},`Bearer ${syncSecret}`,409],
      [{...input(),environment:"production"},`Bearer ${syncSecret}`,400],
      [{...input(),action:"attempt"},`Bearer ${syncSecret}`,400],
    ] as const) {
      const r = await fetch(`${origin}/api/notifications/bridge/attendance/claim`,{
        method:"POST",headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify(body),
      });
      expect(r.status).toBe(status);
      expect(r.headers.get("cache-control")).toBe(status === 401 ? null : "no-store");
    }
    expect(await count(production,"notification_attendance_claims")).toBe(0);
    expect(graph).not.toHaveBeenCalled();
  });
  it("rechecks legacy queued attendance and permits distinct kinds and shift dates",async () => {
    await queue();
    await production.query("TRUNCATE notification_attendance_claims"); // Existing queue before this migration.
    await send();
    expect(graph).toHaveBeenCalledTimes(1);
    expect(attendanceOccurrenceKey({phone_number_id:"456"},"0551234567",{...candidate,kind:"end"}))
      .not.toBe(input().occurrence_key);
    expect(attendanceOccurrenceKey({phone_number_id:"456"},"0551234567",{...candidate,start_at:"2026-11-13T16:00:00Z"}))
      .not.toBe(input().occurrence_key);
    expect((await production.query("SELECT attendance_context FROM notification_batches WHERE id=$1",
      [attendanceBatchId(candidate)])).rows[0].attendance_context.occurrence_key).toBe(input().occurrence_key);
  });
});
