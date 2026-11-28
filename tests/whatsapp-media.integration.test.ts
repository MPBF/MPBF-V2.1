import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import express from "express";
import { Pool } from "pg";
import { appendArchivePacket, readArchive, recordWebhook } from "../server/notifications/archive";
import { createNotificationsRouter } from "../server/notifications/routes";
import { createWhatsAppBridge, readPrimaryMedia } from "../server/notifications/bridge";
import { mediaPolicy, processOneMedia, readStoredMedia, type PrivateMediaStore } from "../server/notifications/media";
import { MediaError } from "../server/notifications/media-provider";
import { WHATSAPP_MEDIA_FILE_LIMIT, WHATSAPP_MEDIA_TOTAL_LIMIT } from "../shared/whatsapp-media";
import type { Database } from "../server/integrations/common";

jest.mock("../server/db",()=>({pool:{}}));
jest.mock("../server/auth",()=>({
  requireAnyPermission:(...grants:string[])=>(req:any,res:any,next:any)=>
    !req.user ? res.status(401).json({}) : grants.some(p=>req.user.permissions.includes(p)) ? next() : res.status(403).json({}),
}));
const socket=process.env.NOTIFICATIONS_TEST_SOCKET;
if(socket&&!/^\/tmp\/notifications-test-[\w-]+$/.test(socket)) throw new Error("Disposable PostgreSQL required");
const fixtureEnv={NODE_ENV:"production",WHATSAPP_SYNC_SECRET:"fixture-media-sync-secret-123456789",WHATSAPP_PRIMARY_URL:"https://fixture.example"};
const bytes=Buffer.from("%PDF-1.7\nsynthetic fixture only\n"), mime="application/pdf";
const file={bytes,mime,sha256:createHash("sha256").update(bytes).digest("hex")};

