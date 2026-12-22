// Actual HR audit component with synthetic attendance only; never uses live sessions.
const {build}=require("esbuild");
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const {spawn,execFileSync}=require("node:child_process");
const WebSocket=require("ws");
(async()=>{
  const temp=await fs.mkdtemp(join(tmpdir(),"hr-hours-"));let server,chrome,ws;
  try{
    await build({stdin:{contents:`
      import React from 'react';import{createRoot}from'react-dom/client';
      import Page from './client/src/pages/HumanResourcesOperations';
      import i18n from './client/src/i18n';import './client/src/pages/human-resources.css';
      import './client/src/styles/theme-tokens.css';
      const en=new URLSearchParams(location.search).has('en');await i18n.changeLanguage(en?'en':'ar');
      document.documentElement.dir=en?'ltr':'rtl';
      const employee={id:7,username:'test',display_name:'Test employee',display_name_ar:'موظف تجريبي',section_id:null};
      const sessions=[
        {id:1,date:'2026-10-16',expected:450,times:['08:00','12:00','12:30','17:00']},
        {id:2,date:'2026-10-17',expected:450,times:['08:00',null,null,null]},
        {id:3,date:'2026-10-18',expected:450,times:['20:00','23:00','23:30','05:00']},
        {id:4,date:'2026-10-19',expected:null,times:['08:00',null,null,'15:00']}
      ];
      const actions=['check_in','break_start','break_end','check_out'];
      const events=sessions.flatMap(s=>s.times.flatMap((time,i)=>time?[{...employee,id:s.id*10+i,user_id:7,session_id:s.id,
        shift_date:s.date,expected_minutes:s.expected,shift_id:'N',shift_name_ar:'وردية تجريبية',shift_name_en:'Test shift',
        action:actions[i],updated_at:'2026-10-20T00:00:00.000Z',occurred_at:(s.id===3&&i===3?'2026-10-19':s.date)+'T'+time+':00+03:00'}]:[]));
      window.analytics=[];window.umami={track:(name,data)=>window.analytics.push({name,data})};
      window.policy={maxSessionMinutes:900,basicWindowMinutes:480,basicBreakMinutes:60,geofenceEnabled:true,centerLat:24,centerLng:46,radiusMeters:200,configured:true};
      window.policyWrites=[];window.calls=[];window.writes=[];window.failBulk=false;window.emptyAudit=false;window.failCalendar=false;window.fetch=async(path,options={})=>{
        if(String(path).endsWith('/attendance-policy')){
          if(options.method==='PUT'){const value=JSON.parse(options.body);window.policyWrites.push(value);window.policy={...value,configured:true};}
          return{ok:true,json:async()=>window.policy};
        }
        if(options.method&&options.method!=='GET'){
          if(!/\\/attendance-corrections(?:\\/bulk)?$/.test(String(path)))throw Error('Unexpected write');
          window.writes.push(JSON.parse(options.body));
          return window.failBulk?{ok:false,status:409,json:async()=>({message:'تغير سجل الحضور'})}:{ok:true,json:async()=>({success:true,corrected:JSON.parse(options.body).corrections.length})};
        }
        window.calls.push(String(path));
        if(String(path).includes('/attendance-calendar?')&&window.failCalendar)return{ok:false,status:500,json:async()=>({message:'Calendar read failed'})};
        return{ok:true,json:async()=>String(path).includes('/attendance-events?')?(window.emptyAudit?[]:events):String(path).includes('/attendance-calendar?')?{leaves:[{user_id:7,start:'2026-10-20',end:'2026-10-21'},{user_id:7,start:null,end:null},{user_id:7,start:'2026-10-16',end:'2026-10-16'}]}:[]};
      };
      createRoot(document.getElementById('root')).render(<main className="hr-page"><Page tab="audit" employees={[employee]}/></main>);
    `,resolveDir:process.cwd(),loader:"tsx"},bundle:true,platform:"browser",format:"esm",jsx:"automatic",outfile:temp+"/check.js",logLevel:"silent"});
    server=http.createServer(async(req,res)=>{
      const name=req.url.split("?")[0];if(name==="/check.js"||name==="/check.css"){
        res.setHeader("Content-Type",name.endsWith("css")?"text/css":"text/javascript");return res.end(await fs.readFile(temp+name));
      }
      res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"><style>*{box-sizing:border-box}body{margin:0;font-family:Arial}main{padding:16px;min-width:0}</style></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
    });await new Promise(r=>server.listen(0,"127.0.0.1",r));
    chrome=spawn(process.env.CHROMIUM_PATH || execFileSync("which",["chromium"],{encoding:"utf8"}).trim(),["--headless=new","--no-sandbox","--disable-gpu","--remote-debugging-port=0",`--user-data-dir=${temp}/profile`,"about:blank"],{stdio:["ignore","ignore","pipe"]});
    const address=await new Promise((resolve,reject)=>{let text="";const timer=setTimeout(()=>reject(Error("Chrome timeout")),20000);chrome.stderr.on("data",c=>{text+=c;const m=text.match(/DevTools listening on (ws:\/\/\S+)/);if(m){clearTimeout(timer);resolve(m[1]);}});});
    ws=new WebSocket(address);await new Promise(r=>ws.once("open",r));
    let serial=0,session;const pending=new Map(),errors=[];
    ws.on("message",raw=>{const d=JSON.parse(raw);if(d.method==="Runtime.exceptionThrown")errors.push(d.params.exceptionDetails.text);if(!d.id)return;const p=pending.get(d.id);pending.delete(d.id);d.error?p.reject(Error(d.error.message)):p.resolve(d.result);});
    const send=(method,params={},browser=false)=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(!browser&&session?{sessionId:session}:{})}));});
    const target=await send("Target.createTarget",{url:"about:blank"},true);session=(await send("Target.attachToTarget",{targetId:target.targetId,flatten:true},true)).sessionId;
    await send("Page.enable");await send("Runtime.enable");
    const evaluate=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
    const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,30));}throw Error("Timeout "+expression);};
    for(const width of [390,768,1280])for(const en of [false,true]){
      await send("Emulation.setDeviceMetricsOverride",{width,height:1000,deviceScaleFactor:1,mobile:false});
      await send("Page.navigate",{url:`http://127.0.0.1:${server.address().port}/?${en?"en=1":""}`});
      await wait("!!document.querySelector('input[type=date]') && !!document.querySelector('.hr-audit-table tbody tr')");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody tr').length"),1,"opens on one day");
      await evaluate("document.querySelector('.hr-filters input[type=checkbox]').click()");
      await wait("!!document.querySelector('input[type=month]')");
      await evaluate("(()=>{const input=document.querySelector('input[type=month]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2026-10');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await wait("document.querySelectorAll('.hr-audit-table tbody tr').length===31");
      if (process.env.ATTENDANCE_PREVIEW_IMAGE && width === 1280 && !en) {
        const { data } = await send("Page.captureScreenshot", { format: "png" });
        await fs.writeFile(process.env.ATTENDANCE_PREVIEW_IMAGE, Buffer.from(data, "base64"));
      }
      const headers=await evaluate("[...document.querySelectorAll('.hr-audit-table th')].map(e=>e.textContent)");
      assert.deepEqual(headers.slice(-3),en?["Work hours","Overtime","Actions"]:["ساعات العمل","الإضافي","الإجراءات"]);
      assert.deepEqual(headers.slice(1,9),en?["Serial","Accounting date","Employee","Check-in","Break","Return","Check-out","Historical shift reference"]:["م","التاريخ المحاسبي","الموظف","الحضور","استراحة","عودة","مغادرة","مرجع الوردية التاريخي"]);
      const compactWidths=await evaluate("[...document.querySelectorAll('.hr-audit-table thead th')].slice(1,3).map(cell=>cell.getBoundingClientRect().width)");
      const previousWidths=await evaluate("(()=>{const style=document.createElement('style');style.textContent='.hr-table-wrap .hr-audit-table :is(th,td):nth-child(2),.hr-table-wrap .hr-audit-table :is(th,td):nth-child(3){width:auto;min-width:0;padding-inline:10px}.hr-table-wrap .hr-audit-table td:nth-child(3)>.approved-leave{display:inline-flex;width:auto;margin-inline:0}';document.head.append(style);const widths=[...document.querySelectorAll('.hr-audit-table thead th')].slice(1,3).map(cell=>cell.getBoundingClientRect().width);style.remove();return widths})()");
      assert.ok(compactWidths.every((width,index)=>width<previousWidths[index]),`serial/date columns shrink from ${previousWidths} to ${compactWidths}`);
      const rows=await evaluate("[...document.querySelectorAll('.hr-audit-table tbody tr:not(.hr-audit-calendar-row)')].map(e=>({date:e.children[2].textContent,totals:[...e.querySelectorAll('.hr-audit-minutes')].map(t=>t.textContent),status:!!e.querySelector('button.hr-audit-status')}))");
      const dates=await evaluate("[...document.querySelectorAll('.hr-audit-table tbody tr')].map(e=>e.children[2].childNodes[0].textContent)");
      assert.deepEqual(dates,Array.from({length:31},(_,i)=>'2026-10-'+String(31-i).padStart(2,'0')),"whole month including empty and future days, descending");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-calendar-row .approved-leave').length"),2);
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-calendar-row .no-events').length"),25,"no invented weekly holidays or absence");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-calendar-row input:disabled').length"),0,"empty calendar days can be selected for correction");
      assert.equal(await evaluate("document.querySelector('.hr-audit-selection-toolbar .hr-primary').textContent"),en?"Correct":"تصحيح");
      assert.equal(await evaluate("document.querySelectorAll('.hr-ops-head button').length"),0,"standalone manual break-end button removed");
      assert.equal(await evaluate("!!document.querySelector('.hr-audit-calendar-note')"),true,"undated approved leave remains explicit");
      assert.ok(await evaluate("[...document.querySelectorAll('.hr-audit-table tbody tr')].every(e=>e.children.length===12)"),"placeholder columns match actual rows");
      assert.deepEqual(rows.map(r=>r.totals),[["07:00","00:00"],["08:00","01:00"],["—","—"],["08:30","08:30"]]);
      assert.equal(await evaluate("document.querySelector('.hr-policy-fields input[type=number]').value"),"900");
      await evaluate("document.querySelector('.hr-policy-form').requestSubmit()");
      await wait("window.policyWrites.length===1 && !document.querySelector('.hr-policy-form button').disabled");
      assert.deepEqual(await evaluate("Object.keys(window.policyWrites[0]).sort()"),
        ["basicBreakMinutes","basicWindowMinutes","centerLat","centerLng","geofenceEnabled","maxSessionMinutes","radiusMeters"].sort());
      assert.ok(rows.every(r=>r.status));
      assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"),`page overflow ${width}`);
      assert.ok(await evaluate("document.querySelector('.hr-table-wrap').scrollWidth>document.querySelector('.hr-table-wrap').clientWidth")||width===1280,"table scrolls without page overflow");
      await evaluate("document.querySelectorAll('tr:not(.hr-audit-calendar-row) .hr-audit-status')[2].click()");
      await wait("!!document.querySelector('.hr-correction-modal')");
      assert.equal(await evaluate("document.querySelector('#correction-check_out-minute').value"),"00");
      assert.equal(await evaluate("document.querySelector('#correction-check_out-hour').value"),"");
      assert.equal(await evaluate("document.querySelector('#correction-check_in-hour').value"),"08");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.hr-correction-time-field')].map(e=>e.classList.contains('needs-correction'))"),[false,true,true,true],"only missing or invalid motions are red");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.hr-correction-time-field')].map(e=>getComputedStyle(e).backgroundColor)"),["rgb(239, 247, 243)","rgb(255, 240, 237)","rgb(255, 240, 237)","rgb(255, 240, 237)"],"real card colors distinguish green from red");
      assert.equal(await evaluate("document.querySelector('.hr-correction-modal').textContent.includes('أدخل وقت الرياض فقط.')"),false);
      assert.ok(await evaluate("document.querySelector('.hr-correction-modal').getBoundingClientRect().width<=380"),"modal fits compact time fields");
      assert.ok(await evaluate("Math.abs(document.querySelector('.hr-correction-fields').getBoundingClientRect().width-document.querySelector('.hr-correction-modal').clientWidth)<=2"),"fields fill modal without an empty half");
      assert.ok(await evaluate("[...document.querySelectorAll('.hr-correction-time-controls > label')].every(e=>getComputedStyle(e).textAlign==='right')"),"hour and minute labels align right");
      assert.ok(await evaluate(`(() => {
        const color=getComputedStyle(document.querySelector('.hr-audit-status.incomplete')).color.match(/\\d+/g).map(Number);
        return color[0]>color[1]*1.5&&color[0]>color[2]*1.5;
      })()`),"incomplete status is red");
      await evaluate(`(() => {const s=document.querySelector('#correction-check_out-hour');s.value='17';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await wait("document.querySelector('#correction-check_out-hour').value==='17'");
      assert.equal(await evaluate("document.querySelector('#correction-check_out-minute').value"),"00");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('.hr-correction-time-field')].map(e=>e.classList.contains('is-complete'))"),[true,true,false,false],"completed input immediately turns green");
      assert.equal(await evaluate("document.querySelector('.hr-correction-modal footer button').disabled"),false,"untouched default break minutes must not create break events");
      assert.ok(await evaluate("[...document.querySelectorAll('.hr-correction-modal select')].every(e=>e.getBoundingClientRect().width>=44)"),"compact selectors remain usable");
      assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"),"no modal page overflow");
      await evaluate(`(() => {const s=document.querySelector('#correction-break_start-hour');s.value='12';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await wait("document.querySelector('#correction-break_start-hour').value==='12'");
      assert.equal(await evaluate("document.querySelector('.field-3').classList.contains('needs-correction')"),true,"unpaired break remains red");
      await evaluate(`(() => {const s=document.querySelector('#correction-break_end-hour');s.value='13';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await wait("document.querySelectorAll('.hr-correction-time-field.is-complete').length===4");
      assert.equal(await evaluate("document.querySelector('.hr-correction-modal footer button').disabled"),false);
      await evaluate(`(() => {const s=document.querySelector('#correction-check_out-hour');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await wait("document.querySelector('.field-2').classList.contains('needs-correction')");
      await evaluate("document.querySelector('.hr-correction-modal header button').click()");
      await wait("!document.querySelector('.hr-correction-modal')");
      await evaluate("document.querySelectorAll('.hr-audit-table tbody tr:not(.hr-audit-calendar-row) input[type=checkbox]')[0].click()");
      await evaluate("document.querySelectorAll('.hr-audit-table tbody tr:not(.hr-audit-calendar-row) input[type=checkbox]')[3].click()");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody input:checked').length"),2);
      await evaluate("document.querySelector('.hr-audit-selection-toolbar .hr-primary').click()");
      await wait("!!document.querySelector('.hr-bulk-correction-warning')");
      assert.equal(await evaluate("document.querySelectorAll('.hr-bulk-correction-targets li').length"),2);
      assert.equal(await evaluate("document.querySelector('.hr-correction-modal footer button').disabled"),true);
      for(const [action,hour] of [["check_in","08"],["break_start","12"],["break_end","13"],["check_out","17"]]){
        await evaluate(`(() => {const s=document.querySelector('#correction-${action}-hour');s.value='${hour}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await wait(`document.querySelector('#correction-${action}-hour').value==='${hour}'`);
      }
      assert.equal(await evaluate("document.querySelector('.hr-correction-modal footer button').disabled"),true,"explicit replacement confirmation required");
      await evaluate("document.querySelector('.hr-bulk-correction-confirm input').click()");
      await wait("!document.querySelector('.hr-correction-modal footer button').disabled");
      assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"),"bulk modal fits phone");
      await evaluate("window.failBulk=true;document.querySelector('.hr-correction-modal footer button').click()");
      await wait("!!document.querySelector('.hr-correction-modal .hr-alert')?.textContent.trim() && !document.querySelector('.hr-correction-modal footer button').disabled");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody input:checked').length"),2,"failure retains selection");
      await evaluate("window.failBulk=false;document.querySelector('.hr-correction-modal footer button').click()");
      await wait("!document.querySelector('.hr-correction-modal')");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody input:checked').length"),0,"success clears selection");
      const analytics = await evaluate("window.analytics.filter(e=>e.name==='attendance_correction')");
      assert.ok(analytics.some(e=>e.data.stage==="opened"&&e.data.mode==="single"));
      assert.ok(analytics.some(e=>e.data.stage==="opened"&&e.data.mode==="bulk"&&e.data.record_count===2));
      assert.ok(analytics.some(e=>e.data.stage==="result"&&e.data.error_category==="conflict"&&e.data.outcome==="rejected"));
      assert.ok(analytics.some(e=>e.data.stage==="result"&&e.data.mode==="bulk"&&e.data.outcome==="succeeded"));
      assert.ok(!JSON.stringify(analytics).includes("2026-10-19"),"attendance dates never enter analytics");
      const batch=await evaluate("window.writes[1].corrections");
      assert.equal(batch.length,2);
      assert.deepEqual(batch.map(e=>e.shift_date),["2026-10-19","2026-10-16"]);
      assert.deepEqual(batch.map(e=>e.events.length),[4,4]);
      assert.equal(batch[0].events[3].occurred_at,"2026-10-19T14:00:00.000Z");
      assert.equal(Date.parse(batch[1].events[3].occurred_at),Date.parse("2026-10-16T14:00:00.000Z"));
      await evaluate("document.querySelector('.hr-audit-table thead input').click()");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody input:checked').length"),31,"select all includes empty calendar days");
      await evaluate("document.querySelector('.hr-audit-selection-toolbar button:not(.hr-primary)').click()");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody input:checked').length"),0,"clear selection");
      await evaluate("window.emptyAudit=true;document.querySelector('.hr-filter-refresh').click()");
      await wait("document.querySelectorAll('.hr-audit-calendar-row').length===31");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-status').length"),31,"a completely empty month offers explicit correction for each day");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-calendar-row .approved-leave').length"),3);
      assert.equal(await evaluate("document.querySelector('.hr-audit-table thead input').disabled"),false,"days without events remain selectable");
      const writesBefore=await evaluate("window.writes.length");
      await evaluate("document.querySelectorAll('.hr-audit-calendar-row')[11].querySelector('.hr-audit-status').click()");
      await wait("!!document.querySelector('.hr-correction-modal')");
      assert.equal(await evaluate("window.writes.length"),writesBefore,"opening an empty day never writes events");
      assert.equal(await evaluate("document.querySelector('#correction-check_in-hour').value"),"");
      assert.equal(await evaluate("document.querySelector('#correction-check_in-minute').value"),"00");
      for(const [action,hour] of [["check_in","08"],["break_start","12"],["break_end","13"],["check_out","17"]]){
        await evaluate(`(()=>{const s=document.querySelector('#correction-${action}-hour');s.value='${hour}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      }
      await evaluate("document.querySelector('form.hr-correction-modal').requestSubmit()");
      await wait("!document.querySelector('.hr-correction-modal')");
      const single=await evaluate("window.writes.at(-1)");
      assert.equal(single.shift_date,"2026-10-20");
      assert.equal(single.user_id,7);
      assert.deepEqual(single.expected_events,[]);
      assert.equal(single.events.length,4);
      assert.ok(single.events.every(event=>!event.id));
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-calendar-row .approved-leave').length"),3,"leave status remains visible after manual save");
      await evaluate("document.querySelectorAll('.hr-audit-calendar-row')[10].querySelector('input').click();document.querySelectorAll('.hr-audit-calendar-row')[11].querySelector('input').click()");
      await evaluate("document.querySelector('.hr-audit-selection-toolbar .hr-primary').click()");
      await wait("!!document.querySelector('.hr-bulk-correction-warning')");
      for(const [action,hour] of [["check_in","08"],["break_start","12"],["break_end","13"],["check_out","17"]]){
        await evaluate(`(()=>{const s=document.querySelector('#correction-${action}-hour');s.value='${hour}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      }
      await evaluate("document.querySelector('.hr-bulk-correction-confirm input').click()");
      await wait("!document.querySelector('.hr-correction-modal footer button').disabled");
      await evaluate("document.querySelector('form.hr-correction-modal').requestSubmit()");
      await wait("!document.querySelector('.hr-correction-modal')");
      const emptyBatch=await evaluate("window.writes.at(-1).corrections");
      assert.deepEqual(emptyBatch.map(row=>row.shift_date),["2026-10-21","2026-10-20"]);
      assert.ok(emptyBatch.every(row=>row.expected_events.length===0&&row.session_id===null&&row.events.length===4));
      await evaluate("window.failCalendar=true;document.querySelector('.hr-filter-refresh').click()");
      await wait("!!document.querySelector('.hr-alert.error') && !document.querySelector('.hr-filter-refresh').disabled");
      assert.equal(await evaluate("document.querySelectorAll('.hr-audit-table tbody tr').length"),0,"failed calendar fetch must not invent no-events days or reuse stale leave");
      await evaluate("window.failCalendar=false;document.querySelector('.hr-filter-refresh').click()");
      await wait("document.querySelectorAll('.hr-audit-calendar-row').length===31");
      console.log(`PASS ${width}px ${en?"English":"Arabic"} headers, net time, overtime, overnight, incomplete, missing duration, status controls, responsive scroll`);
    }
    assert.deepEqual(errors,[]);
  }finally{
    ws?.close();if(chrome&&chrome.exitCode===null){chrome.kill("SIGKILL");await new Promise(r=>chrome.once("close",r));}
    if(server)await new Promise(r=>server.close(r));await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
