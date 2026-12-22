// Real component with isolated API fixtures; never uses or writes the application DB.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { build } = require("esbuild");
const WebSocket = require("ws");

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "transfer-catalogue-"));
  let chrome, server, ws, session, chooser = null, assertions = 0, failExport = false, uncertain = false, commits = 0, previewCase = "new", confirmAccept=true, richUpload=false;
  const requests = [], exceptions = [];
  const id = "00000000-0000-4000-8000-000000000001";
  const check = (name, value) => { assert.ok(value, name); assertions++; console.log(`PASS ${name}`); };
  const column = (name) => ({name,labelAr:name,labelEn:name,type:"character varying",nullable:name!=="id",
    default:null,generated:false,writable:true,maxLength:200,precision:null,scale:null});
  const richHeaders=["id","name","universal_thickness","front_print_colors","back_print_colors","cliche_front_design","cliche_back_design",...Array.from({length:23},(_,i)=>`field_${i+1}`)];
  const tables = ["customers","customer_products","users","readonly_table","categories","items","machines","orders","suppliers"].map(name=>({
    name,labelAr:name,labelEn:name,group:name==="customers"?"discovered":"catalogue",approved:true,exportable:true,importable:name!=="readonly_table",
    reasonAr:"إضافة ومعاينة وتحديث بموافقة؛ لا حذف. الحقول المحسوبة والأسرار محمية.",reasonEn:"",keys:[["id"]],relations:[],columns:[column("id"),column("name"),column("unmapped"),{...column("universal_thickness"),writable:false},...(name==="customers"?[column("sales_rep_id")]:[]),...(name==="customer_products"?richHeaders.slice(3).map(key=>column(key)):[])],
  }));
  try {
    await build({stdin:{contents:`import React from "react";import{createRoot}from"react-dom/client";import i18n from "i18next";import{initReactI18next}from"react-i18next";import Panel from "./client/src/pages/admin/DataTransferAdmin";import "./client/src/index.css";window.analytics=[];window.umami={track:(name,data)=>window.analytics.push({name,data})};const lang=new URL(location.href).searchParams.get("lang")||"ar";i18n.use(initReactI18next).init({lng:lang,resources:{ar:{translation:{}},en:{translation:{}}},initImmediate:false});document.documentElement.dir=lang==="ar"?"rtl":"ltr";createRoot(document.getElementById("root")).render(<main style={{padding:16,maxWidth:1200,margin:"auto"}}><Panel/></main>);`,resolveDir:process.cwd(),loader:"tsx"},
      bundle:true,jsx:"automatic",external:["/fonts/*"],outfile:path.join(temp,"entry.js"),logLevel:"silent",define:{"process.env.NODE_ENV":'"development"'}});
    // Match Vite's theme-token injection; esbuild alone does not run PostCSS.
    const cssPath=path.join(temp,"entry.css");
    await fs.writeFile(cssPath,(await fs.readFile("client/src/styles/theme-tokens.css","utf8"))+"\n"+
      (await fs.readFile("client/src/styles/accessibility.css","utf8"))+"\n"+(await fs.readFile(cssPath,"utf8")));
    await fs.writeFile(path.join(temp,"selected.csv"),"id,name\n100,Fixture\n");
    await fs.writeFile(path.join(temp,"synthetic.mpbfbak"),"Not a real backup; state-retention test only");
    server=http.createServer(async(req,res)=>{
      const url=new URL(req.url,"http://fixture");
      if(url.pathname.startsWith("/api/")){
        const parts=[];for await(const part of req)parts.push(part);
        const raw=Buffer.concat(parts).toString();
        const body=req.headers["content-type"]?.includes("application/json")?JSON.parse(raw||"{}"):null;
        requests.push({path:url.pathname,body});
        res.setHeader("Content-Type","application/json");
        if(url.pathname.endsWith("/schema"))return res.end(JSON.stringify({ready:true,version:"fixture",environment:"development",limits:{bytes:5242880,rows:2000,retentionDays:30},tables}));
        if(url.pathname.endsWith("/export")){
          if(failExport){res.writeHead(503);return res.end('{"message":"HTTP_503"}');}
          res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
          res.setHeader("Content-Disposition",'attachment; filename="fixture.xlsx"');return res.end(Buffer.from("isolated-download-fixture"));
        }
        if(url.pathname.endsWith("/read-file"))return res.end(JSON.stringify({receipt:id,source:"external",tables:[{name:"customers",headers:richUpload?richHeaders:["id","name","universal_thickness"],rows:richUpload?[Object.fromEntries(richHeaders.map(key=>[key,key==="id"?"100":key.includes("colors")?'["أحمر",null]':"Fixture"]))]:[{id:"100",name:"Fixture",universal_thickness:"50"}]}]}));
        if(url.pathname.endsWith("/sales-representatives"))return res.end(JSON.stringify([{id:90,display_name:"Fixture representative",display_name_ar:"مندوب تجريبي"}]));
        if(url.pathname.endsWith("/rejected")){res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");return res.end(Buffer.from("isolated-rejection-report-fixture"));}
        if(url.pathname.endsWith("/correct")){
          previewCase="corrected";
          return res.end(JSON.stringify({id,version:"fixture",expiresAt:"2099-01-01T00:00:00Z",kind:"import",importMode:"new-only",rows:[
            {index:0,table:"customers",status:"new",values:{id:"100",name:"Fixture"},old:null,changes:[],errors:[]},
            {index:2,table:"customers",status:"new",values:{id:"102",...body.values},old:null,changes:[],errors:[]},
          ]}));
        }
        if(url.pathname.endsWith("/operations"))return res.end(JSON.stringify([{id,kind:"import",status:"completed",counts:{inserted:1},createdAt:"2026-12-01T00:00:00Z",backup:true}]));
        if(url.pathname.endsWith("/restore-preview"))return res.end(JSON.stringify({id,version:"fixture",expiresAt:"2099-01-01T00:00:00Z",kind:"restore",rows:[]}));
        if(url.pathname.endsWith("/preview")){
          const row={index:0,table:body.mappings[0].table,status:"new",values:{id:"100",name:"Fixture"},old:null,changes:[],errors:[]};
          const invalid={...row,index:2,status:"invalid",values:{id:"102"},sourceValues:{id:"102",name:"",...(row.table==="customers"?{sales_rep_id:"999"}:{})},errors:[{column:"name",message:"Required field missing for new row"}]};
          const rows=previewCase==="existing"?[]:previewCase==="invalid"?[row,invalid]:previewCase==="zero-valid"?[invalid]:[row];
          return res.end(JSON.stringify({id,version:"fixture",expiresAt:"2099-01-01T00:00:00Z",kind:"import",importMode:"new-only",rows}));
        }
        if(url.pathname.endsWith("/apply")){
          if(!commits)commits++;
          if(uncertain){uncertain=false;res.writeHead(503);return res.end('{"message":"HTTP_503"}');}
          return res.end(JSON.stringify({id,status:previewCase==="all-rejected"?"rejected":"completed",counts:{inserted:previewCase==="all-rejected"?0:1,updated:0,...(["invalid","all-rejected"].includes(previewCase)?{rejected:1}:{})}}));
        }
        return res.end("[]");
      }
      if(url.pathname.startsWith("/fonts/")){try{res.setHeader("Content-Type","font/woff2");return res.end(await fs.readFile(path.join("public/fonts",path.basename(url.pathname))));}catch{res.writeHead(404);return res.end();}}
      if(["/entry.js","/entry.css"].includes(url.pathname)){res.setHeader("Content-Type",url.pathname.endsWith(".js")?"text/javascript":"text/css");return res.end(await fs.readFile(path.join(temp,url.pathname.slice(1))));}
      res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/entry.css"></head><body><div id="root"></div><script src="/entry.js"></script></body></html>');
    });
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    chrome=spawn("chromium",["--headless=new","--no-sandbox","--disable-gpu","--remote-debugging-port=0",`--user-data-dir=${path.join(temp,"chrome")}`],{stdio:["ignore","ignore","pipe"]});
    const debug=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("Chrome startup timeout")),12000);chrome.stderr.on("data",data=>{const match=data.toString().match(/DevTools listening on (ws:\/\/\S+)/);if(match){clearTimeout(timer);resolve(match[1]);}});});
    ws=new WebSocket(debug);await once(ws,"open");
    let counter=0;const pending=new Map();
    ws.on("message",raw=>{const msg=JSON.parse(raw.toString());if(msg.id&&pending.has(msg.id)){const p=pending.get(msg.id);pending.delete(msg.id);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result);}if(msg.method==="Page.fileChooserOpened")chooser=msg.params;if(msg.method==="Page.javascriptDialogOpening")void send("Page.handleJavaScriptDialog",{accept:confirmAccept});if(msg.method==="Runtime.exceptionThrown")exceptions.push(msg.params.exceptionDetails.text);});
    const send=(method,params={},attached=true)=>new Promise((resolve,reject)=>{const cid=++counter;pending.set(cid,{resolve,reject});ws.send(JSON.stringify({id:cid,method,params,...(attached&&session?{sessionId:session}:{})}));});
    const target=await send("Target.createTarget",{url:"about:blank"},false);
    session=(await send("Target.attachToTarget",{targetId:target.targetId,flatten:true},false)).sessionId;
    await send("Page.bringToFront");
    await send("Runtime.enable");await send("Page.enable");await send("Page.setInterceptFileChooserDialog",{enabled:true});
    await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:temp},false);
    const evaluate=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
    const wait=async expression=>{const until=Date.now()+8000;while(Date.now()<until){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,30));}throw Error(`Timeout: ${expression}`);};
    const click=async selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    for(const lang of ["ar","en"]){
      requests.length=0;commits=0;
      await send("Page.navigate",{url:`http://127.0.0.1:${server.address().port}/?lang=${lang}`});
      await wait("document.querySelectorAll('[data-transfer-export]').length===9");
      await wait("!document.querySelector('[data-transfer-export=customers]').disabled");
      await evaluate("history.pushState(null,'',location.href+'&history=fixture')");
      check(`${lang} navigation fixture creates a same-document history entry`,await evaluate("location.search.includes('history=fixture')"));
      check(`${lang} catalogue groups start collapsed`,await evaluate("[...document.querySelectorAll('details.transfer-group')].every(group=>!group.open)"));
      await evaluate("document.querySelectorAll('.transfer-group summary').forEach(summary=>summary.click())");
      check(`${lang} obsolete update-policy copy removed`,await evaluate("!document.body.textContent.includes('إضافة ومعاينة وتحديث بموافقة؛ لا حذف. الحقول المحسوبة والأسرار محمية.')"));
      check(`${lang} other data tables group is last`,await evaluate("document.querySelector('.transfer-group:last-child [data-transfer-export=customers]')!==null"));
      check(`${lang} tables and backups are separate lazy-mounted panels`,await evaluate("!document.querySelector('#transfer-panel-tables').hidden&&document.querySelector('#transfer-panel-backups').hidden&&!document.querySelector('.db-backups-panel')"));
      await evaluate("document.querySelector('#transfer-tab-tables').focus()");
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
      check(`${lang} backup tab is keyboard reachable with visible focus`,await evaluate("document.activeElement.id==='transfer-tab-backups'&&getComputedStyle(document.activeElement).outlineStyle!=='none'"));
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r",unmodifiedText:"\r"});
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
      await wait("document.querySelector('#transfer-tab-backups').getAttribute('aria-selected')==='true'");
      check(`${lang} keyboard tab activation updates its associated panel`,await evaluate("!document.querySelector('#transfer-panel-backups').hidden&&document.querySelector('#transfer-panel-tables').hidden"));
      await click("#transfer-tab-tables");
      check(`${lang} table history has no backup or restore controls`,await evaluate("!document.querySelector('#transfer-panel-tables [data-transfer-backup-operation]')"));
      check(`${lang} controlled transfer section removed`,await evaluate("!document.body.textContent.includes('نقل مضبوط')&&!document.body.textContent.includes('CONTROLLED TRANSFER')"));
      check(`${lang} import capability stays enforced`,await evaluate("document.querySelector('[data-transfer-import=readonly_table]').disabled"));
      await click('[data-transfer-export="users"]');
      await wait("!document.querySelector('[data-transfer-export=users]').disabled");
      const exported=requests.find(r=>r.path.endsWith("/export"));
      check(`${lang} direct export sends only clicked table and XLSX`,exported?.body?.tables?.join()==="users"&&exported.body.format==="xlsx");
      check(`${lang} export never invokes an import`,!requests.some(r=>/read-file|preview|apply/.test(r.path)));
      failExport=true;await click('[data-transfer-export="customers"]');await wait("!!document.querySelector('[role=alert]')");
      check(`${lang} failed export shown explicitly`,await evaluate("!!document.querySelector('[role=alert]')"));failExport=false;
      chooser=null;await click('[data-transfer-import="customer_products"]');
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      check(`${lang} import opens native file picker`,!!chooser);
      check(`${lang} file picker alone never imports`,!requests.some(r=>/read-file|preview|apply/.test(r.path)));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[path.join(temp,"selected.csv")]});
      await wait("!!document.querySelector('.transfer-import-workflow')");
      check(`${lang} clicked target wins over file table name`,await evaluate("document.querySelector('.transfer-import-workflow .panel-head code').textContent==='customer_products'"));
      check(`${lang} file selection cannot apply without preview`,!requests.some(r=>r.path.endsWith("/apply")));
      check(`${lang} mapping table starts collapsed without losing automatic bindings`,await evaluate("document.querySelector('[data-transfer-mapping-toggle]').getAttribute('aria-expanded')==='false'&&document.querySelector('#transfer-mapping-editor').hidden&&document.querySelector('[data-transfer-mapping-select=name]').value==='name'"));
      await click("[data-transfer-mapping-toggle]");
      check(`${lang} advanced settings start collapsed while preview stays reachable`,await evaluate("!document.querySelector('.transfer-advanced').open&&document.querySelector('.transfer-import-workflow button.btn-primary').getBoundingClientRect().height>0"));
      await click(".transfer-advanced summary");
      await wait("document.querySelectorAll('.transfer-null-option').length===1");
      check(`${lang} clearing offers only the mapped nullable name, not unmapped or required columns`,await evaluate("document.querySelector('.transfer-null-option code').textContent==='name'"));
      await click(".transfer-null-option input");
      const setNameMapping=async value=>evaluate(`(()=>{const select=document.querySelector('[data-transfer-mapping-select=name]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(value)});select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await setNameMapping("");
      await wait("document.querySelectorAll('.transfer-null-option').length===0");
      check(`${lang} unmapping removes the stale clearing choice`,await evaluate("document.querySelectorAll('.transfer-null-option').length===0"));
      await setNameMapping("name");
      await wait("document.querySelectorAll('.transfer-null-option').length===1");
      check(`${lang} remapping does not silently restore consent to clear`,await evaluate("!document.querySelector('.transfer-null-option input').checked"));
      confirmAccept=false;await click("#transfer-tab-backups");
      check(`${lang} declining section warning retains the import`,await evaluate("!document.querySelector('#transfer-panel-tables').hidden&&!!document.querySelector('.transfer-import-workflow')"));
      if(await evaluate("Boolean(window.navigation)")){
        await evaluate("window.guardURL=location.href;try{history.pushState(null,'',location.href+'&leave=attempt')}catch{}");
        check(`${lang} SPA navigation cannot discard work after cancellation`,await evaluate("location.href===window.guardURL&&!!document.querySelector('.transfer-import-workflow')"));
        await evaluate("window.guardBackSeen=false;navigation.addEventListener('navigate',()=>{window.guardBackSeen=true},{once:true});history.back()");
        await wait("window.guardBackSeen");
        check(`${lang} browser back cancellation retains file and route`,await evaluate("location.href===window.guardURL&&!!document.querySelector('.transfer-import-workflow')"));
      }
      confirmAccept=true;await click("#transfer-tab-backups");
      await wait("!!document.querySelector('.db-backups-panel')");
      check(`${lang} backups open separately and cannot restore over unfinished import`,await evaluate("document.querySelector('#transfer-panel-tables').hidden&&!document.querySelector('#transfer-panel-backups').hidden&&document.querySelector('.db-backup-upload input').disabled&&!!document.querySelector('[data-transfer-backup-operation]')"));
      for(const width of [390,768,1280]){await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<481});check(`${lang} backups ${width}px layout fits device`,await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));}
      await click("#transfer-tab-tables");
      check(`${lang} switching back preserves uploaded file and mapping`,await evaluate("document.querySelector('.transfer-import-file').textContent.includes('selected.csv')&&document.querySelector('[data-transfer-mapping-select=name]').value==='name'"));
      for(const width of [390,768,1280]){await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<481});check(`${lang} ${width}px page has no horizontal overflow`,await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));if(width===1280)check(`${lang} desktop fits five table cards per row`,await evaluate("getComputedStyle(document.querySelector('.transfer-table-grid')).gridTemplateColumns.split(' ').length===5"));const shot=await send("Page.captureScreenshot",{format:"jpeg",quality:65});await fs.writeFile(path.join(temp,`${lang}-${width}.jpg`),Buffer.from(shot.data,"base64"));}
      await click(".transfer-import-workflow .transfer-safety-check input");
      await click(".transfer-import-workflow button.btn-primary");
      await wait("document.body.textContent.includes(" + JSON.stringify(lang==="ar"?"مراجعة الصفوف والتغييرات":"Review rows and changes") + ")");
      const preview=requests.find(r=>r.path.endsWith("/preview"));
      check(`${lang} preview maps file to clicked table`,preview?.body?.mappings?.[0]?.table==="customer_products");
      check(`${lang} derived columns are not bound or sent as writable destinations`,!Object.values(preview?.body?.mappings?.[0]?.columns||{}).includes("universal_thickness")&&await evaluate("document.querySelector('select[aria-label$=\"universal_thickness\"]').value===''"));
      check(`${lang} preview sends only the upload receipt, never cell contents`,preview?.body?.file?.receipt===id&&Object.keys(preview.body.file).length===1);
      check(`${lang} preview excludes stale empty-value choices`,preview?.body?.mappings?.[0]?.nullColumns?.length===0);
      const applySelector="document.querySelector('[data-transfer-apply]')";
      check(`${lang} valid records show only a count, not individual cards`,await evaluate("document.querySelectorAll('.transfer-preview-row').length===0&&document.querySelector('[data-transfer-valid-count]').textContent.includes('1')"));
      check(`${lang} import does not offer existing-row status or update approvals`,await evaluate("!document.querySelector('.transfer-status--existing')&&!document.querySelector('.transfer-row-approval')"));
      previewCase="invalid";
      await click(".transfer-import-workflow button.btn-primary");
      await wait("document.querySelectorAll('.transfer-preview-row').length===1");
      check(`${lang} mixed preview shows only the record needing repair`,await evaluate("document.querySelectorAll('.transfer-preview-row').length===1&&!!document.querySelector('[data-transfer-repair=\"2\"]')&&document.querySelector('[data-transfer-valid-count]').textContent.includes('1')"));
      check(`${lang} exclusion action states exact expected and excluded counts`,await evaluate("document.querySelector('[data-transfer-expected-import]').textContent.includes('1')&&document.querySelector('[data-transfer-expected-excluded]').textContent.includes('1')&&document.querySelector('[data-transfer-apply]').textContent.includes("+JSON.stringify(lang==="ar"?"استثناء غير الصالح واستيراد الصالح":"Exclude invalid records and import valid records")+")"));
      await evaluate("document.querySelector('.transfer-preview-list').closest('section').querySelector('input[type=checkbox]').click()");
      check(`${lang} invalid records no longer block confirmed valid additions`,await evaluate(`!${applySelector}.disabled&&document.querySelector('.transfer-row-errors').textContent.includes('name')`));
      check(`${lang} invalid preview has never applied`,!requests.some(r=>r.path.endsWith("/apply")));
      await click("[data-transfer-repair='2']");
      await wait("!!document.querySelector('.transfer-repair-form')");
      await evaluate("(()=>{const input=document.querySelector('.transfer-repair-fields input[aria-label=name]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Corrected name');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await click("#transfer-tab-backups");await click("#transfer-tab-tables");
      check(`${lang} repair draft survives section navigation`,await evaluate("document.querySelector('.transfer-repair-fields input[aria-label=name]').value==='Corrected name'"));
      await click(".transfer-repair-form button[type=submit]");
      await wait("!document.querySelector('.transfer-repair-form')&&document.querySelectorAll('.transfer-status--invalid').length===1");
      check(`${lang} repaired record disappears and increases the valid count`,await evaluate("document.querySelectorAll('.transfer-preview-row').length===0&&document.querySelector('[data-transfer-valid-count]').textContent.includes('2')"));
      check(`${lang} name repair posts only explicit edits and revalidates`,requests.some(r=>r.path.endsWith("/correct")&&r.body.index===2&&r.body.values.name==="Corrected name"));
      check(`${lang} corrected rows require fresh import confirmation`,await evaluate(`${applySelector}.disabled`));
      previewCase="zero-valid";
      await click(".transfer-import-workflow button.btn-primary");
      await wait("document.querySelector('[data-transfer-valid-count]')?.textContent.includes('0')");
      check(`${lang} zero valid cannot apply and explains rejection`,await evaluate(`${applySelector}.disabled&&document.querySelector('[data-transfer-import-plan]').textContent.toLowerCase().includes(${JSON.stringify(lang==="ar"?"لا توجد سجلات صالحة":"no valid records")})`));
      previewCase="existing";
      await click(".transfer-import-workflow button.btn-primary");
      await wait("document.querySelector('.transfer-preview-list .transfer-empty')!==null");
      check(`${lang} all-existing import is empty and cannot apply`,await evaluate(`${applySelector}.disabled&&document.querySelectorAll('.transfer-preview-row').length===0&&document.body.textContent.includes(${JSON.stringify(lang==="ar"?"لا توجد سجلات جديدة للاستيراد":"No new records to import")})`));
      previewCase="invalid";
      await click(".transfer-import-workflow button.btn-primary");
      await wait("document.querySelectorAll('.transfer-preview-row').length===1");
      check(`${lang} new rows still require confirmation`,await evaluate(`${applySelector}.disabled===true`));
      await evaluate("document.querySelector('.transfer-preview-list').closest('section').querySelector('input[type=checkbox]').click()");
      uncertain=true;await evaluate(`${applySelector}.click()`);
      await wait("!!document.querySelector('[role=alert]')&&!"+applySelector+".disabled");
      check(`${lang} unresolved apply blocks catalogue target changes`,await evaluate("[...document.querySelectorAll('[data-transfer-import],[data-transfer-export]')].every(b=>b.disabled)"));
      await click("#transfer-tab-backups");
      check(`${lang} uncertain apply cannot switch into backup tools`,await evaluate("!document.querySelector('#transfer-panel-tables').hidden"));
      const first=requests.filter(r=>r.path.endsWith("/apply"))[0].body;
      check(`${lang} import submits no existing-row approvals`,first.approvals.length===0&&first.confirmNew===true);
      await evaluate(`${applySelector}.click()`);
      await wait("!document.querySelector('.transfer-import-workflow')&&!document.querySelector('[data-transfer-import=customers]').disabled");
      const applied=requests.filter(r=>r.path.endsWith("/apply"));
      check(`${lang} retry preserves identical frozen apply request`,applied.length===2&&JSON.stringify(first)===JSON.stringify(applied[1].body)&&commits===1);
      check(`${lang} partial import shows inserted and rejected result`,await evaluate("document.querySelector('.transfer-import-result').textContent.includes('1')&&!!document.querySelector('.transfer-import-result button')"));
      await click(".transfer-import-result button");
      await wait("!document.querySelector('.transfer-import-result button').disabled");
      check(`${lang} completed rejection report is downloadable`,requests.some(r=>r.path.endsWith(`/operations/${id}/rejected`)));
      check(`${lang} completed workflow releases catalogue`,await evaluate("!document.querySelector('[data-transfer-import=customers]').disabled"));
      previewCase="all-rejected";chooser=null;await click('[data-transfer-import="customers"]');
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[path.join(temp,"selected.csv")]});
      await wait("!!document.querySelector('.transfer-import-workflow')");
      await click(".transfer-import-workflow .transfer-safety-check input");
      await click(".transfer-import-workflow button.btn-primary");
      await wait("!!document.querySelector('[data-transfer-apply]')");
      await evaluate("document.querySelector('.transfer-preview-list').closest('section').querySelector('input[type=checkbox]').click()");
      await evaluate(`${applySelector}.click()`);
      await wait("!document.querySelector('.transfer-import-workflow')");
      check(`${lang} all rejected save never announces success`,await evaluate("document.querySelector('.transfer-import-result').textContent.includes('0')&&!document.querySelector('.transfer-page>.success')&&!!document.querySelector('.transfer-result-note--rejected')"));
      await click("#transfer-tab-backups");chooser=null;await click(".db-backup-upload input");
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[path.join(temp,"synthetic.mpbfbak")]});
      await wait("document.querySelector('.db-backup-upload').textContent.includes('synthetic.mpbfbak')");
      await click("#transfer-tab-tables");await click("#transfer-tab-backups");
      check(`${lang} backup file survives tab navigation without uploading`,await evaluate("document.querySelector('.db-backup-upload').textContent.includes('synthetic.mpbfbak')")&&!requests.some(r=>r.path==="/api/database-backups/preview"));
      await click(".db-backup-text-button");await wait("!document.querySelector('.db-backup-text-button')");
      await click("[data-transfer-backup-operation] .btn-danger");
      await wait("!!document.querySelector('#transfer-panel-backups [data-transfer-apply]')");
      check(`${lang} transfer restore review stays exclusively in backups`,await evaluate("!document.querySelector('#transfer-panel-tables [data-transfer-apply]')&&!!document.querySelector('#transfer-panel-backups [data-transfer-apply]')"));
      await evaluate("document.querySelector('#transfer-panel-backups [data-transfer-apply]').closest('section').querySelector('.panel-head button').click()");
      await click("#transfer-tab-tables");
      previewCase="invalid";
      chooser=null;await click('[data-transfer-import="customers"]');
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[]});
      check(`${lang} cancelled picker cannot reuse previous file`,await evaluate("!document.querySelector('.transfer-import-workflow')"));
      chooser=null;await click('[data-transfer-import="customers"]');
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[path.join(temp,"selected.csv")]});
      await wait("!!document.querySelector('.transfer-import-workflow')");
      await click(".transfer-import-workflow .transfer-safety-check input");
      await click(".transfer-import-workflow button.btn-primary");
      await wait("!!document.querySelector('[data-transfer-repair]')");
      await click("[data-transfer-repair='2']");
      await wait("document.querySelector('.transfer-repair-fields select')?.options.length===3");
      await evaluate("(()=>{const select=document.querySelector('.transfer-repair-fields select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'90');select.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await click(".transfer-repair-form button[type=submit]");
      await wait("!document.querySelector('.transfer-repair-form')");
      check(`${lang} representative can be selected from local options and revalidated`,requests.some(r=>r.path.endsWith("/correct")&&r.body.values.sales_rep_id==="90"));
      const analytics=await evaluate("window.analytics.filter(e=>e.name==='data_import')");
      check(`${lang} preview and repair analytics contain aggregate counts only`,analytics.some(e=>e.data.stage==="preview"&&e.data.outcome==="ready")&&analytics.some(e=>e.data.stage==="repair"&&e.data.outcome==="ready")&&!JSON.stringify(analytics).includes("sales_rep_id"));
      await click(".transfer-import-workflow .panel-head button");
      richUpload=true;chooser=null;await click('[data-transfer-import="customer_products"]');
      for(let i=0;i<80&&!chooser;i++)await new Promise(r=>setTimeout(r,30));
      await send("DOM.setFileInputFiles",{backendNodeId:chooser.backendNodeId,files:[path.join(temp,"selected.csv")]});
      await wait("document.querySelectorAll('[data-transfer-mapping-select]').length===30");
      if(await evaluate("document.querySelector('[data-transfer-mapping-toggle]').getAttribute('aria-expanded')!=='true'"))await click("[data-transfer-mapping-toggle]");
      check(`${lang} fresh same-name upload automatically maps all eligible fields`,await evaluate("document.querySelector('[data-transfer-mapping-select=front_print_colors]').value==='front_print_colors'&&document.querySelector('[data-transfer-mapping-select=field_23]').value==='field_23'"));
      check(`${lang} product images and derived fields stay visibly skipped`,await evaluate("document.querySelector('[data-transfer-mapping-select=cliche_front_design]').value===''&&document.querySelector('[data-transfer-mapping-select=cliche_back_design]').value===''&&document.querySelector('[data-transfer-mapping-select=universal_thickness]').value===''&&document.querySelector('[data-transfer-mapping-row=universal_thickness] small').textContent.length>0"));
      for(const width of [390,768,1280]){
        await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<481});
        await evaluate("document.querySelector('[data-transfer-mapping-summary]').scrollIntoView({block:'start'})");
        const metrics=await evaluate("({page:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth,height:document.querySelector('.transfer-mapping-table-wrap').getBoundingClientRect().height,content:document.querySelector('.transfer-mapping-table-wrap').scrollHeight})");
        if(!(metrics.page<=metrics.viewport+1&&metrics.height<=352&&metrics.content>350))console.log("Mapping dimensions",metrics,await evaluate("[...document.querySelectorAll('#transfer-panel-tables *')].filter(e=>e.getBoundingClientRect().width>390).slice(-12).map(e=>({tag:e.tagName,cls:e.className,width:e.getBoundingClientRect().width}))"));
        check(`${lang} 30-column mapping ${width}px is bounded without page overflow`,metrics.page<=metrics.viewport+1&&metrics.height<=352&&metrics.content>350);
        const shot=await send("Page.captureScreenshot",{format:"jpeg",quality:65});await fs.writeFile(path.join(temp,`${lang}-mapping-${width}.jpg`),Buffer.from(shot.data,"base64"));
      }
      await evaluate("(()=>{const input=document.querySelector('[data-transfer-mapping-search]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'front_print');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await wait("document.querySelectorAll('[data-transfer-mapping-row]').length===1");
      check(`${lang} mapping search narrows rows without clearing other bindings`,await evaluate("document.querySelector('[data-transfer-mapping-select=front_print_colors]').value==='front_print_colors'"));
      await click("#transfer-tab-backups");await click("#transfer-tab-tables");
      check(`${lang} mapping search survives section navigation`,await evaluate("document.querySelector('[data-transfer-mapping-search]').value==='front_print'"));
      await evaluate("(()=>{const input=document.querySelector('[data-transfer-mapping-search]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await wait("document.querySelectorAll('[data-transfer-mapping-row]').length===30");
      await click(".transfer-import-workflow .transfer-safety-check input");
      await setNameMapping("id");
      check(`${lang} duplicate destination is explained and blocks preview`,await evaluate("!!document.querySelector('.transfer-map-duplicate')&&document.querySelector('.transfer-import-workflow button.btn-primary').disabled"));
      await setNameMapping("name");
      check(`${lang} mapping changes require renewed local-ID confirmation`,await evaluate("!document.querySelector('.transfer-import-workflow .transfer-safety-check input').checked"));
      await click(".transfer-import-workflow .transfer-safety-check input");
      check(`${lang} correcting duplicate restores preview without resetting other mappings`,await evaluate("!document.querySelector('.transfer-import-workflow button.btn-primary').disabled&&document.querySelector('[data-transfer-mapping-select=field_23]').value==='field_23'"));
      await evaluate("(()=>{const select=document.querySelector('[data-transfer-mapping-select=id]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'');select.dispatchEvent(new Event('change',{bubbles:true}));})()");
      check(`${lang} missing required source field is named explicitly`,await evaluate("document.querySelector('[data-transfer-missing-fields]')?.textContent.includes('id')"));
      await click(".transfer-import-workflow .panel-head button");
      richUpload=false;
      previewCase="new";
    }
    check("no uncaught browser exceptions",exceptions.length===0);
    console.log(`Verified ${assertions} direct catalogue browser assertions; screenshots at ${temp}`);
  }finally{ws?.close();if(chrome){chrome.kill("SIGTERM");await once(chrome,"exit").catch(()=>{});}if(server)await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
