// Real React component, synthetic HTTP responses only. No real sessions or attendance writes.
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const { spawn, execFileSync } = require("node:child_process");
const WebSocket = require("ws");
(async () => {
  const temp = await fs.mkdtemp("/tmp/attendance-workbook-ui-");
  let server, chrome, ws;
  try {
    await build({ stdin: { contents: `
      import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
      import Page from './client/src/pages/AttendanceWorkbook';
      import i18n from './client/src/i18n';import './client/src/pages/human-resources.css';
      import './client/src/styles/theme-tokens.css';
      const en=new URLSearchParams(location.search).has('en');await i18n.changeLanguage(en?'en':'ar');
      document.documentElement.dir=en?'ltr':'rtl';
      window.calls=[];window.writes=0;window.loseReply=false;window.previewMode='changed';window.saved=0;
      window.fetch=async(path,options={})=>{
        window.calls.push({path:String(path),method:options.method||'GET',body:options.body});
        await new Promise(r=>setTimeout(r,60));
        if(String(path).includes('/commit')){
          if(!window.writes)window.writes++;
          if(window.loseReply){window.loseReply=false;return new Response(JSON.stringify({message:'Synthetic lost reply'}),{status:503})}
          return new Response(JSON.stringify({success:true,corrected:1}),{status:200});
        }
        if(String(path).includes('/preview')){
          if(window.previewMode==='http-error')return new Response(JSON.stringify({message:'رسالة خطأ الملف'}),{status:400});
          const error=window.previewMode==='error',empty=window.previewMode==='empty';
          return new Response(JSON.stringify({id:'00000000-0000-4000-a000-000000000001',month:'2026-11',
            expiresAt:new Date(Date.now()+1200000).toISOString(),changedCount:empty||error?0:1,errorCount:error?1:0,unchangedCount:empty?30:29,
            rows:empty?[]:[{row:2,userId:7,name:en?'Synthetic employee':'موظف تجريبي',date:'2026-11-30',
              before:['2026-11-30 19:00:00','','','2026-12-01 03:00:00'],
              after:['2026-11-30 19:00:00','','','2026-12-01 04:00:00'],...(error?{error:en?'Synthetic conflict':'تعارض تجريبي'}:{})}]}),{status:200});
        }
        return new Response('synthetic workbook',{status:200});
      };
      function App(){const[month,setMonth]=useState('2026-11'),[lang,setLang]=useState(en?'en':'ar');
        return <main className="hr-page"><label>Test month<input id="test-month" type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
          <button id="test-language" onClick={async()=>{const next=lang==='en'?'ar':'en';await i18n.changeLanguage(next);setLang(next);document.documentElement.dir=next==='en'?'ltr':'rtl'}}>Language</button>
          <Page month={month} userId="7" sectionId="A" disabled={false} onSaved={()=>window.saved++}/></main>
      }createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, platform: "browser", format: "esm", jsx: "automatic", outfile: temp + "/check.js", logLevel: "silent" });
    server = http.createServer(async (req, res) => {
      const path = req.url.split("?")[0];
      if (path === "/check.js" || path === "/check.css") {
        res.setHeader("Content-Type", path.endsWith("css") ? "text/css" : "text/javascript");
        return res.end(await fs.readFile(temp + path));
      }
      res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"><style>*{box-sizing:border-box}body{margin:0;font-family:Arial}main{padding:16px;min-width:0}</style></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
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
      data.error ? waiter.reject(Error(data.error.message)) : waiter.resolve(data.result);
    });
    const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
      const id = ++serial; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, true);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, true)).sessionId;
    await send("Page.enable"); await send("Runtime.enable");
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.text); return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 30)); }
      throw Error("Timeout: " + expression);
    };
    const choose = () => evaluate(`(()=>{const data=new DataTransfer();data.items.add(new File(['synthetic'],'attendance.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));const input=document.querySelector('.attendance-workbook input[type=file]');input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const preview = async () => {
      await choose(); await wait("!document.querySelector('.attendance-workbook-upload button').disabled");
      await evaluate("document.querySelector('.attendance-workbook-upload button').click()");
      await wait("!!document.querySelector('.attendance-workbook-preview') && document.querySelector('.attendance-workbook').getAttribute('aria-busy')==='false'");
    };
    await fs.mkdir("generated-artifacts/attendance", { recursive: true });
    for (const width of [390, 768, 1440]) for (const en of [false, true]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 950, deviceScaleFactor: 1, mobile: width < 600 });
      await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/${en ? "?en" : ""}` });
      await wait("!!document.querySelector('.attendance-workbook-upload')");
      await evaluate("document.querySelector('.attendance-workbook-download').click()");
      await wait("document.querySelector('.attendance-workbook').getAttribute('aria-busy')==='false' && window.calls.length===1");
      await preview();
      assert.equal(await evaluate("document.querySelector('.attendance-workbook-commit').disabled"), true);
      assert.equal(await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"), true, `overflow ${width} ${en}`);
      assert.equal(await evaluate("document.querySelectorAll('.attendance-workbook-time-pair').length"), 4);
      assert.equal(await evaluate("document.querySelector('.attendance-workbook').textContent.includes('2026-12-01 04:00:00')"), true);
      await evaluate("document.querySelector('.attendance-workbook-confirm input').focus()");
      assert.equal(await evaluate("document.activeElement.matches('.attendance-workbook-confirm input')"), true);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      await wait("!document.querySelector('.attendance-workbook-commit').disabled");
      const screenshot = await send("Page.captureScreenshot", { format: "jpeg", quality: 75, captureBeyondViewport: false });
      await fs.writeFile(`generated-artifacts/attendance/${en ? "en" : "ar"}-${width}.jpg`, Buffer.from(screenshot.data, "base64"));
      await evaluate("window.loseReply=true;document.querySelector('.attendance-workbook-commit').click();document.querySelector('.attendance-workbook-commit').click()");
      await wait("document.querySelector('.attendance-workbook').textContent.includes('Synthetic lost reply')");
      assert.equal(await evaluate("window.writes"), 1);
      assert.equal(await evaluate("window.calls.filter(call=>call.path.includes('/commit')).length"), 1);
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-preview')"), true);
      await evaluate("document.querySelector('.attendance-workbook-commit').click()");
      await wait("window.saved===1");
      assert.equal(await evaluate("window.writes"), 1);
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-preview')"), false);
      await evaluate("window.previewMode='error'"); await preview();
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-commit')"), false);
      await evaluate("window.previewMode='empty'"); await preview();
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-commit')"), false);
      await evaluate("window.previewMode='changed'"); await preview();
      await evaluate("document.querySelector('#test-language').click()");
      await wait(`document.documentElement.dir==='${en ? "rtl" : "ltr"}'`);
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-preview')"), true);
      await evaluate("window.previewMode='http-error'");
      await choose();
      await evaluate("document.querySelector('.attendance-workbook-upload button').click()");
      await wait("document.querySelector('.attendance-workbook').textContent.includes('رسالة خطأ الملف')");
      assert.equal(await evaluate("!!document.querySelector('.attendance-workbook-preview')"), false);
      await evaluate("window.previewMode='changed'"); await preview();
      await evaluate("(()=>{const input=document.querySelector('#test-month');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2026-10');input.dispatchEvent(new Event('change',{bubbles:true}));input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await wait("!document.querySelector('.attendance-workbook-preview')");
      const paths = await evaluate("window.calls.map(call=>call.path)");
      assert.ok(paths.every(path => path.endsWith("/commit") || path.includes("month=2026-11") && path.includes("user_id=7") && path.includes("section_id=A")));
      console.log(`PASS ${width}px ${en ? "English" : "Arabic"} preview, timestamps, keyboard confirmation, lost response retry, errors, no-change, live language, filters and responsive layout`);
    }
    assert.deepEqual(errors, []);
  } finally {
    ws?.close(); chrome?.kill("SIGKILL");
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
