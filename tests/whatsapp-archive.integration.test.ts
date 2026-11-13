import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { createWhatsAppWebhook } from "../server/notifications/delivery";
import { createWhatsAppBridge, synchronizeWhatsAppArchive } from "../server/notifications/bridge";
import { createNotificationsRouter } from "../server/notifications/routes";
import { archiveOutbound, localArchiveOrigin } from "../server/notifications/archive";
import type { Database } from "../server/integrations/common";

jest.mock("../server/db",()=>({pool:{}}));
jest.mock("../server/auth",()=>({
  requireAnyPermission:(...grants:string[])=>(req:any,res:any,next:any)=>
    !req.user ? res.status(401).json({}) : grants.some(p=>req.user.permissions.includes(p)) ? next() : res.status(403).json({}),
}));
const socket=process.env.NOTIFICATIONS_TEST_SOCKET;
if(socket&&!/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable PostgreSQL required");
const appSecret="fixture-archive-meta-app-secret";
const verifyToken="fixture-archive-verify-token";
const syncSecret="fixture-archive-sync-secret-123456789";
const fixtureEnv={NODE_ENV:"development",META_APP_SECRET:appSecret,META_VERIFY_TOKEN:verifyToken,
  SESSION_SECRET:"fixture-archive-session-secret",WHATSAPP_SYNC_SECRET:syncSecret,WHATSAPP_PRIMARY_URL:"https://fixture.example"};

(socket?describe:describe.skip)("WhatsApp archive and cross-environment replication on disposable databases",()=>{
  let primary:Pool,mirror:Pool;
  const schemas=[`wa_primary_${process.pid}`,`wa_mirror_${process.pid}`];
  const servers:ReturnType<ReturnType<typeof express>["listen"]>[]=[];
  const origins:string[]=[];
  const db=(p:Pool)=>p as unknown as Database;
  const graph=jest.fn<any>();
  beforeAll(async()=>{
    for(let i=0;i<2;i++){
      const pool=new Pool({host:socket!,port:5432,database:"postgres",user:"runner",options:`-c search_path=${schemas[i]}`,max:5});
      if(i===0)primary=pool;else mirror=pool;
      await pool.query(`CREATE SCHEMA ${schemas[i]}; CREATE TABLE users(id integer PRIMARY KEY);`);
      for(const path of ["0024_notifications_integrations","0026_whatsapp_archive"])
        await pool.query(readFileSync(`migrations/${path}.sql`,"utf8"));
      const app=express();
      app.use("/api/notifications/webhook",express.raw({type:"application/json"}),createWhatsAppWebhook(db(pool)));
      app.use(express.json({limit:"3mb"}));
      app.use("/api/notifications/bridge",createWhatsAppBridge(db(pool)));
      app.use((req:any,_res,next)=>{
        if(req.headers["x-fixture-permission"])req.user={id:1,permissions:[req.headers["x-fixture-permission"]]};
        next();
      });
      app.use("/api/notifications",createNotificationsRouter(db(pool),graph));
      app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.name==="ZodError"?400:err.status??500).json({message:err.message}));
      const server=app.listen(0,"127.0.0.1");
      await new Promise<void>(resolve=>server.once("listening",resolve));
      servers.push(server);origins.push(`http://127.0.0.1:${(server.address() as any).port}`);
    }
  });
  beforeEach(async()=>{
    jest.replaceProperty(process,"env",fixtureEnv);
    graph.mockClear();
    for(const pool of [primary,mirror]){
      await pool.query(`TRUNCATE notification_whatsapp_archive,notification_whatsapp_events,notification_whatsapp_outbound_marks,
        notification_delivery_events,notification_messages,notification_batches RESTART IDENTITY CASCADE;
        UPDATE notification_whatsapp_sync SET peer_url=NULL,pull_cursor=0,push_cursor=0,last_success_at=NULL,error_code=NULL;
        UPDATE notification_settings SET waba_id='123',phone_number_id='456',enabled=false;`);
    }
  });
  afterEach(()=>{jest.restoreAllMocks();});
  afterAll(async()=>{
    for(const server of servers)await new Promise<void>(resolve=>server.close(()=>resolve()));
    for(const [i,pool] of [primary,mirror].entries()){await pool.query(`DROP SCHEMA ${schemas[i]} CASCADE`);await pool.end();}
  });
  const webhook=(value:any,field="messages",waba="123")=>({object:"whatsapp_business_account",
    entry:[{id:waba,changes:[{field,value:{metadata:{phone_number_id:"456"},...value}}]}]});
  const text=(id="wamid.fixture")=>({id,from:"966500000001",timestamp:"1794500000",type:"text",text:{body:"رسالة اختبار محفوظة"}});
  const post=async(body:any,index=0,secret=appSecret)=>{
    const raw=JSON.stringify(body);
    return fetch(`${origins[index]}/api/notifications/webhook`,{method:"POST",
      headers:{"Content-Type":"application/json","X-Hub-Signature-256":`sha256=${createHmac("sha256",secret).update(raw).digest("hex")}`},body:raw});
  };
  const history=async(index=0,query="",permission="view_alerts")=>fetch(
    `${origins[index]}/api/notifications/whatsapp/history?${query}`,{headers:{"x-fixture-permission":permission}});
  const localFetcher:typeof fetch=async(input,init)=>{
    const url=String(input);
    if(!url.startsWith("https://fixture.example/api/notifications/bridge/"))throw new Error("External network forbidden");
    return fetch(url.replace("https://fixture.example",origins[0]),init);
  };
  async function outgoing(){
    const batch=randomUUID();
    await mirror.query("INSERT INTO notification_batches(id,fingerprint) VALUES($1,'fixture')",[batch]);
    return (await mirror.query(`INSERT INTO notification_messages(batch_id,recipient_name,phone,template_name,language,
      parameters,body,category) VALUES($1,'Fixture','966500000001','fixture_template','ar','[]','رسالة صادرة','administrative') RETURNING id`,[batch])).rows[0].id;
  }
  it("archives inbound text, media metadata and unknown types without requiring outbound activation",async()=>{
    const messages=[text(),{...text("wamid.image"),type:"image",text:undefined,image:{id:"media-fixture",caption:"تعليق",mime_type:"image/png"}},
      {...text("wamid.future"),type:"future_type",text:undefined,future_type:{payload:"preserved"}}];
    expect((await post(webhook({messages,contacts:[{wa_id:"966500000001",profile:{name:"Fixture name"}}]}))).status).toBe(200);
    const result=await(await history()).json();
    expect(result.total).toBe(3);
    expect(result.rows.find((m:any)=>m.message_type==="text")).toMatchObject({body:"رسالة اختبار محفوظة",direction:"inbound",status:"received",contact_name:"Fixture name"});
    expect(result.rows.find((m:any)=>m.message_type==="image").content.image.id).toBe("media-fixture");
    expect(result.rows.find((m:any)=>m.message_type==="future_type").content.future_type.payload).toBe("preserved");
    expect(graph).not.toHaveBeenCalled();
  });
  it("deduplicates concurrent delivery retries durably",async()=>{
    const body=webhook({messages:[text()]});
    const results=await Promise.all(Array.from({length:5},()=>post(body)));
    expect(results.every(r=>r.status===200)).toBe(true);
    expect((await primary.query("SELECT count(*)::int n FROM notification_whatsapp_events")).rows[0].n).toBe(1);
    expect((await primary.query("SELECT count(*)::int n FROM notification_whatsapp_archive")).rows[0].n).toBe(1);
  });
  it("persists messages containing null characters without PostgreSQL jsonb errors",async()=>{
    expect((await post(webhook({messages:[{...text(),text:{body:"before\u0000after"}}]}))).status).toBe(200);
    expect((await(await history()).json()).rows[0].body).toBe("beforeafter");
  });
  it("initializes only singleton state data when a published schema starts empty",async()=>{
    await primary.query("DELETE FROM notification_whatsapp_sync");
    expect((await post(webhook({messages:[text()]}))).status).toBe(200);
    expect((await primary.query("SELECT count(*)::int n FROM notification_whatsapp_sync")).rows[0].n).toBe(1);
  });
  it("rejects invalid signatures and isolates unrelated accounts and phone IDs",async()=>{
    expect((await post(webhook({messages:[text()]}),0,"incorrect-signature-secret")).status).toBe(403);
    expect((await post(webhook({messages:[text()]},"messages","999"))).status).toBe(200);
    expect((await post(webhook({metadata:{phone_number_id:"999"},messages:[text()]}))).status).toBe(200);
    expect((await primary.query("SELECT count(*)::int n FROM notification_whatsapp_events")).rows[0].n).toBe(0);
  });
  it("verifies using project Secrets while sending is disabled and never returns secret values",async()=>{
    const r=await fetch(`${origins[0]}/api/notifications/webhook?${new URLSearchParams({"hub.mode":"subscribe","hub.verify_token":verifyToken,"hub.challenge":"fixture-check"})}`);
    expect(r.status).toBe(200);expect(await r.text()).toBe("fixture-check");
    const response=await fetch(`${origins[0]}/api/notifications/settings`,{headers:{"x-fixture-permission":"admin"}});
    const content=await response.text();
    expect(content).not.toContain(verifyToken);expect(content).not.toContain(appSecret);expect(content).not.toContain(syncSecret);
  });
  it("archives outbound attempts and replaces pending presentation once a provider ID arrives",async()=>{
    const id=await outgoing();
    await archiveOutbound(db(mirror));
    expect((await(await history(1)).json()).rows).toHaveLength(1);
    await mirror.query("UPDATE notification_messages SET status='accepted',provider_id='wamid.out',updated_at=clock_timestamp() WHERE id=$1",[id]);
    await archiveOutbound(db(mirror));
    const result=await(await history(1)).json();
    expect(result.total).toBe(1);expect(result.rows[0]).toMatchObject({direction:"outbound",status:"accepted",body:"رسالة صادرة"});
  });
  it("handles status-before-archive and never downgrades read to delivered or failed",async()=>{
    const id=await outgoing();
    await post(webhook({statuses:[{id:"wamid.out",status:"read",timestamp:"1794500010"}]}),1);
    await mirror.query("UPDATE notification_messages SET status='accepted',provider_id='wamid.out',updated_at=clock_timestamp() WHERE id=$1",[id]);
    await archiveOutbound(db(mirror));
    expect((await(await history(1)).json()).rows[0].status).toBe("read");
    await post(webhook({statuses:[{id:"wamid.out",status:"delivered",timestamp:"1794500011"},{id:"wamid.out",status:"failed",timestamp:"1794500012"}]}),1);
    expect((await(await history(1)).json()).rows[0].status).toBe("read");
  });
  it("replicates both directions without sending, preserves cursors, and tolerates repeated syncs",async()=>{
    await post(webhook({messages:[text()]}));
    const id=await outgoing();
    await mirror.query("UPDATE notification_messages SET status='accepted',provider_id='wamid.out',updated_at=clock_timestamp() WHERE id=$1",[id]);
    await archiveOutbound(db(mirror));
    await synchronizeWhatsAppArchive(db(mirror),localFetcher);
    await synchronizeWhatsAppArchive(db(mirror),localFetcher);
    for(const pool of [primary,mirror]){
      const rows=(await pool.query("SELECT direction,count(*)::int n FROM notification_whatsapp_archive WHERE superseded_by IS NULL GROUP BY direction ORDER BY direction")).rows;
      expect(rows).toEqual([{direction:"inbound",n:1},{direction:"outbound",n:1}]);
    }
    expect((await mirror.query("SELECT pull_cursor::text,last_success_at,error_code FROM notification_whatsapp_sync")).rows[0])
      .toMatchObject({error_code:null});
    expect(graph).not.toHaveBeenCalled();
  });
  it("recovers after primary downtime without losing events or advancing the pull cursor",async()=>{
    await post(webhook({messages:[text()]}));
    const offline:typeof fetch=async()=>{throw new Error("fixture offline");};
    await expect(synchronizeWhatsAppArchive(db(mirror),offline)).rejects.toMatchObject({status:502});
    expect((await mirror.query("SELECT pull_cursor::text FROM notification_whatsapp_sync")).rows[0].pull_cursor).toBe("0");
    await synchronizeWhatsAppArchive(db(mirror),localFetcher);
    expect((await(await history(1)).json()).total).toBe(1);
  });
  it("denies unauthenticated archive replication and rejects a different configured account",async()=>{
    expect((await fetch(`${origins[0]}/api/notifications/bridge/events`)).status).toBe(401);
    await post(webhook({messages:[text()]}));
    await mirror.query("UPDATE notification_settings SET waba_id='999'");
    await expect(synchronizeWhatsAppArchive(db(mirror),localFetcher)).rejects.toMatchObject({status:502});
    expect((await mirror.query("SELECT count(*)::int n FROM notification_whatsapp_archive")).rows[0].n).toBe(0);
  });
  it("enforces global WhatsApp permissions, pagination, search and direction filters",async()=>{
    await post(webhook({messages:[text(),text("wamid.second")]}));
    expect((await history(0,"","view_notifications")).status).toBe(403);
    const first=await(await history(0,"limit=1&offset=0&direction=inbound&search=محفوظة")).json();
    const second=await(await history(0,"limit=1&offset=1")).json();
    expect(first.total).toBe(2);expect(first.rows).toHaveLength(1);expect(first.rows[0].id).not.toBe(second.rows[0].id);
    expect((await(await history(0,"direction=outbound")).json()).total).toBe(0);
    expect((await history(0,"limit=101")).status).toBe(400);
  });
  it("keeps development and production origins distinct even with a cloned database ID",()=>{
    const instance=randomUUID();
    const dev=localArchiveOrigin(instance);
    jest.replaceProperty(process,"env",{...fixtureEnv,NODE_ENV:"production"});
    expect(localArchiveOrigin(instance)).not.toBe(dev);
  });
  it("refuses malformed event fingerprints and altered upstream cursors",async()=>{
    const r=await fetch(`${origins[0]}/api/notifications/bridge/events`,{method:"POST",
      headers:{"Content-Type":"application/json",Authorization:`Bearer ${syncSecret}`},body:JSON.stringify({events:[{
        event_key:"0".repeat(64),origin:randomUUID(),payload:{kind:"webhook",waba_id:"123",phone_number_id:"456",field:"messages",value:{messages:[text()]}}
      }]})});
    expect(r.status).toBe(400);
    const forged:typeof fetch=async()=>new Response('{"events":[],"cursor":"100"}');
    await expect(synchronizeWhatsAppArchive(db(mirror),forged)).rejects.toMatchObject({status:502});
    expect((await mirror.query("SELECT pull_cursor::text FROM notification_whatsapp_sync")).rows[0].pull_cursor).toBe("0");
  });
});
