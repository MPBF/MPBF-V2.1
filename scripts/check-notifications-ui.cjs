// Production-built UI on a fixture-only server. Never accesses the app database,
// real accounts, Meta, or actual API keys. All API writes are in-memory fixtures.
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const WebSocket = require("ws");

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "notifications-ui-"));
  const root = path.resolve("dist/public"), pending = new Map(), errors = [], calls = [];
  const template = { id: 1, meta_id: "fixture", name: "employee_notice", language: "ar", status: "APPROVED",
    category: "UTILITY", body: "Hello {{1}}.", parameter_count: 1, supported: true, unsupported_reason: null, synced_at: new Date().toISOString(),
    template_signature: "a".repeat(64), variable_mapping: null,
    revision:"a".repeat(64),binding_available:true,parameter_binding:null };
  const settings = { waba_id: "123", phone_number_id: "456", graph_version: "v23.0", enabled: false,
    has_app_secret: true, has_verify_token: true, webhook_path: "/api/notifications/webhook",
    app_secret_source:"environment",verify_token_source:"environment",access_token_source:"environment",has_access_token:true };
  const archive = Array.from({length:27},(_,i)=>({
    id:String(i+1),direction:i%2?"outbound":"inbound",peer:"966500000001",contact_name:"Archive fixture",
    message_type:i<10?["image","audio","video","document"][i%4]:"text",body:i===0?"<img src=x onerror=alert(1)>":"Archive text "+i,
    content:i===0?{image:{id:"fixture-media",mime_type:"image/png"}}:{},
    status:i%2?"delivered":"received",error_code:null,provider_id:"wamid.fixture."+i,
    occurred_at:new Date().toISOString(),updated_at:new Date().toISOString(),
    attachment:i<10?{state:["stored","primary","queued","downloading","uploading","failed","rejected","capacity_exceeded","uncertain","not_saved"][i],
      ...(i===0?{bytes:32,mime:"image/png"}:{})}:undefined,
  }));
  let syncCalls=0,attachmentCalls=0,attachmentFailure=true;
  const composeRecipients = [
    { id: 2, name: "Fixture employee", name_ar: "موظف تجريبي", username: "fixture", phone: "0551234567", consented: true, section_id: "S1" },
    { id: 3, name: "Second employee", name_ar: "موظف آخر", username: "fixture2", phone: "0551234568", consented: true, section_id: "S1" },
  ];
  const previewInputs = [], composeInputs = [], mappingInputs = [];
  let delayNextPreview = false, completedPreviews = 0, missingParameter = false, failNextSend = false, staleNextSend = false;
  let attendance = { enabled:false,confirmations:true,reminders:true,start_minutes:30,end_minutes:15,
    check_in_template:null,check_out_template:null,start_template:null,end_template:null };
  const logs = [{ id: 1, batch_id: "fixture", user_id: 2, recipient_name: "Fixture employee", phone: "966551234567",
    template_name: template.name, language: "ar", body: "Hello fixture.", category: "administrative", status: "unknown",
    error_code: "NETWORK_OUTCOME_UNKNOWN", retryable: false, attempts: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }];
  let keys = [], permissions = ["admin"], language = "ar";
  const notices = [
    { id: 101, user_id: 1, title: "Own notice one", body: "Private fixture body", deep_link: "/orders", created_at: new Date().toISOString(), read_at: null },
    { id: 102, user_id: 1, title: "Own notice two", body: "Another private fixture", deep_link: "//evil.invalid", created_at: new Date().toISOString(), read_at: null },
    { id: 103, user_id: 2, title: "Other user secret", body: "Never visible", deep_link: null, created_at: new Date().toISOString(), read_at: null },
  ];
  const internalSends = new Map();
  const json = (res, value, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://fixture"), route = url.pathname;
      if (route.startsWith("/api/")) {
        calls.push(`${req.method} ${url.pathname}${url.search}`);
        let raw = ""; for await (const chunk of req) raw += chunk;
        const input = raw ? JSON.parse(raw) : {};
        if (route === "/api/me") return json(res, { success: true, user: { id: 1, username: "fixture", display_name: "Fixture admin", display_name_ar: "مسؤول تجريبي", preferred_language: language, permissions, role_id: 10, role_name: "Administrator", must_change_password: false } });
        if (route === "/api/public-branding") return json(res, {});
        if (route === "/api/notifications/internal/unread-count") return json(res, { count: notices.filter(n => n.user_id === 1 && !n.read_at).length });
        if (route === "/api/notifications/internal/read-all") {
          notices.filter(n => n.user_id === 1 && n.id <= input.through_id && !n.read_at).forEach(n => n.read_at = new Date().toISOString());
          return json(res, { success: true });
        }
        if (/^\/api\/notifications\/internal\/\d+\/read$/.test(route)) {
          const item = notices.find(n => n.id === Number(route.split("/")[4]) && n.user_id === 1);
          if (!item) return json(res, {}, 404);
          item.read_at ||= new Date().toISOString(); return json(res, item);
        }
        if (route === "/api/notifications/internal/targets") return json(res, { rows: [{ id: 2, name: "Fixture employee", name_ar: "موظف تجريبي" }], total: 1, sections: [{ id: "S1", name: "Factory", name_ar: "المصنع" }] });
        if (route === "/api/notifications/internal" && req.method === "POST") {
          if (!permissions.includes("admin") && !permissions.includes("manage_alerts")) return json(res, {}, 403);
          if (internalSends.has(input.request_id)) return json(res, internalSends.get(input.request_id));
          const value = { delivered: 2, duplicate: false }; internalSends.set(input.request_id, value);
          return json(res, value, 201);
        }
        if (route === "/api/notifications/internal") {
          const rows = notices.filter(n => n.user_id === 1 && (url.searchParams.get("unread") !== "true" || !n.read_at));
          return json(res, { rows, total: rows.length });
        }
        if (route === "/api/notifications/overview") return json(res, { counts: { unknown: 1 }, total: 1, opted_in_users: 1, approved_templates: 1, channels: { whatsapp: false, sms: false, internal: true } });
        if (route === "/api/notifications/settings") return json(res, settings);
        if (route === "/api/notifications/attendance") {
          if (req.method === "PUT") attendance = input;
          return json(res,attendance);
        }
        if (route === "/api/notifications/templates") return json(res, { rows: [template,
          {...template,id:2,name:"attendance_three_parameters",body:"Hello {{1}} date {{2}} time {{3}}.",parameter_count:3,variable_mapping:null},
          {...template,id:3,name:"fixed_notice",body:"Fixed notice.",parameter_count:0,variable_mapping:null}] });
        if (route === "/api/notifications/templates/1/variables" && req.method === "PUT") {
          if (!permissions.includes("admin") && !permissions.includes("manage_whatsapp")) return json(res, {}, 403);
          assert.equal(input.template_signature,template.template_signature);
          assert.equal(input.expected_revision,template.variable_mapping?.revision ?? null);
          assert.equal(input.sources.length,1);
          mappingInputs.push(input);
          template.variable_mapping={sources:input.sources,revision:require("node:crypto").randomUUID(),
            template_signature:template.template_signature,valid:true};
          return json(res,template);
        }
        if (route === "/api/notifications/variables/options") {
          const kind=url.searchParams.get("kind");
          const allowed=permissions.includes("admin") || (kind==="production"
            ? permissions.some(p=>["view_production","manage_production"].includes(p))
            : permissions.some(p=>["view_orders","manage_orders","manage_customers"].includes(p)));
          if(!allowed) return json(res,{},403);
          return json(res,{rows:[{id:"7",label:kind==="order"?"O-7":"Fixture record"}]});
        }
        if (route === "/api/notifications/sections") return json(res, { rows: [{ id: "S1", name: "Factory", name_ar: "المصنع" }] });
        if (route === "/api/notifications/recipients") return json(res, { rows: composeRecipients, total: composeRecipients.length });
        if (route === "/api/notifications/messages/preview") {
          previewInputs.push(input);
          const slow = delayNextPreview; delayNextPreview = false;
          const sourceMissing = missingParameter;
          const recipients = input.user_ids.map(id => {
            const user = composeRecipients.find(r => r.id === id);
            const values = { recipient_name: language==="en"?user.name:user.name_ar, username: user.username, phone: "966" + user.phone.slice(1),
              shift_name:"ليلية",work_hours:"8:00",overtime_hours:"1:00",date:"2026-01-01" };
            const parameters = input.variable_values.map((v,i)=>v.mode==="manual"?v.value:v.mode==="record"?"O-7":values[template.variable_mapping.sources[i]]);
            const body = (input.template_id === 3 ? "Fixed notice." : template.body)
              .replace(/\{\{(\d+)\}\}/g, (_, n) => parameters[Number(n) - 1]);
            return { ...user, body, parameters, eligible: !(sourceMissing && id === 3),
              reason: sourceMissing && id === 3 ? "MISSING_PARAMETER_DATA" : null };
          });
          if (slow) await new Promise(resolve => setTimeout(resolve, 650));
          completedPreviews++;
          return json(res, { template_name: template.name, language: "ar", body: recipients[0]?.body, recipients,
            preview_token:"fixture-preview-token" });
        }
        if (route === "/api/notifications/messages" && req.method === "POST") {
          composeInputs.push(input);
          await new Promise(resolve => setTimeout(resolve, 250));
          if (failNextSend) { failNextSend = false; return json(res, { message: "Fixture retry only" }, 500); }
          if (staleNextSend) {
            staleNextSend = false;
            return json(res, { code: "PREVIEW_REQUIRED", message: "Fixture stale preview" }, 409);
          }
          return json(res, { batch_id: input.request_id, queued: input.user_ids.length, duplicate: false }, 202);
        }
        if (route === "/api/notifications/messages") return json(res, { rows: logs, total: 1 });
        if (route === "/api/notifications/attendance/readiness") return json(res,{
          rows:[],total:0,evaluated_at:new Date().toISOString(),date:url.searchParams.get("date"),
        });
        if (route === "/api/notifications/whatsapp/status") return json(res,{
          environment:"development",schema_ready:true,last_webhook_at:new Date().toISOString(),
          sync:{mode:"mirror",configured:true,primary_url:"https://fixture.example",last_success_at:null,error_code:null},
        });
        if (route === "/api/notifications/whatsapp/sync") {syncCalls++;return json(res,{synchronized:true});}
        if (route === "/api/notifications/whatsapp/media-policy") return json(res,{
          schema_ready:true,enabled:false,primary:false,file_limit:26214400,total_limit:10737418240,allocated_bytes:0,retention:"permanent",
        });
        if (/^\/api\/notifications\/whatsapp\/history\/\d+\/attachment$/.test(route)) {
          attachmentCalls++;
          await new Promise(resolve=>setTimeout(resolve,300));
          if (attachmentFailure) return json(res,{message:"المرفق غير محفوظ في المصدر الأساسي",message_en:"Attachment is not stored in the primary archive"},404);
          res.writeHead(200,{"Content-Type":"image/png","Content-Disposition":"attachment; filename=fixture.png","Cache-Control":"no-store"});
          return res.end(Buffer.from([137,80,78,71,13,10,26,10]));
        }
        if (route === "/api/notifications/whatsapp/history") {
          const direction=url.searchParams.get("direction"),search=url.searchParams.get("search")||"";
          const filtered=archive.filter(m=>(!direction||direction==="all"||m.direction===direction)&&`${m.peer} ${m.body}`.includes(search));
          const offset=Number(url.searchParams.get("offset")||0);
          return json(res,{rows:filtered.slice(offset,offset+25),total:filtered.length});
        }
        if (route === "/api/integrations/keys" && req.method === "POST") {
          const key = { id: 1, name: input.name, prefix: "mpbf_fixture", scopes: input.scopes,
            expires_at: input.expires_at, revoked_at: null, last_used_at: null, created_at: new Date().toISOString() };
          keys.push(key); return json(res, { key, token: "mpbf_FIXTURE_ONLY_NOT_A_REAL_KEY" }, 201);
        }
        if (route === "/api/integrations/keys") return json(res, { rows: keys, scopes: ["users:read", "orders:read", "production:read"] });
        if (route === "/api/integrations/connections" || route === "/api/integrations/audit") return json(res, { rows: [] });
        if (route === "/api/integrations/docs") return json(res, { base_path: "/api/integration/v1", rate_limit: 120, endpoints: [{ path: "/users", scope: "users:read", description: "Read-only fixture" }] });
        // The harness rejects every unexpected write instead of passing through.
        if (req.method !== "GET") return json(res, { message: `Unexpected fixture write: ${route}` }, 400);
        return json(res, []);
      }
      const file = route.startsWith("/assets/") ? path.join(root, route) : path.join(root, "index.html");
      if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
      res.setHeader("Content-Type", file.endsWith(".js") ? "application/javascript" : file.endsWith(".css") ? "text/css" : "text/html");
      res.end(await fs.readFile(file));
    } catch { res.writeHead(500); res.end(); }
  });
  let chrome, ws, session, sequence = 0;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    chrome = spawn(execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(), ["--headless=new", "--no-sandbox",
      "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let output = ""; const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", chunk => { output += chunk; const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); } });
      chrome.on("error", reject);
    });
    ws = new WebSocket(address); await new Promise(resolve => ws.once("open", resolve));
    const send = (method, params = {}, sid = session) => new Promise((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
    });
    ws.on("message", raw => {
      const event = JSON.parse(String(raw));
      if (event.id && pending.has(event.id)) {
        const entry = pending.get(event.id); pending.delete(event.id);
        event.error ? entry.reject(Error(event.error.message)) : entry.resolve(event.result);
      } else if (event.method === "Runtime.exceptionThrown") errors.push(event.params.exceptionDetails.exception?.description);
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, null);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
    await send("Page.enable"); await send("Runtime.enable");
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 120; i++) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error(`UI wait timed out: ${expression}; ${JSON.stringify(await evaluate("({focused:document.hasFocus(),active:document.activeElement?.outerHTML?.slice(0,240),attachment:document.querySelector('.notify-attachment')?.innerText})"))}`);
    };
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const input = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const open = async route => { await send("Page.navigate", { url: `${origin}${route}` }); };
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
    await open("/notifications"); await wait("!!document.querySelector('[data-notification-id=\"101\"]') && !!document.querySelector('.internal-composer') && document.body.innerText.includes('موظف تجريبي')");
    assert.equal(await evaluate("document.body.innerText.includes('Other user secret')"), false);
    await wait("!!document.querySelector('.sidebar a[href=\"/notifications\"] [role=\"status\"]')");
    assert.equal(await evaluate("document.querySelector('.sidebar a[href=\"/notifications\"] [role=\"status\"]').getAttribute('aria-label')"), "2 تنبيه غير مقروء");
    assert.equal(await evaluate("!!document.querySelector('[data-notification-id=\"102\"] a')"), false, "Unsafe links must never render");
    await click('[data-notification-id="101"] button');
    await wait("document.querySelector('[data-notification-id=\"101\"]')?.innerText.includes('مقروء') && !document.querySelector('[data-notification-id=\"101\"] button')");
    await open("/notifications");
    await wait("!!document.querySelector('[data-notification-id=\"101\"]') && !document.querySelector('[data-notification-id=\"101\"] button')");
    await wait("document.querySelector('.sidebar a[href=\"/notifications\"] [role=\"status\"]')?.getAttribute('aria-label')==='1 تنبيه غير مقروء'");
    await wait("!!document.querySelector('.internal-fields fieldset input[type=\"checkbox\"]') && document.body.innerText.includes('موظف تجريبي')");
    await input("#internal-title", "Fixture targeted notice");
    await evaluate("(()=>{const e=document.querySelector('#internal-body');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Fixture internal body');e.dispatchEvent(new Event('input',{bubbles:true}));})()");
    await click('.internal-fields fieldset input[type="checkbox"]');
    await evaluate("Array.from(document.querySelectorAll('.internal-composer label')).find(e=>e.innerText.includes('موظف تجريبي')).querySelector('input').click()");
    await evaluate("Array.from(document.querySelectorAll('.internal-composer label')).find(e=>e.innerText.includes('أؤكد')).querySelector('input').click()");
    await evaluate("document.querySelector('.internal-composer').requestSubmit()");
    await wait("!!document.querySelector('.internal-composer .success')");
    assert.equal(internalSends.size, 1, "Exactly one explicit internal send intent");
    assert.deepEqual([...internalSends.values()][0], { delivered: 2, duplicate: false });
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-internal button')).find(b=>b.innerText.includes('قراءة الكل')).click()");
    await wait("!document.querySelector('.sidebar a[href=\"/notifications\"] [role=\"status\"]')");
    assert.equal(notices.find(n => n.user_id === 2).read_at, null, "Another inbox must stay unread");
    notices.push({ id: 104, user_id: 1, title: "Mobile notice", body: "Mobile fixture", deep_link: "/orders", created_at: new Date().toISOString(), read_at: null });
    await open("/notifications");
    await wait("!!document.querySelector('[data-notification-id=\"104\"]')");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await wait("!!document.querySelector('.mobile-navigation-more [role=\"status\"]')");
    await click(".mobile-navigation-more");
    await wait("!!document.querySelector('[data-mobile-nav-page=\"/notifications\"] [role=\"status\"]')");
    await click('[data-mobile-nav-page="/notifications"]');
    await wait("!document.querySelector('[data-testid=\"mobile-navigation-dialog\"]')");
    assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), true, "Internal notifications mobile overflow");
    await fs.mkdir("generated-artifacts", { recursive: true });
    await fs.writeFile("generated-artifacts/internal-notifications-mobile.png", Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    permissions = ["view_notifications"];
    const callBoundary = calls.length;
    await open("/notifications");
    await wait("!!document.querySelector('[data-notification-id=\"104\"]') && !!document.querySelector('[data-mobile-nav-link=\"/notifications\"] [role=\"status\"]')");
    assert.equal(await evaluate("!!document.querySelector('.internal-composer') || !!document.querySelector('#notify-tab-compose')"), false, "Reader cannot compose or view WhatsApp");
    assert.equal(await evaluate("!!document.querySelector('[data-notification-id=\"104\"] a')"), false, "Reader cannot follow unauthorized order links");
    assert.equal(calls.slice(callBoundary).some(c => /notifications\/(overview|settings|recipients|messages|templates)/.test(c)), false, "Personal reader must not fetch global external data");
    language = "en";
    await open("/notifications");
    await wait("document.documentElement.lang==='en' && document.body.innerText.includes('My notifications')");
    await wait("document.querySelector('[data-mobile-nav-link=\"/notifications\"]')?.getAttribute('aria-label')?.includes('1 unread notifications')");
    assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), true, "English personal inbox mobile overflow");
    language = "ar";
    permissions = ["manage_alerts"];
    await open("/notifications");
    await wait("!!document.querySelector('.internal-composer') && document.body.innerText.includes('موظف تجريبي')");
    assert.equal(await evaluate("!!document.querySelector('#notify-tab-compose')"), false, "Internal sender needs no WhatsApp access");
    permissions = ["admin"];
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
    await open("/notifications"); await wait("!!document.querySelector('#notify-tab-compose')");
    await click("#notify-tab-compose"); await wait("!!document.querySelector('#notify-template') && document.body.innerText.includes('موظف تجريبي')");
    assert.equal(await evaluate("document.body.innerText.includes('غير مفعّلة')"), true);
    const select = async (selector, value) => {
      await wait(`Array.from(document.querySelector(${JSON.stringify(selector)})?.options || []).some(o=>o.value===${JSON.stringify(value)})`);
      return evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
    };
    const previewButton = "Array.from(document.querySelectorAll('#notify-panel-compose button')).find(b=>b.innerText.includes('معاينة الأهلية'))";
    const sendButton = "document.querySelector('#notify-panel-compose .notify-panel .notify-toolbar button.btn-primary')";
    await select("#notify-template", "1");
    await wait("!!document.querySelector('.notify-mapping-prompt')");
    assert.equal(await evaluate("document.querySelectorAll('select[id^=notify-param-]').length"),0,"Compose does not assign sources");
    assert.equal(await evaluate(`${previewButton}.disabled`),true,"Missing saved mapping blocks preview");
    await click("#notify-tab-templates");
    await wait("!!document.querySelector('#variable-map-1-0')");
    const catalog=await evaluate("Array.from(document.querySelector('#variable-map-1-0').options).map(o=>o.value)");
    for(const key of ["shift_name","date","time","day","customer_name","order_number","production_order_number","username","work_hours","overtime_hours","custom_text"])
      assert.ok(catalog.includes(key),`Catalog includes ${key}`);
    assert.equal(catalog.includes("password"),false,"Passwords are not variable sources");
    const saveMapping=async source=>{
      await select("#variable-map-1-0",source);
      await evaluate("document.querySelector('.notify-variable-editor .btn-primary').click()");
      await wait(`document.querySelector('#variable-map-1-0').value===${JSON.stringify(source)} && document.querySelector('.notify-variable-editor').innerText.includes('ربط المتغيرات محفوظ') && !document.querySelector('.notify-variable-editor .btn-primary').disabled`);
    };
    await saveMapping("recipient_name");
    assert.equal(mappingInputs.length,1,"Mapping saved separately from sending");
    for(const width of [390,768,1280]){
      await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width===390});
      await evaluate("document.querySelector('#variable-map-1-0').scrollIntoView({block:'center'})");
      assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),true,`Template mapping overflow at ${width}`);
      assert.equal(await evaluate("!!document.querySelector('#variable-map-1-0').labels.length"),true);
    }
    await click("#notify-tab-compose");
    await wait("!!document.querySelector('.notify-variable-slot')");
    await evaluate("document.querySelectorAll('#notify-panel-compose .notify-recipient input[type=checkbox]').forEach(e=>e.click())");
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2");
    assert.deepEqual(previewInputs.at(-1).variable_values,[{mode:"auto"}]);
    assert.equal(previewInputs.at(-1).mapping_revision,template.variable_mapping.revision);
    assert.equal(await evaluate("document.querySelectorAll('.notify-preview-body')[0].textContent.includes('موظف تجريبي') && document.querySelectorAll('.notify-preview-body')[1].textContent.includes('موظف آخر')"),true,"Each recipient has a personalized server body");
    for(const width of [390,768,1280]){
      await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width===390});
      await evaluate("document.querySelector('.notify-variable-slot').scrollIntoView({block:'center'})");
      assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),true,`Variable values/preview overflow at ${width}`);
      await fs.mkdir("generated-artifacts",{recursive:true});
      await fs.writeFile(`generated-artifacts/whatsapp-variables-${width}.png`,Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    }
    await send("Page.bringToFront");
    await evaluate("document.querySelectorAll('.notify-variable-mode input')[1].click()");
    await wait("!!document.querySelector('#variable-value-0')");
    assert.equal(await evaluate("document.querySelectorAll('.notify-preview-body').length"),0,"Changing value mode clears preview and confirmation");
    assert.equal(await evaluate(`${previewButton}.disabled`),true,"Missing manual value blocks preview");
    await input("#variable-value-0","Manual notice");
    await evaluate("document.querySelector('#variable-value-0').focus()");
    assert.equal(await evaluate("getComputedStyle(document.activeElement).outlineStyle!=='none'"),true,"Value input keyboard focus is visible");
    assert.equal(await evaluate("!!document.querySelector('#variable-value-0').labels.length"),true,"Manual input has a label");
    delayNextPreview = true;
    const completedBefore = completedPreviews;
    await evaluate(`${previewButton}.click()`);
    while(previewInputs.at(-1).variable_values[0].mode!=="manual") await new Promise(resolve=>setTimeout(resolve,25));
    await input("#variable-value-0","Newer manual notice");
    while(completedPreviews===completedBefore) await new Promise(resolve=>setTimeout(resolve,50));
    await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    assert.equal(await evaluate("document.querySelectorAll('.notify-preview-body').length"),0,"Late old preview cannot restore sendable state");
    settings.enabled=true;
    await click("#notify-tab-logs");
    await click("#notify-tab-compose");
    await wait("!!document.querySelector('#variable-value-0')");
    missingParameter=true;
    await evaluate(`${previewButton}.click()`);
    await wait("document.body.innerText.includes('غير متوفرة لهذا الموظف')");
    assert.equal(await evaluate(`${sendButton}.disabled`),true,"Missing recipient data blocks sending");
    missingParameter=false;
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2 && !document.body.innerText.includes('غير متوفرة لهذا الموظف')");
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-compose label')).find(e=>e.innerText.includes('أؤكد إرسال')).querySelector('input').click()");
    failNextSend=true;
    await evaluate(`${sendButton}.click()`);
    await wait("document.querySelector('.notify-variable-slot').disabled");
    await wait("document.body.innerText.includes('Fixture retry only')");
    await evaluate(`${sendButton}.click()`);
    await wait("document.body.innerText.includes('تمت إضافة 2 رسالة')");
    assert.equal(composeInputs.length,2,"Only explicitly confirmed fixture requests sent");
    assert.equal(composeInputs[0].request_id,composeInputs[1].request_id,"Retry retains same intent ID");
    assert.deepEqual(composeInputs[1].parameters,[],"Send uses saved mapping rather than editable sources");
    assert.deepEqual(composeInputs[1].variable_values,[{mode:"manual",value:"Newer manual notice"}]);
    assert.equal(composeInputs[1].preview_token,"fixture-preview-token","Confirmed send includes preview proof");
    await evaluate("document.querySelectorAll('#notify-panel-compose .notify-recipient input[type=checkbox]').forEach(e=>e.click())");
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2");
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-compose label')).find(e=>e.innerText.includes('أؤكد إرسال')).querySelector('input').click()");
    staleNextSend=true;
    await evaluate(`${sendButton}.click()`);
    await wait("document.body.innerText.includes('أعد المعاينة ثم أكد الإرسال')");
    assert.equal(await evaluate("document.querySelectorAll('.notify-preview-body').length"),0,"Rejected stale proof clears the preview");
    assert.equal(await evaluate("document.body.innerText.includes('لن يتغير معرّف الطلب')"),false,"Stale proof must not suggest retrying the rejected intent");
    const rejectedIntent=composeInputs.at(-1).request_id;
    const sentBeforeRepreview=composeInputs.length;
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2");
    assert.equal(await evaluate(`${sendButton}.disabled`),true,"New preview requires explicit confirmation again");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('#notify-panel-compose label')).find(e=>e.innerText.includes('أؤكد إرسال')).querySelector('input').checked"),false);
    assert.equal(composeInputs.length,sentBeforeRepreview,"Preview never submits a message");
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-compose label')).find(e=>e.innerText.includes('أؤكد إرسال')).querySelector('input').click()");
    await evaluate(`${sendButton}.click()`);
    await wait("document.body.innerText.includes('تمت إضافة 2 رسالة')");
    assert.notEqual(composeInputs.at(-1).request_id,rejectedIntent,"New confirmation uses a new intent after definitive stale rejection");
    await click("#notify-tab-templates");await wait("!!document.querySelector('#variable-map-1-0')");
    await saveMapping("order_number");
    await click("#notify-tab-compose");await wait("!!document.querySelector('#variable-record-0')");
    await wait("document.querySelector('#variable-record-0').options.length===2");
    await select("#variable-record-0","7");
    await evaluate("document.querySelectorAll('#notify-panel-compose .notify-recipient input[type=checkbox]').forEach(e=>e.click())");
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2");
    assert.deepEqual(previewInputs.at(-1).variable_values,[{mode:"record",value:"7"}]);
    assert.equal(await evaluate("document.querySelector('.notify-preview-body').textContent.includes('O-7')"),true,"Record selector supplies the mapped value");
    await click("#notify-tab-templates");await wait("!!document.querySelector('#variable-map-1-0')");
    await saveMapping("shift_name");
    await click("#notify-tab-compose");await wait("!!document.querySelector('#attendance-context-date')");
    await input("#attendance-context-date","2026-01-01");
    await evaluate(`${previewButton}.click()`);
    await wait("document.querySelectorAll('.notify-preview-body').length===2");
    assert.equal(previewInputs.at(-1).attendance_date,"2026-01-01");
    await click("#notify-tab-templates");await wait("!!document.querySelector('#variable-map-1-0')");
    await saveMapping("username");
    await click("#notify-tab-compose");await wait("!!document.querySelector('#notify-template')");
    await select("#notify-template","3");
    assert.equal(await evaluate("document.querySelectorAll('.notify-variable-slot').length"),0,"Zero-variable templates require no value fields");
    language="en";await open("/notifications");await wait("!!document.querySelector('#notify-tab-compose')");
    await click("#notify-tab-compose");await wait("!!document.querySelector('#notify-template')");
    await select("#notify-template","1");
    assert.equal(await evaluate("document.querySelector('.notify-variable-source').innerText.includes('Username') && !/[\\u0600-\\u06ff]/.test(document.querySelector('.notify-variable-source').innerText)"),true,"English saved source labels are localized");
    await click("#notify-tab-templates");await wait("!!document.querySelector('#variable-map-1-0')");
    assert.equal(await evaluate("!/[\\u0600-\\u06ff]/.test(document.querySelector('#variable-map-1-0').innerText)"),true,"English source catalog is localized");
    settings.enabled=false;language="ar";
    await open("/notifications");await wait("!!document.querySelector('#notify-tab-compose')");
    await click("#notify-tab-compose");await wait("!!document.querySelector('#notify-template')");
    await fs.mkdir("generated-artifacts", { recursive: true });
    await fs.writeFile("generated-artifacts/notifications-ui-desktop.png", Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    await click("#notify-tab-attendance"); await wait("!!document.querySelector('#attendance-enabled')");
    assert.equal(await evaluate("document.querySelector('#attendance-enabled').checked"),false);
    assert.equal(await evaluate("document.querySelector('#attendance-start-minutes').value"),"30");
    assert.equal(await evaluate("document.querySelector('#attendance-end-minutes').value"),"15");
    assert.equal(await evaluate("document.querySelector('#attendance-check_in-template').options.length"),2,"Only supported three-parameter templates allowed");
    await click("#attendance-enabled");
    assert.equal(await evaluate("document.querySelector('#attendance-save').disabled"),true,"Activation requires explicit confirmation");
    await click("#attendance-enabled");
    await input("#attendance-start-minutes","35");
    await click("#attendance-save");
    await wait("document.body.innerText.includes('تم حفظ إعدادات رسائل الحضور')");
    assert.equal(attendance.enabled,false,"Preparation must not enable sending");
    assert.equal(attendance.start_minutes,35,"Timing changes must persist");
    for (const width of [390,768,1280]) {
      await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width===390});
      await evaluate("document.querySelector('#notify-panel-attendance').scrollIntoView({block:'start'})");
      await new Promise(resolve=>setTimeout(resolve,120));
      assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),true,`Attendance overflow at ${width}`);
      assert.equal(await evaluate("Array.from(document.querySelectorAll('#notify-panel-attendance input,#notify-panel-attendance select')).every(e=>!!e.labels?.length)"),true,"Attendance controls have associated labels");
      await fs.writeFile(`generated-artifacts/attendance-ui-${width}.png`,Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    }
    await evaluate("document.querySelector('#attendance-start-minutes').focus()");
    await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
    await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
    assert.equal(await evaluate("document.activeElement.id"),"attendance-end-minutes","Attendance inputs support keyboard navigation");
    await click("#notify-tab-logs"); await wait("!!document.querySelector('select[aria-label=\"تصفية حسب الحالة\"]')");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.notify-log-row button')).some(b=>b.innerText.includes('إعادة'))"), false);
    await evaluate("(()=>{const e=document.querySelector('select[aria-label=\"تصفية حسب الحالة\"]');e.value='unknown';e.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await wait("document.querySelector('select[aria-label=\"تصفية حسب الحالة\"]').value==='unknown'");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(calls.some(call => call.includes("status=unknown")), "Status filtering must reach the server");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), true, "Notifications mobile overflow");
    await fs.writeFile("generated-artifacts/notifications-ui-mobile.png", Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    await click("#notify-tab-archive");
    await wait("document.querySelectorAll('.notify-archive-row').length===25");
    assert.equal(await evaluate("!!document.querySelector('.notify-archive-body img')"),false,"Message text cannot execute HTML");
    await wait("document.querySelectorAll('.notify-attachment').length===10 && document.querySelectorAll('.notify-attachment button').length===2");
    assert.equal(await evaluate("!!document.querySelector('.notify-attachment img,.notify-attachment audio,.notify-attachment video,.notify-attachment iframe')"),false,"Attachments must not load or execute automatically");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.notify-attachment [role=status]')).every(e=>e.textContent.trim().length>0)"),true,"Every media state has a readable label");
    assert.equal(await evaluate("document.body.innerText.includes('25 MiB') && document.body.innerText.includes('10 GiB')"),true,"Approved storage limits are visible");
    await send("Page.bringToFront");
    await evaluate("document.querySelector('.notify-attachment button').focus()");
    assert.equal(await evaluate("document.activeElement===document.querySelector('.notify-attachment button')"),true,"Download control is focusable");
    assert.equal(await evaluate("getComputedStyle(document.activeElement).outlineStyle!=='none'"),true,"Keyboard focus is visible");
    await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:"\r",unmodifiedText:"\r"});
    await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await wait("!!document.querySelector('.notify-attachment [role=alert]')");
    assert.equal(attachmentCalls,1,"Keyboard download produces exactly one protected request");
    assert.equal(await evaluate("document.querySelector('.notify-attachment [role=alert]').innerText.includes('غير محفوظ')"),true,"Unstored attachment failure is explicit");
    attachmentFailure=false;
    await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:path.join(temp,"downloads")},null);
    await click(".notify-attachment button");
    await wait("!document.querySelector('.notify-attachment button').disabled");
    assert.equal(attachmentCalls,2,"Successful retry uses the same protected route");
    for(const width of [390,768,1280]){
      await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width===390});
      await evaluate("document.querySelector('.notify-attachment').scrollIntoView({block:'center'})");
      assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),true,`Attachment overflow at ${width}`);
      assert.equal(await evaluate("document.querySelector('.notify-attachment button').getBoundingClientRect().height>=44"),true,"Download tap target is at least 44px");
      await fs.writeFile(`generated-artifacts/whatsapp-attachments-${width}.png`,Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    }
    language="en";await open("/notifications");await wait("!!document.querySelector('#notify-tab-archive')");
    await click("#notify-tab-archive");
    await wait("!!document.querySelector('.notify-attachment button') && document.querySelector('.notify-attachment').innerText.includes('permanently')");
    assert.equal(await evaluate("document.body.innerText.includes('Permanent retention without automatic deletion')"),true,"English retention policy is shown");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.notify-attachment [role=status]')).every(e=>!/[\\u0600-\\u06ff]/.test(e.innerText))"),true,"English attachment statuses have no Arabic fallback");
    language="ar";await open("/notifications");await wait("!!document.querySelector('#notify-tab-archive')");
    await click("#notify-tab-archive");await wait("document.querySelectorAll('.notify-archive-row').length===25");
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-archive button')).find(b=>b.innerText.includes('مزامنة')).click()");
    await wait("document.body.innerText.includes('اكتملت المزامنة')");
    assert.equal(syncCalls,1,"Mirror can synchronize its archive without sending a message");
    await evaluate("Array.from(document.querySelectorAll('#notify-panel-archive nav button')).find(b=>b.innerText.includes('التالي')).click()");
    await wait("document.querySelectorAll('.notify-archive-row').length===2");
    for (const width of [390,768,1280]) {
      await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width===390});
      await evaluate("document.querySelector('#notify-panel-archive').scrollIntoView({block:'start'})");
      await new Promise(resolve=>setTimeout(resolve,120));
      assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),true,`Archive overflow at ${width}`);
      await fs.writeFile(`generated-artifacts/whatsapp-archive-${width}.png`,Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    }
    await click("#notify-tab-settings");
    await wait("document.body.innerText.includes('META_VERIFY_TOKEN')");
    assert.equal(await evaluate("!!document.querySelector('#app-secret') || !!document.querySelector('#verify-token')"),false,"Project secret fields must not invite conflicting edits");
    assert.equal(await evaluate("document.body.innerText.includes('https://fixture.example/api/notifications/webhook')"),true,"Full production webhook path shown");
    assert.equal(await evaluate("document.body.innerText.includes('نسخة مرآة') || document.body.innerText.includes('تسحب')"),true,"Mirror role explained");
    await fs.writeFile("generated-artifacts/whatsapp-settings.png",Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    await open("/admin"); await wait("!!document.querySelector('#admin-tab-api-integrations')");
    await click("#admin-tab-api-integrations"); await wait("!!document.querySelector('.integrations-page')");
    assert.equal(await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), true, "Integrations mobile overflow");
    const create = await evaluate("(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.innerText.includes('إنشاء مفتاح')); if(!b)return false;b.click();return true;})()");
    assert.ok(create, "Key creation available");
    await wait("!!document.querySelector('#api-key-name')");
    await input("#api-key-name", "Fixture key");
    const expirySelector = await evaluate("document.querySelector('input[type=\"datetime-local\"]')?.id || document.querySelector('input[type=\"date\"]')?.id");
    await input(`#${expirySelector}`, new Date(Date.now() + 86400000).toISOString().slice(0, 16));
    await evaluate("document.querySelector('input[type=\"checkbox\"]').click()");
    await evaluate("document.querySelector('.integration-form').requestSubmit()");
    await wait("document.body.innerText.includes('mpbf_FIXTURE_ONLY_NOT_A_REAL_KEY')");
    assert.equal(await evaluate("Object.values(localStorage).some(v=>v.includes('mpbf_FIXTURE')) || Object.values(sessionStorage).some(v=>v.includes('mpbf_FIXTURE'))"), false);
    const dismissed = await evaluate("(()=>{const b=document.querySelector('.integration-token button[aria-label]');if(!b)return false;b.click();return true;})()");
    assert.ok(dismissed, "One-time key has explicit dismiss");
    await wait("!document.body.innerText.includes('mpbf_FIXTURE_ONLY_NOT_A_REAL_KEY')");
    assert.deepEqual(errors, [], "No runtime exceptions");
    console.log("PASS fixture browser: template-source catalog and saved mappings; manual/automatic/record values, attendance date, individual previews, late-response protection, proof-bound send and retry; Arabic/English labels and phone/tablet/desktop layouts; existing private WhatsApp attachments, archive, attendance preparation, internal inbox and API-key flows. No real service called.");
  } finally {
    if (ws) ws.terminate(); if (chrome) chrome.kill();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