(socket?describe:describe.skip)("permanent private attachments in disposable PostgreSQL with synthetic storage",()=>{
  let pool:Pool,db:Database,origin:string,server:ReturnType<ReturnType<typeof express>["listen"]>;
  const schema=`wa_media_${process.pid}`;
  const objects=new Map<string,Buffer>();
  const upload=jest.fn<PrivateMediaStore["upload"]>(),downloadObject=jest.fn<PrivateMediaStore["download"]>();
  const store={upload,download:downloadObject};
  const downloader=jest.fn<typeof import("../server/notifications/media-provider").downloadMetaMedia>();
  const graph=jest.fn<any>();
  beforeAll(async()=>{
    pool=new Pool({host:socket!,port:5432,database:"postgres",user:"runner",options:`-c search_path=${schema}`,max:6});
    db=pool as unknown as Database;
    await pool.query(`CREATE SCHEMA ${schema};CREATE TABLE users(id integer PRIMARY KEY);`);
    for(const name of ["0024_notifications_integrations","0026_whatsapp_archive","0027_whatsapp_media"])
      await pool.query(readFileSync(`migrations/${name}.sql`,"utf8"));
    const app=express();app.use(express.json());
    app.use("/api/notifications/bridge",createWhatsAppBridge(db,store));
    app.use((req:any,_res,next)=>{if(req.headers["x-fixture-permission"])req.user={id:1,permissions:[req.headers["x-fixture-permission"]]};next();});
    app.use("/api/notifications",createNotificationsRouter(db,graph,store));
    app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.status??500).json({message:err.message,message_en:err.message_en}));
    server=app.listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
    origin=`http://127.0.0.1:${(server.address() as any).port}`;
  });
  beforeEach(async()=>{
    jest.replaceProperty(process,"env",fixtureEnv);objects.clear();graph.mockClear();
    upload.mockReset().mockImplementation(async(key,b)=>{objects.set(key,Buffer.from(b));});
    downloadObject.mockReset().mockImplementation(async key=>{const value=objects.get(key);if(!value)throw new Error("fixture missing");return value;});
    downloader.mockReset().mockResolvedValue(file);
    await pool.query(`TRUNCATE notification_whatsapp_media,notification_whatsapp_archive,notification_whatsapp_events RESTART IDENTITY CASCADE;
      UPDATE notification_whatsapp_media_policy SET enabled=false,activated_at=NULL;
      UPDATE notification_settings SET waba_id='123',phone_number_id='456',graph_version='v23.0',enabled=false;`);
  });
  afterEach(()=>{jest.restoreAllMocks();});
  afterAll(async()=>{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);await pool.end();
  });
  const activate=()=>pool.query(`UPDATE notification_whatsapp_media_policy SET enabled=true,activated_at=clock_timestamp()-interval '1 minute'`);
  const packet=(id="wamid.media",stamp=String(Math.floor(Date.now()/1000)))=>({
    kind:"webhook" as const,waba_id:"123",phone_number_id:"456",field:"messages" as const,value:{
      metadata:{phone_number_id:"456"},messages:[{id,from:"966500000001",timestamp:stamp,type:"document",
        document:{id:"999",mime_type:mime,filename:"../../fixture.pdf",url:"https://private.invalid/secret",access_token:"fixture-only-secret"}}],
    },
  });
  const receive=async(id?:string,stamp?:string)=>{
    const p=packet(id,stamp);
    await recordWebhook(db,{object:"whatsapp_business_account",entry:[{id:"123",changes:[{field:p.field,value:p.value}]}]});
  };
  const jobs=async()=>(await pool.query("SELECT * FROM notification_whatsapp_media ORDER BY created_at")).rows;
  const attachment=(permission?:string)=>fetch(`${origin}/api/notifications/whatsapp/history/1/attachment`,
    {headers:permission?{"x-fixture-permission":permission}:{}});

  it("migration stays disabled; disabled webhooks archive metadata without accessing storage or Meta",async()=>{
    await receive();
    expect(await jobs()).toHaveLength(0);
    expect(await mediaPolicy(db)).toMatchObject({enabled:false,retention:"permanent",file_limit:26214400,total_limit:10737418240});
    expect(await processOneMedia(db,{store,download:downloader})).toBe(false);
    expect(downloader).not.toHaveBeenCalled();expect(upload).not.toHaveBeenCalled();
  });
  it("captures only prospective directly received primary media; duplicates never resave a file",async()=>{
    await receive("wamid.before");
    await activate();await receive("wamid.old","1600000000");
    await receive();await receive();
    expect(await jobs()).toHaveLength(1);
    expect(await processOneMedia(db,{store,download:downloader})).toBe(true);
    await receive();await processOneMedia(db,{store,download:downloader});
    expect(upload).toHaveBeenCalledTimes(1);expect(graph).not.toHaveBeenCalled();
    expect((await jobs())[0]).toMatchObject({state:"stored",byte_size:bytes.length,allocated_bytes:String(bytes.length)});
    expect(objects.size).toBe(1);
  });
  it("does not turn replicated events into primary downloads",async()=>{
    await activate();
    await appendArchivePacket(db,packet(),"00000000-0000-4000-a000-000000000000");
    expect(await jobs()).toHaveLength(0);
  });
  it("does not capture or process real media in development even after a production DB clone",async()=>{
    await activate();await receive();
    jest.replaceProperty(process,"env",{...fixtureEnv,NODE_ENV:"development"});
    await receive("wamid.mirror");
    expect(await processOneMedia(db,{store,download:downloader})).toBe(false);
    expect(await jobs()).toHaveLength(1);
    expect(downloader).not.toHaveBeenCalled();
  });
  it("requires WhatsApp permission on every download; personal notifications and bridge-less access cannot read bytes",async()=>{
    await activate();await receive();await processOneMedia(db,{store,download:downloader});
    expect((await attachment()).status).toBe(401);
    for(const p of ["view_notifications","manage_alerts"])expect((await attachment(p)).status).toBe(403);
    expect(downloadObject).not.toHaveBeenCalled();
    for(const p of ["view_alerts","manage_whatsapp","send_notifications","admin"]){
      const response=await attachment(p);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toContain("attachment;");
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    }
    expect((await fetch(`${origin}/api/notifications/bridge/media?key=in:456:wamid.media`)).status).toBe(401);
    const history=JSON.stringify(await readArchive(db,25,0,"","all"));
    for(const forbidden of ["private.invalid","fixture-only-secret","object_key","whatsapp-media/","access_token"])
      expect(history).not.toContain(forbidden);
    expect(history).toContain('"state":"stored"');
    await pool.query("UPDATE notification_settings SET phone_number_id='777'");
    expect((await attachment("admin")).status).toBe(404);
    expect(graph).not.toHaveBeenCalled();
  });
  it("serves a mirror through authenticated primary reads without uploading a duplicate",async()=>{
    await activate();await receive();await processOneMedia(db,{store,download:downloader});
    const localFetcher:typeof fetch=async(input,init)=>{
      const url=String(input);if(!url.startsWith("https://fixture.example/api/notifications/bridge/media?"))throw new Error("External network forbidden");
      expect(init?.redirect).toBe("error");
      return fetch(url.replace("https://fixture.example",origin),init);
    };
    const result=await readPrimaryMedia("in:456:wamid.media",localFetcher);
    expect(result.bytes.equals(bytes)).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    await expect(readPrimaryMedia("in:777:unknown",localFetcher)).rejects.toMatchObject({status:404});
    const failed:typeof fetch=async()=>new Response("private-provider-url-or-token",{status:502});
    await expect(readPrimaryMedia("in:456:wamid.media",failed)).rejects.toMatchObject({status:502,message_en:"Could not retrieve the attachment from the primary archive"});
  });
  it("does not offer incomplete files or accept corrupted private-storage contents",async()=>{
    await activate();await receive();
    expect((await attachment("view_alerts")).status).toBe(404);
    await processOneMedia(db,{store,download:downloader});
    objects.set((await jobs())[0].object_key,Buffer.from("corrupted"));
    await expect(readStoredMedia(db,"in:456:wamid.media",store)).rejects.toMatchObject({status:502});
  });
  it("releases pre-upload failure reservations and bounds safe download retries",async()=>{
    await activate();await receive();downloader.mockRejectedValue(new Error("fixture-private-token-url"));
    for(let i=0;i<4;i++)await processOneMedia(db,{store,download:downloader});
    expect(downloader).toHaveBeenCalledTimes(3);
    expect((await jobs())[0]).toMatchObject({state:"failed",allocated_bytes:"0",attempts:3,error_code:"MEDIA_UNAVAILABLE"});
    expect(upload).not.toHaveBeenCalled();
  });
  it("rejects invalid files without consuming storage capacity",async()=>{
    await activate();await receive();downloader.mockRejectedValue(new MediaError("FILE_TOO_LARGE"));
    await processOneMedia(db,{store,download:downloader});
    expect((await jobs())[0]).toMatchObject({state:"rejected",allocated_bytes:"0",error_code:"FILE_TOO_LARGE"});
    expect(upload).not.toHaveBeenCalled();
  });
  it("retains reservations for uncertain uploads rather than deleting or silently retrying",async()=>{
    await activate();await receive();upload.mockImplementation(async(key,b)=>{objects.set(key,b);throw new Error("lost response fixture");});
    await processOneMedia(db,{store,download:downloader});await processOneMedia(db,{store,download:downloader});
    expect((await jobs())[0]).toMatchObject({state:"uncertain",allocated_bytes:String(WHATSAPP_MEDIA_FILE_LIMIT),error_code:"STORAGE_OUTCOME_UNKNOWN"});
    expect(objects.size).toBe(1);expect(upload).toHaveBeenCalledTimes(1);
  });
  it("recovers pre-upload crashes but never repeats an interrupted storage write",async()=>{
    await activate();await receive("wamid.download");await receive("wamid.upload");
    await pool.query(`UPDATE notification_whatsapp_media SET state=CASE WHEN archive_key LIKE '%download' THEN 'downloading' ELSE 'uploading' END,
      allocated_bytes=$1,attempts=1,updated_at=clock_timestamp()-interval '10 minutes'`,[WHATSAPP_MEDIA_FILE_LIMIT]);
    await processOneMedia(db,{store,download:downloader});
    const list=await jobs();
    expect(list.find(r=>r.archive_key.endsWith("download")).state).toBe("stored");
    expect(list.find(r=>r.archive_key.endsWith("upload")).state).toBe("uncertain");
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it("serializes concurrent claims at the total storage cap",async()=>{
    await activate();
    await pool.query(`INSERT INTO notification_whatsapp_archive(archive_key,phone_number_id,direction,peer,message_type,status,source_updated_at,occurred_at)
      SELECT 'seed:'||n,'456','inbound','','document','received',now(),now() FROM generate_series(1,408) n;
      INSERT INTO notification_whatsapp_media(archive_key,phone_number_id,media_id,media_type,object_key,state,allocated_bytes)
      SELECT archive_key,'456','999','document','whatsapp-media/'||gen_random_uuid(),'uncertain',26214400
      FROM notification_whatsapp_archive;`);
    await receive("wamid.race1");await receive("wamid.race2");
    let release:()=>void=()=>{},started:()=>void=()=>{};
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const signal=new Promise<void>(resolve=>{started=resolve;});
    downloader.mockImplementation(async()=>{started();await gate;return file;});
    const first=processOneMedia(db,{store,download:downloader});await signal;
    await processOneMedia(db,{store,download:downloader});
    expect((await jobs()).filter(r=>r.state==="capacity_exceeded")).toHaveLength(1);
    expect((await mediaPolicy(db)).allocated_bytes).toBeLessThanOrEqual(WHATSAPP_MEDIA_TOTAL_LIMIT);
    release();await first;
    expect(downloader).toHaveBeenCalledTimes(1);
  });
});
