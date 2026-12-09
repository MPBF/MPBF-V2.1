// Real React components with synthetic browser-only API fixtures. No sign-in,
// application credentials, business writes or published database access.
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const { spawn, execFileSync } = require("node:child_process");
const WebSocket = require("ws");

(async () => {
  const temp = await fs.mkdtemp("/tmp/factory-settings-ui-");
  let server, chrome, ws;
  try {
    await build({ stdin: { contents: `
      import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
      import SettingsAdmin from './client/src/pages/admin/SettingsAdmin';
      import i18n from './client/src/i18n';import './client/src/index.css';
      const en=new URLSearchParams(location.search).has('en');
      await i18n.changeLanguage(en?'en':'ar');document.documentElement.dir=en?'ltr':'rtl';
      window.calls=[];window.failGet=new URLSearchParams(location.search).has('fail');window.failPut=false;window.failLogo=false;window.conflict=false;window.linked=false;window.delay=0;
      window.deferredGeo=null;window.geoDenied=false;window.updates=0;
      window.addEventListener('attendance:updated',()=>window.updates++);
      Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
        getCurrentPosition(ok,fail){if(window.geoDenied)fail({code:1});else window.deferredGeo=()=>ok({coords:{latitude:25.123456,longitude:47.654321}})}
      }});
      window.policy={configured:true,revision:'a'.repeat(64),scheduledAttendance:true,
        sites:[{id:'fixture-main',name:'Main fixture',latitude:24,longitude:46,radiusMeters:300}],
        gpsAccuracyThresholdMeters:200,weeklyRestDay:'friday',dailyBasicHours:8,overtimeMultiplier:1.5,
        restDayOvertimeEnabled:false,maxDailyOvertimeHours:4,shiftOverridePriority:'shift_overrides_factory'};
      window.profile={name:'Factory fixture',name_ar:'مصنع تجريبي',working_hours_per_day:11,default_language:'ar'};
      window.sys=[{id:1,setting_key:'company_logo_data_url',setting_value:''},{id:2,setting_key:'company_logo_file_name',setting_value:''}];
      const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
      window.fetch=async(path,options={})=>{
        const method=options.method||'GET',body=options.body?JSON.parse(options.body):undefined;
        window.calls.push({path:String(path),method,body});
        // Capture the server snapshot at request time to test genuinely late replies.
        const snapshot=structuredClone(window.policy);const delay=window.delay;
        await new Promise(r=>setTimeout(r,delay||25));
        if(String(path).startsWith('/api/factory-attendance')){
          if(method==='GET')return window.failGet?json({message_en:'Synthetic load failure',message:'تعذر التحميل التجريبي'},503):json(snapshot);
          if(window.failPut)return json({message_en:'Synthetic save failure',message:'تعذر الحفظ التجريبي'},503);
          if(window.linked)return json({code:'SITE_IN_USE'},409);
          if(window.conflict)return json({code:'SETTINGS_CONFLICT'},409);
          window.policy={...body,configured:true,revision:'b'.repeat(64),sites:body.sites.map((site,index)=>({...site,id:site.id||'fixture-'+index}))};
          return json(window.policy);
        }
        if(String(path).startsWith('/api/company-profile')){
          if(method==='PUT'){window.profile={...window.profile,...body};return json(window.profile)}
          return json(window.profile);
        }
        if(String(path).startsWith('/api/system-settings')){
          if(method==='GET')return json(window.sys);
          if(window.failLogo)return json({message_en:'Synthetic logo failure',message:'تعذر حفظ الشعار التجريبي'},503);
          if(method==='PUT'){const id=Number(String(path).split('/').pop());window.sys=window.sys.map(row=>row.id===id?{...row,...body}:row);return json({})}
        }
        throw Error('Unexpected fixture request: '+path);
      };
      function App(){const[token,setToken]=useState(0);
        return <main style={{padding:16,maxWidth:1100,margin:'auto'}}>
          <button id="fixture-refresh" onClick={()=>setToken(value=>value+1)}>Refresh fixture</button>
          <button id="fixture-language" onClick={async()=>{const next=i18n.language.startsWith('en')?'ar':'en';await i18n.changeLanguage(next);document.documentElement.dir=next==='en'?'ltr':'rtl'}}>Language</button>
          <SettingsAdmin refreshToken={token}/></main>
      }createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, platform: "browser", format: "esm",
      jsx: "automatic", outfile: temp + "/check.js", logLevel: "silent",
      external: ["/fonts/*"], loader: { ".png": "dataurl", ".svg": "dataurl" } });
    server = http.createServer(async (req, res) => {
      const pathname = req.url.split("?")[0];
      if (pathname === "/check.js" || pathname === "/check.css") {
        res.setHeader("Content-Type", pathname.endsWith(".css") ? "text/css" : "text/javascript");
        return res.end(await fs.readFile(temp + pathname));
      }
      if (pathname.startsWith("/fonts/")) { res.statusCode = 404; return res.end(); }
      res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    chrome = spawn(execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let text = ""; const timer = setTimeout(() => reject(Error("Chrome timeout")), 20000);
      chrome.stderr.on("data", chunk => {
        text += chunk; const match = text.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    ws = new WebSocket(address); await new Promise(resolve => ws.once("open", resolve));
    let serial = 0, session; const pending = new Map(), errors = [];
    ws.on("message", raw => {
      const data = JSON.parse(raw);
      if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.text);
      if (!data.id) return;
      const waiter = pending.get(data.id); pending.delete(data.id);
      if (data.error) waiter?.reject(Error(data.error.message)); else waiter?.resolve(data.result);
    });
    const send = (method, params = {}, attached = true) => new Promise((resolve, reject) => {
      const id = ++serial; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(attached && session ? { sessionId: session } : {}) }));
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, false);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, false)).sessionId;
    await send("Page.enable"); await send("Runtime.enable");
    await send("Network.enable");
    await send("Network.setBlockedURLs", { urls: ["*tile.openstreetmap.org*"] });
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 200; i++) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error("Timeout: " + expression);
    };
    const clickText = text => evaluate(`(()=>{
      const button=[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===${JSON.stringify(text)});
      if(!button||button.disabled)throw Error('Missing/enabled button: '+${JSON.stringify(text)});button.click();
    })()`);
    const setInput = (selector, value) => evaluate(`(()=>{
      const input=document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(input.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    const busyDone = () => wait("[...document.querySelectorAll('form')].every(form=>form.getAttribute('aria-busy')==='false')");
    await fs.mkdir("generated-artifacts/factory-settings", { recursive: true });
    for (const width of [390, 1440]) for (const english of [false, true]) {
      const t = (ar, en) => english ? en : ar;
      await send("Emulation.setDeviceMetricsOverride", { width, height: 950, deviceScaleFactor: 1, mobile: width < 600 });
      await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/${english ? "?en" : ""}` });
      await wait("!!document.querySelector('.settings-site-row')"); await busyDone();
      assert.equal(await evaluate("document.querySelectorAll('#work-hours-day,#holiday-day,#overtime-factor,#factory-timezone').length"), 0);
      assert.equal(await evaluate("document.querySelectorAll('.settings-policy input[type=checkbox]').length"), 1, "Unused legacy overtime is not an editable control");
      // Identity changes never write central attendance settings or historical hours.
      await setInput("#profile-name", "Updated fixture");
      await evaluate("window.failLogo=true");
      await clickText(t("حفظ الهوية", "Save identity")); await busyDone();
      assert.equal(await evaluate("!!document.querySelector('.settings-layout > div .success')"), false);
      assert.equal(await evaluate("document.querySelector('#profile-name').value"), "Updated fixture");
      await evaluate("window.failLogo=false");
      await clickText(t("إعادة محاولة الحفظ", "Retry save")); await busyDone();
      const identity = await evaluate("window.calls.filter(c=>c.method!=='GET')");
      assert.ok(identity.some(c => c.path === "/api/company-profile"));
      assert.ok(identity.every(c => c.path === "/api/company-profile" || /^\/api\/system-settings\/[12]$/.test(c.path)));
      assert.ok(!("working_hours_per_day" in identity[0].body));
      assert.equal(await evaluate("window.profile.working_hours_per_day"), 11);
      await clickText(t("إضافة موقع", "Add site"));
      await wait("!!document.querySelector('[data-testid=attendance-site-map]')");
      assert.equal(await evaluate("document.querySelector('.settings-site-list').textContent.includes('site-')"), false);
      assert.equal(await evaluate("document.querySelector('.settings-site-editor details').open"), false);
      await setInput(".settings-site-editor input:not([type=number])", "New fixture");
      await evaluate("window.geoDenied=true");
      await clickText(t("استخدام موقع الجهاز", "Use device location"));
      await wait("!!document.querySelector('[role=alert]')");
      assert.equal(await evaluate("document.querySelector('.settings-site-editor input:not([type=number])').value"), "New fixture");
      await evaluate("document.querySelector('#fixture-language').click()");
      await wait(`document.documentElement.dir==='${english ? "rtl" : "ltr"}'`); await busyDone();
      assert.equal(await evaluate("document.querySelector('.settings-site-editor input:not([type=number])').value"), "New fixture");
      assert.equal(await evaluate("document.querySelector('[role=alert]').textContent.includes('Location permission')"), !english);
      await evaluate("document.querySelector('#fixture-language').click()");
      await wait(`document.documentElement.dir==='${english ? "ltr" : "rtl"}'`); await busyDone();
      // Keyboard-only map selection works even with unavailable tiles.
      await evaluate("document.querySelector('[data-testid=attendance-site-map]').focus()");
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await clickText(t("اختيار النقطة للمسودة", "Use point in draft"));
      await clickText(t("إضافة الموقع للمسودة", "Add site to draft"));
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-row').length"), 2);
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-status.is-draft').length"), 1);
      assert.equal(await evaluate("window.calls.filter(c=>c.path==='/api/factory-attendance'&&c.method==='PUT').length"), 0);
      await evaluate("window.failPut=true");
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-row').length"), 2);
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-status.is-draft').length"), 1);
      await evaluate("window.failPut=false");
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      const attempts = await evaluate("window.calls.filter(c=>c.path==='/api/factory-attendance'&&c.method==='PUT').map(c=>c.body.sites[1].id)");
      assert.ok(attempts.every(id => /^site-[a-f0-9-]{36}$/.test(id)), "New site has an independent identity in every save payload");
      assert.equal(new Set(attempts).size, 1, "New site identity stays fixed across save retry");
      assert.equal(await evaluate("window.policy.sites[1].radiusMeters"), 300);
      assert.equal(await evaluate("window.updates"), 1);
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-status.is-draft').length"), 0);
      // An edit clears success; a delayed refresh cannot replace newer drafts.
      await evaluate("document.querySelector('.settings-policy input[type=checkbox]').click()");
      assert.equal(await evaluate("!!document.querySelector('.settings-section:last-child .success')"), false);
      await evaluate("window.delay=200;document.querySelector('#fixture-refresh').click()");
      await wait("document.querySelector('.settings-section:last-child form').getAttribute('aria-busy')==='true'");
      await busyDone();
      assert.equal(await evaluate("document.querySelector('.settings-policy input[type=checkbox]').checked"), false);
      await evaluate("window.delay=0");
      // Network errors on reload and stale-server conflicts must retain dirty values.
      await evaluate("window.failPut=true");
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      await evaluate("window.failPut=false;window.failGet=true");
      await clickText(t("إعادة تحميل الإعدادات", "Reload settings")); await busyDone();
      assert.equal(await evaluate("document.querySelector('.settings-policy input[type=checkbox]').checked"), false);
      await evaluate("window.failGet=false;window.conflict=true");
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      assert.equal(await evaluate("document.querySelector('.settings-policy input[type=checkbox]').checked"), false);
      assert.equal(await evaluate("!!document.querySelector('.settings-section:last-child .success')"), false);
      // Declining replacement after fetching current settings retains the draft.
      await evaluate("window.confirm=()=>false");
      await clickText(t("إعادة تحميل الإعدادات", "Reload settings")); await busyDone();
      assert.equal(await evaluate("document.querySelector('.settings-policy input[type=checkbox]').checked"), false);
      await evaluate("window.conflict=false");
      // Edit local site + asynchronous GPS: name entered during locating survives.
      await evaluate("document.querySelector('.settings-site-row:last-child button').click()");
      await evaluate("window.geoDenied=false");
      await clickText(t("استخدام موقع الجهاز", "Use device location"));
      await setInput(".settings-site-editor input:not([type=number])", "Newer site name");
      await evaluate("window.deferredGeo()");
      await wait("!document.querySelector('.settings-site-editor button').disabled");
      assert.equal(await evaluate("document.querySelector('.settings-site-editor input:not([type=number])').value"), "Newer site name");
      await clickText(t("استخدام الموقع", "Use site"));
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      assert.equal(await evaluate("window.policy.sites[1].latitude"), 25.123456);
      // Cancellation never leaves an empty site behind.
      await clickText(t("إضافة موقع", "Add site"));
      await wait("!!document.querySelector('.settings-site-editor')");
      await evaluate("document.querySelector('.settings-site-editor .settings-site-actions:last-of-type button:last-child').click()");
      await wait("!document.querySelector('.settings-site-editor')");
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-row').length"), 2);
      // Confirmed removal remains a draft until saved; shift references recover safely.
      await evaluate("document.querySelector('.settings-site-row:last-child button:last-child').click()");
      await clickText(t("إزالة من المسودة", "Remove from draft"));
      assert.equal(await evaluate("window.policy.sites.length"), 2);
      await evaluate("window.linked=true");
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-row').length"), 2);
      await evaluate("window.linked=false");
      await evaluate("document.querySelector('.settings-site-row:last-child button:last-child').click()");
      await clickText(t("إزالة من المسودة", "Remove from draft"));
      await clickText(t("حفظ إعدادات الحضور", "Save attendance settings")); await busyDone();
      assert.equal(await evaluate("window.policy.sites.length"), 1);
      await evaluate("document.querySelector('#fixture-refresh').click()"); await busyDone();
      assert.equal(await evaluate("document.querySelectorAll('.settings-site-row').length"), 1);
      assert.equal(await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"), true, `overflow ${width}/${english}`);
      const screenshot = await send("Page.captureScreenshot", { format: "jpeg", quality: 75, captureBeyondViewport: false });
      await fs.writeFile(`generated-artifacts/factory-settings/${english ? "en" : "ar"}-${width}.jpg`, Buffer.from(screenshot.data, "base64"));
      console.log(`PASS ${width}px ${english ? "English" : "Arabic"}: identity isolation, map, keyboard, denied GPS, local drafts, save retry, late refresh, GPS edits, cancel, linked deletion and reopen`);
    }
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?en&fail` });
    await wait("!!document.querySelector('.settings-section:last-child [role=alert]')");
    assert.equal(await evaluate("document.querySelectorAll('.settings-section:last-child form').length"), 0);
    await evaluate("window.failGet=false");
    await clickText("Retry");
    await wait("!!document.querySelector('.settings-site-row')"); await busyDone();
    console.log("PASS initial load failure and explicit retry without editable fallback defaults");
    assert.deepEqual(errors, []);
  } finally {
    ws?.close();
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      await new Promise(resolve => { chrome.once("exit", resolve); chrome.kill("SIGKILL"); });
    }
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
