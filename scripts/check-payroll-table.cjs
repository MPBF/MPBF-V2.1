// Isolated presentation regression checks. All payroll traffic uses synthetic fixtures.
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const WebSocket = require("ws");

(async () => {
  const baseline = process.argv.includes("--baseline");
  const temp = await fs.mkdtemp("/tmp/payroll-table-");
  const output = path.resolve("generated-artifacts/payroll-table");
  await fs.mkdir(output, { recursive: true });
  let server, chrome, ws, session, serial = 0, checks = 0;
  const pending = new Map(), errors = [];
  const check = (name, value) => { assert.ok(value, name); checks++; console.log("PASS", name); };
  try {
    await build({
      plugins: baseline ? [{
        name: "original-payroll-presentation",
        setup(builder) {
          builder.onLoad({ filter: /[\\/]pages[\\/]MonthlyPayroll\.tsx$/ }, args => ({
            contents: execFileSync("git", ["show", "HEAD:client/src/pages/MonthlyPayroll.tsx"], { encoding: "utf8" }),
            loader: "tsx", resolveDir: path.dirname(args.path),
          }));
          builder.onLoad({ filter: /[\\/]pages[\\/]monthly-payroll\.css$/ }, () => ({
            contents: execFileSync("git", ["show", "HEAD:client/src/pages/monthly-payroll.css"], { encoding: "utf8" }), loader: "css",
          }));
        },
      }] : [],
      stdin: { contents: `
        import React from 'react';import {createRoot} from 'react-dom/client';
        import Payroll from './client/src/pages/MonthlyPayroll';import i18n from './client/src/i18n';
        const root=createRoot(document.getElementById('root'));let key=0;
        window.requests=[];window.exports=[];
        window.load=async(language='en',count=60,state='saved')=>{
          await i18n.changeLanguage(language);document.documentElement.dir=language==='ar'?'rtl':'ltr';
          document.documentElement.lang=language;window.state=state;
          const entries=Array.from({length:count},(_,i)=>({userId:i+1,salary:'1234567.89',food:'2345.67',other:'345.12',
            calculationVersion:2,monthlySummary:{overtimeHours:10.25,absenceDays:1.5},days:[]}));
          window.saved={month:'2026-11',revision:state==='unsaved'?0:3,status:state==='approved'?'approved':'draft',
            canReopen:false,reviews:[],employees:entries.map(e=>({id:e.userId,nameAr:'موظف اصطناعي ذو اسم طويل لاختبار التفاف النص ووضوح رقم الموظف '+e.userId,
            nameEn:'Synthetic employee with a very long name to verify wrapping and employee identity '+e.userId,username:'synthetic'})),
            entries,totals:Object.fromEntries(entries.map(e=>[e.userId,{overtimeMinutes:615,deductionMinutes:720,
              overtime:'790.23',deduction:'61862.93',net:'1176185.98',pending:state==='pending'?2:0,ready:state!=='pending'}]))};
          root.render(<Payroll key={++key} canManage={true}/>);
        };
        window.fetch=async(url,options={})=>{
          const name=String(url);requests.push(name);
          if(name.endsWith('/preview')||name.endsWith('/import-preview'))return {ok:true,json:async()=>({
            id:'synthetic-preview',month:saved.month,revision:saved.revision,entries:saved.entries,
            totals:saved.totals,changes:[],expiresAt:'2099-01-01T00:00:00Z'})};
          if(name.endsWith('/commit'))return {ok:true,json:async()=>({...saved,revision:4})};
          if(name.includes('/payslips/')){exports.push(name);return {ok:false,status:403,json:async()=>({message:'Synthetic export stopped before document generation'})};}
          return {ok:true,json:async()=>structuredClone(saved)};
        };
        await window.load();window.ready=true;
      `, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      outfile: path.join(temp, "check.js"), logLevel: "silent",
    });
    server = http.createServer(async (req, res) => {
      const file = req.url === "/check.js" || req.url === "/check.css" ? temp + req.url : null;
      if (file) {
        res.setHeader("Content-Type", file.endsWith("css") ? "text/css" : "text/javascript");
        return res.end(await fs.readFile(file));
      }
      res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"><style>body{margin:0;padding:12px;font-family:Arial,sans-serif}#root{min-width:0}</style></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    chrome = spawn(execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let text = ""; const timer = setTimeout(() => reject(Error("Chrome startup timeout")), 20000);
      chrome.stderr.on("data", data => { text += data; const match = text.match(/DevTools listening on (ws:\/\/\S+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    ws = new WebSocket(address); await new Promise(resolve => ws.once("open", resolve));
    const send = (method, params = {}, target = session) => new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => { pending.delete(id); reject(Error(`Timeout ${method}`)); }, 15000);
      pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject });
      ws.send(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }));
    });
    ws.on("message", raw => {
      const message = JSON.parse(raw);
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.text);
      if (!message.id) return;
      const handler = pending.get(message.id); if (!handler) return; pending.delete(message.id);
      message.error ? handler.reject(Error(message.error.message)) : handler.resolve(message.result);
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, null);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 150; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 40)); }
      throw Error(`Timeout ${expression}`);
    };
    const key = async key => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key });
    };
    const click = async (selector, index = 0) => {
      const point = await evaluate(`(()=>{const e=document.querySelectorAll(${JSON.stringify(selector)})[${index}];e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
    };
    const button = async text => evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
    const screenshot = async name => {
      const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      await fs.writeFile(path.join(output, `${name}.jpg`), Buffer.from(shot.data, "base64"));
    };
    await send("Page.enable"); await send("Runtime.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}` });
    await wait("window.ready&&!document.querySelector('.mp-skeleton')");
    const measurements = [];
    for (const language of ["ar", "en"]) {
      await evaluate(`window.load('${language}')`); await wait("document.querySelectorAll('.mp-table tbody tr').length===60");
      for (const width of [375, 390, 430, 768, 1440]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
        await evaluate("document.querySelector('.mp-table-scroll').scrollIntoView({block:'start'});document.querySelector('.mp-table-scroll').scrollLeft=0;document.querySelector('.mp-table-scroll').scrollTop=0");
        const metrics = await evaluate(`(()=>{
          const t=document.querySelector('.mp-table'),s=t.parentElement,r=t.tBodies[0].rows[0];
          return {width,table:t.getBoundingClientRect().width,viewport:document.documentElement.clientWidth,
            page:document.documentElement.scrollWidth,columns:[...r.cells].map(c=>({width:c.getBoundingClientRect().width,display:getComputedStyle(c).display})),
            scroll:s.scrollWidth>s.clientWidth,vertical:s.scrollHeight>s.clientHeight};
        })()`.replace("return {width,", `return {width:${width},`));
        measurements.push({ language, ...metrics });
        if (!baseline) {
          check(`${language}/${width} contains page overflow`, metrics.page <= metrics.viewport + 1 && metrics.viewport <= width && metrics.viewport >= width - 20);
          check(`${language}/${width} has 11 actual table cells`, metrics.columns.length === 11 && metrics.columns.every(c => c.display === "table-cell"));
          check(`${language}/${width} bounded vertical scrolling`, metrics.vertical);
          const alignment = await evaluate(`(()=>{
            const t=document.querySelector('.mp-table'),r=t.tBodies[0].rows[0];
            return [...r.cells].every(c=>c.hasAttribute('headers')&&c.getAttribute('headers').split(' ').every(id=>document.getElementById(id))) &&
              [...r.cells].every(c=>{const ids=c.getAttribute('headers').split(' ');const h=document.getElementById(ids[ids.length-1]);return Math.abs(h.getBoundingClientRect().width-c.getBoundingClientRect().width)<1});
          })()`);
          check(`${language}/${width} cells align with their associated headers`, alignment);
          await evaluate(`(()=>{const s=document.querySelector('.mp-table-scroll');s.scrollTop=250;s.scrollLeft=${language === "ar" ? "-" : ""}450})()`);
          await new Promise(resolve => setTimeout(resolve, 50));
          check(`${language}/${width} employee and both headers remain sticky`, await evaluate(`(()=>{
            const s=document.querySelector('.mp-table-scroll'),t=s.querySelector('table'),a=t.tBodies[0].rows[5].cells[0].getBoundingClientRect(),r=s.getBoundingClientRect();
            const rows=[...t.tHead.rows],h=rows[0].cells[0].getBoundingClientRect(),sub=rows[1].cells[0].getBoundingClientRect();
            return Math.abs(a.${language === "ar" ? "right" : "left"}-r.${language === "ar" ? "right" : "left"})<3&&Math.abs(h.top-r.top)<3&&sub.top>=r.top+25&&sub.top<r.top+65;
          })()`));
          await evaluate("document.querySelector('.mp-table-scroll').focus()");
          await key("ArrowDown");
          check(`${language}/${width} scroll region is keyboard reachable`, await evaluate("document.activeElement.classList.contains('mp-table-scroll')"));
        }
        await screenshot(`${baseline ? "before" : "after"}-${language}-${width}`);
      }
    }
    await fs.writeFile(path.join(output, baseline ? "before.json" : "after.json"), JSON.stringify(measurements, null, 2));
    if (baseline) return;
    for (const language of ["ar", "en"]) {
      await evaluate(`window.load('${language}',60)`); await wait("document.querySelectorAll('.mp-table tbody tr').length===60");
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
      const trigger = ".mp-table tbody tr button[aria-haspopup='menu']";
      await evaluate(`(()=>{
        const input=document.querySelector('input[type=file]');
        const transfer=new DataTransfer();transfer.items.add(new File(['synthetic fixture only'],'synthetic.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await button(language === "ar" ? "معاينة الاستيراد" : "Preview import");
      await wait("!!document.querySelector('.mp-preview')");
      check(`${language} import preview retains all rows and calculated columns`, await evaluate("document.querySelectorAll('.mp-table tbody tr').length===60&&document.querySelector('.mp-table tbody tr').cells[8].textContent.includes('1,176,185.98')"));
      await evaluate("document.querySelector('.mp-preview .mp-btn.primary').click()");
      await wait("!document.querySelector('.mp-preview')&&!!document.querySelector('.mp-alert.success')");
      await evaluate(`document.querySelector(${JSON.stringify(trigger)}).focus()`);
      await key("ArrowDown"); await wait("!!document.querySelector('[role=menu]')");
      check(`${language} keyboard opens a portaled employee menu`, await evaluate("!!document.querySelector('[role=menu]')&&!document.querySelector('.mp-table-scroll [role=menu]')&&document.activeElement.getAttribute('role')==='menuitem'"));
      check(`${language} menu fits phone viewport`, await evaluate("(()=>{const r=document.querySelector('[role=menu]').getBoundingClientRect();return r.left>=0&&r.right<=390&&r.top>=0&&r.bottom<=900})()"));
      await screenshot(`menu-${language}`);
      await key("Escape"); await wait("!document.querySelector('[role=menu]')");
      check(`${language} Escape restores trigger focus`, await evaluate("document.activeElement.getAttribute('aria-haspopup')==='menu'"));
      const touchPoint = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(trigger)});e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...touchPoint, id: 1 }] });
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait("!!document.querySelector('[role=menu]')");
      check(`${language} touch opens all three actions`, await evaluate("document.querySelectorAll('[role=menuitem]').length===3"));
      await key("Escape"); await wait("!document.querySelector('[role=menu]')");
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      await click("[role=menuitem]");
      await wait("!!document.querySelector('.mp-detail input')");
      check(`${language} review retains the selected employee`, await evaluate("document.querySelector('.mp-detail').textContent.includes('1')"));
      await evaluate(`(()=>{const e=document.querySelector('.mp-detail input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'123');e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
      await wait("document.querySelector('.mp-table tbody tr').textContent.includes('—')");
      check(`${language} draft hides stale calculated values`, await evaluate("[...document.querySelector('.mp-table tbody tr').cells].slice(4,9).every(c=>c.textContent.trim()==='—')"));
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      check(`${language} draft disables both exports with a visible reason`, await evaluate("(()=>{const m=document.querySelector('[role=menu]');return m.querySelectorAll('[role=menuitem][data-disabled]').length===2&&m.textContent.length>80})()"));
      await key("Escape");
      await button(language === "ar" ? "معاينة الإدخال اليدوي" : "Preview manual draft");
      await wait("!!document.querySelector('.mp-preview')");
      check(`${language} preview restores calculated values`, await evaluate("document.querySelector('.mp-table tbody tr').cells[8].textContent.includes('1,176,185.98')"));
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      check(`${language} preview keeps exports disabled`, await evaluate("document.querySelectorAll('[role=menuitem][data-disabled]').length===2"));
      await key("Escape");
      await evaluate("document.querySelector('.mp-preview .mp-btn.primary').click()");
      await wait("!document.querySelector('.mp-preview')&&!!document.querySelector('.mp-alert.success')");
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      check(`${language} saved payroll enables both exports`, await evaluate("document.querySelectorAll('[role=menuitem][data-disabled]').length===0"));
      const exportsBefore = await evaluate("window.exports.length");
      await click("[role=menuitem]", 1);
      await wait(`window.exports.length>${exportsBefore}`);
      check(`${language} print invokes the unchanged individual endpoint`, await evaluate("window.exports.at(-1).endsWith('/payslips/1')"));
      await wait("!document.querySelector('.mp-table tbody tr button').disabled");
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      await click("[role=menuitem]", 2);
      await wait(`window.exports.length>${exportsBefore + 1}`);
      check(`${language} PDF invokes the unchanged individual endpoint`, await evaluate("window.exports.at(-1).endsWith('/payslips/1')"));
      await evaluate(`window.load('${language}',1,'pending')`); await wait("document.querySelectorAll('.mp-table tbody tr').length===1");
      check(`${language} pending state is explicit`, await evaluate("document.querySelector('.mp-table .mp-ready.no').textContent.includes('2')"));
      await evaluate(`window.load('${language}',1,'unsaved')`); await wait("document.querySelectorAll('.mp-table tbody tr').length===1");
      await click(trigger); await wait("!!document.querySelector('[role=menu]')");
      check(`${language} never-saved payroll disables exports`, await evaluate("document.querySelectorAll('[role=menuitem][data-disabled]').length===2"));
      await key("Escape");
      await evaluate(`window.load('${language}',0)`); await wait("!!document.querySelector('.mp-table-scroll .mp-empty')");
      check(`${language} empty state retains grouped headers`, await evaluate("document.querySelectorAll('.mp-table thead tr').length===2"));
    }
    check("no browser runtime errors", errors.length === 0);
    console.log(`PASS ${checks} isolated payroll-table checks`);
  } finally {
    ws?.close(); chrome?.kill("SIGKILL"); server?.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
