// Isolated browser/PDF checks: synthetic payroll only; no live accounts or database.
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const { spawn, execFileSync } = require("node:child_process");
const WebSocket = require("ws");
const path = require("node:path");
const JSZip = require("jszip");

(async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const temp = await fs.mkdtemp("/tmp/payroll-report-");
  const outputRoot = path.resolve("generated-artifacts/payroll-report");
  await fs.mkdir(outputRoot, { recursive: true });
  const output = await fs.mkdtemp(path.join(outputRoot, "run-"));
  const checkPayslipDownload = async (filename, language, preliminary, expectedNet = "2,735.27", expectedOther = "125.25") => {
    let info;
    for (let retry = 0; retry < 100; retry++) {
      try { info = execFileSync("pdfinfo", [filename], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(info, "payslip download completed");
    assert.match(info, /Pages:\s+1\b/);
    const size = info.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
    assert.ok(Math.abs(+size[1] - 595.28) < 1 && Math.abs(+size[2] - 841.89) < 1, "downloaded payslip A4 portrait");
    const text = execFileSync("pdftotext", ["-layout", filename, "-"], { encoding: "utf8" }).replace(/[\u200e\u200f\u202a-\u202e]/g, "").normalize("NFKC");
    assert.ok(text.includes("Modern Plastic Bag Factory") && text.includes("Employee 001") && text.includes(`${expectedNet} SAR`) && text.includes(`${expectedOther} SAR`), "payslip names and all allowances are searchable");
    if (language === "ar") assert.ok(text.includes("الموظف التجريبي"), "payslip Arabic name is copyable");
    assert.equal(text.includes(language === "en" ? "PRELIMINARY" : "قسيمة أولية"), preliminary);
    assert.ok(!text.includes("Employee 002") && !text.includes("PRIVATE_NOTE_MUST_NOT_EXPORT"), "payslip excludes colleagues and private notes");
    const bbox = execFileSync("pdftotext", ["-bbox", filename, "-"], { encoding: "utf8" });
    for (const match of bbox.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)"/g)) {
      assert.ok(+match[1] >= 26 && +match[2] >= 26 && +match[3] <= 570 && +match[4] <= 816, "payslip text within paper margins");
    }
    assert.ok(!/\s(?:image|smask)\s+(?:[1-9]\d{3,})\s/.test(execFileSync("pdfimages", ["-list", filename], { encoding: "utf8" })), "payslip has no full-page raster text");
    const parsed = await getDocument({ data: new Uint8Array(await fs.readFile(filename)), useSystemFonts: false }).promise;
    try {
      const content = await (await parsed.getPage(1)).getTextContent();
      const copied = content.items.map(item => item.str || "").join(" ").normalize("NFKC");
      assert.ok(copied.includes("Employee 001") && copied.includes(`${expectedNet} SAR`) && copied.includes(`${expectedOther} SAR`), "PDF.js copies payslip names and all allowances");
      if (language === "ar") assert.ok(copied.includes("الموظف التجريبي"), "PDF.js searches Arabic payslip");
    } finally { await parsed.destroy(); }
  };
  let server, chrome, ws;
  try {
    await build({ stdin: { contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import Payroll from './client/src/pages/MonthlyPayroll';
      import i18n from './client/src/i18n';
      import * as report from './client/src/lib/payroll-report';
      import * as attendanceReports from './client/src/lib/hr-monthly-report';
      const en=new URLSearchParams(location.search).has('en');
      await i18n.changeLanguage(en?'en':'ar');
      window.lang=en?'en':'ar';window.report=report;window.attendanceReports=attendanceReports;
      const logo='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#18563a"/><text x="8" y="45" fill="white" font-size="20">MPBF</text></svg>');
      window.branding={companyNameAr:'مصنع أكياس البلاستيك الحديث',companyNameEn:'Modern Plastic Bag Factory',logoSrc:logo};
      window.fixture=(count,pending=false)=>({month:'2026-11',revision:3,status:'draft',canReopen:false,reviews:[],
        employees:Array.from({length:count},(_,i)=>({id:i+1,nameAr:'الموظف التجريبي '+(i+1),
          nameEn:'Employee '+String(i+1).padStart(3,'0')+(i===0?' long employee name for wrapping boundaries':''),username:'worker'})),
        entries:Array.from({length:count},(_,i)=>({userId:i+1,salary:'2400.01',food:'200.00',other:'125.25',
          days:Array.from({length:30},(_,d)=>({date:'2026-11-'+String(d+1).padStart(2,'0'),status:pending&&d===0?'pending':'rest',minutes:pending&&d===0?null:0,source:'manual',note:'PRIVATE_NOTE_MUST_NOT_EXPORT'}))})),
        totals:Object.fromEntries(Array.from({length:count},(_,i)=>[i+1,{overtimeMinutes:120,deductionMinutes:120,overtime:'30.01',deduction:'20.00',net:'2735.27',pending:pending?1:0,ready:!pending}]))});
      window.saved=fixture(2);window.requests=[];window.failReport=false;
      window.slip=(pending=false)=>{const p=fixture(2,pending);return {month:p.month,revision:p.revision,status:p.status,employee:p.employees[0],entry:p.entries[0],totals:p.totals[1]}};
      const nativeFetch=window.fetch.bind(window);
      window.fetch=async(url,options)=>{
        if(String(url).startsWith('/fonts/'))return nativeFetch(url,options);
        window.requests.push(String(url));
        if(String(url).includes('public-branding')) return {ok:true,json:async()=>branding};
        if((String(url).endsWith('/report')||String(url).includes('/payslips'))&&window.failReport)return {ok:false,status:403,json:async()=>({message:en?'You do not have payroll permission.':'لا تملك صلاحية مسير الرواتب.'})};
        if(String(url).includes('/payslips?')){
          const reqMonth=/\\/payroll\\/(\\d{4}-\\d{2})\\/payslips/.exec(String(url))?.[1]||saved.month;
          const payslips=saved.entries.map((entry,idx)=>({month:reqMonth,revision:saved.revision,status:saved.status,employee:saved.employees[idx],entry,totals:saved.totals[entry.userId]}));
          return {ok:true,json:async()=>({month:reqMonth,revision:saved.revision,status:saved.status,count:payslips.length,payslips})};
        }
        if(String(url).includes('/payslips/'))return {ok:true,json:async()=>({...slip(),revision:saved.revision,entry:saved.entries[0],totals:saved.totals[1]})};
        return {ok:true,json:async()=>structuredClone(saved)};
      };
      window.prints=[];
      window.previewWindows=[];
      const nativeOpen=window.open.bind(window);
      window.open=(...args)=>{const target=nativeOpen(...args);if(target)window.previewWindows.push(target);return target;};
      new MutationObserver(records=>records.forEach(r=>r.addedNodes.forEach(frame=>{
        if(frame.tagName==='IFRAME')frame.addEventListener('load',()=>{
          frame.contentWindow.print=()=>{window.prints.push(frame.contentDocument.body.textContent);frame.contentWindow.dispatchEvent(new Event('afterprint'));};
        });
      }))).observe(document.body,{childList:true});
      window.renderPayroll=(canManage)=>createRoot(document.getElementById('root')).render(<Payroll canManage={canManage}/>);
      renderPayroll(!new URLSearchParams(location.search).has('readonly'));
      window.ready=true;
    `, resolveDir: process.cwd(), loader: "tsx" }, bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      outfile: temp + "/check.js", logLevel: "silent" });
    server = http.createServer(async (req, res) => {
      const name = req.url.split("?")[0];
      if (/^\/fonts\/payroll\/DejaVuSans(?:-Bold)?\.ttf$/.test(name)) {
        res.setHeader("Content-Type", "font/ttf");
        return res.end(await fs.readFile(path.join("client/public", name)));
      }
      if (name === "/check.js" || name === "/check.css") {
        res.setHeader("Content-Type", name.endsWith("css") ? "text/css" : "text/javascript");
        return res.end(await fs.readFile(temp + name));
      }
      res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/check.css"></head><body><div id="root"></div><script type="module" src="/check.js"></script></body></html>');
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    chrome = spawn(execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let text = ""; const timer = setTimeout(() => reject(Error("Chrome timeout")), 20000);
      chrome.stderr.on("data", data => { text += data; const match = text.match(/DevTools listening on (ws:\/\/\S+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    ws = new WebSocket(address); await new Promise(resolve => ws.once("open", resolve));
    let serial = 0, session; const pending = new Map();
    let dialogAccept = true; const dialogMessages = [];
    ws.on("message", raw => {
      const message = JSON.parse(raw);
      if (message.method === "Page.javascriptDialogOpening") {
        dialogMessages.push(message.params?.message || "");
        void send("Page.handleJavaScriptDialog", { accept: dialogAccept }, message.sessionId);
      }
      if (!message.id) return;
      const request = pending.get(message.id); pending.delete(message.id);
      message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result);
    });
    const send = (method, params = {}, target = session) => new Promise((resolve, reject) => {
      const id = ++serial; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }));
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, null);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
    const evaluate = async (expression, targetSession = session) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, targetSession);
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 300; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
      throw Error("Timeout: " + expression + " " + JSON.stringify(await evaluate("({requests:window.requests,prints:window.prints,buttons:[...document.querySelectorAll('button')].map(b=>[b.textContent,b.disabled]),error:document.querySelector('[role=alert]')?.textContent})")));
    };
    const openRowMenu = async () => {
      const point = await evaluate("(()=>{const e=document.querySelector('.mp-row-menu-trigger');e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
      await wait("!!document.querySelector('[role=menu]')");
    };
    const rowAction = async index => {
      await openRowMenu();
      await evaluate(`document.querySelectorAll('[role=menuitem]')[${index}].click()`);
    };
    await send("Page.enable");
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: output }, null);
    const printTarget = await send("Target.createTarget", { url: "about:blank" }, null);
    const printSession = (await send("Target.attachToTarget", { targetId: printTarget.targetId, flatten: true }, null)).sessionId;
    await send("Page.enable", {}, printSession);
    for (const language of ["ar", "en"]) {
      await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?${language === "en" ? "en&readonly" : ""}` });
      await wait("window.ready&&!document.querySelector('.mp-skeleton')");
      await send("Page.bringToFront");
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      const ui = await send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      await fs.writeFile(path.join(output, `ui-${language}.jpg`), Buffer.from(ui.data, "base64"));
      for (const count of (process.argv.includes("--documents-only") ? [] : [1, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 32, 80])) {
        const result = await evaluate(`(async()=>{
          const prepared=await report.preparePayrollReport(fixture(${count},true),branding,lang);
          const pages=prepared.pages.map(p=>({rows:p.querySelectorAll('tbody tr').length,
            fits:p.querySelector('table').getBoundingClientRect().bottom+4<=p.querySelector('footer').getBoundingClientRect().top,
            logo:p.querySelector('img').naturalWidth>0,headers:p.querySelectorAll('thead th').length,text:p.textContent}));
          const doc=prepared.frame.contentDocument, view=prepared.frame.contentWindow;
          const cell=doc.querySelector('.payroll-employee-name');
          const layout={centered:view.getComputedStyle(cell).textAlign==='center',
            bold:[...cell.children].every(el=>Number(view.getComputedStyle(el).fontWeight)>=700),
            widths:[...prepared.pages[0].querySelectorAll('col')].map(col=>parseFloat(col.style.width)),
            absence:doc.querySelector('.payroll-absence')?.textContent,
            height:prepared.pages[0].getBoundingClientRect().height};
          const html=doc.documentElement.outerHTML;
          prepared.dispose();return{pages,html,layout};
        })()`);
        assert.ok(result.layout.centered && result.layout.bold, "both employee names are centered and bold");
        assert.deepEqual(result.layout.widths, [26, 14, 10, 12, 12, 12, 14], "seven tailored columns total 100 percent");
        assert.ok(result.layout.absence.includes("0.25"), "absence days appear below deduction including fractions");
        assert.ok(Math.abs(result.layout.height - 277 * 96 / 25.4) < 1, "report uses 277mm within portrait margins");
        assert.equal(result.pages.reduce((sum, page) => sum + page.rows, 0), count);
        assert.ok(result.pages.every(page => page.rows > 0 && page.fits && page.logo && page.headers === 7), "rows/headers/footers fit");
        // Actual browser PDFs at EVERY measured boundary, not just continuous print CSS.
        const tree = await send("Page.getFrameTree", {}, printSession);
        await send("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html: "<!doctype html>" + result.html }, printSession);
        await evaluate("document.fonts.ready", printSession);
        const pdf = await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true }, printSession);
        const filename = path.join(output, `printed-${language}-${count}.pdf`);
        await fs.writeFile(filename, Buffer.from(pdf.data, "base64"));
        const info = execFileSync("pdfinfo", [filename], { encoding: "utf8" });
        const size = info.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
        assert.ok(size && Math.abs(+size[1] - 595.28) < 1 && Math.abs(+size[2] - 841.89) < 1, "A4 portrait");
        const texts = execFileSync("pdftotext", ["-layout", filename, "-"], { encoding: "utf8" }).split("\f").filter(text => text.trim());
        assert.equal(+info.match(/Pages:\s+(\d+)/)[1], result.pages.length, "no physical blank/orphan pages");
        assert.equal(texts.length, result.pages.length);
        for (const text of texts) {
          assert.ok(text.includes("Modern Plastic Bag Factory"), "repeated branding");
          assert.ok(text.includes("PRELIMINARY") || language === "ar", "nonfinal warning repeats");
        }
        const all = texts.join("\n").replace(/[\u200e\u200f\u202a-\u202e]/g, "");
        for (let i = 1; i <= count; i++) assert.equal((all.match(new RegExp("Employee " + String(i).padStart(3, "0"), "g")) || []).length, 1, "each employee printed once");
        assert.ok(all.includes((2735.27 * count).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })), "exact grand net including other allowances");
        // Exercise the actual download implementation, not just browser printing.
        await evaluate(`report.downloadPayrollPdf(fixture(${count},true),lang)`);
        const downloaded = path.join(output, `${language === "en" ? "payroll" : "مسير-الرواتب"}-2026-11-r3.pdf`);
        let downloadedInfo;
        for (let retry = 0; retry < 100; retry++) {
          try {
            downloadedInfo = execFileSync("pdfinfo", [downloaded], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
            break;
          } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
        }
        assert.ok(downloadedInfo, "download completed");
        assert.equal(+downloadedInfo.match(/Pages:\s+(\d+)/)[1], texts.length, "download preserves measured page boundaries");
        const downloadSize = downloadedInfo.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
        assert.ok(Math.abs(+downloadSize[1] - 595.28) < 1 && Math.abs(+downloadSize[2] - 841.89) < 1);
        const extracted = execFileSync("pdftotext", ["-layout", downloaded, "-"], { encoding: "utf8" })
          .replace(/[\u200e\u200f\u202a-\u202e]/g, "").normalize("NFKC");
        const extractedPages = extracted.split("\f").filter(text => text.trim());
        assert.ok(!extracted.includes("PRIVATE_NOTE_MUST_NOT_EXPORT"), "private daily notes are not embedded in PDF");
        assert.equal(extractedPages.length, texts.length, "no image-only or empty downloaded pages");
        for (let pageIndex = 0; pageIndex < extractedPages.length; pageIndex++) {
          const text = extractedPages[pageIndex];
          assert.ok(text.includes("Modern Plastic Bag Factory"), "download repeats searchable factory name");
          assert.ok(text.includes(language === "en" ? "PRELIMINARY" : "أولي"), "download repeats searchable nonfinal warning");
          assert.ok(text.includes("2,400.01") && text.includes("2,735.27") && text.includes("125.25"), "money digits and allowance remain ordered");
          assert.equal((text.match(/Employee \d{3}/g) || []).length, result.pages[pageIndex].rows, "same complete rows on each downloaded page");
        }
        for (let i = 1; i <= count; i++) assert.equal((extracted.match(new RegExp("Employee " + String(i).padStart(3, "0"), "g")) || []).length, 1, "each employee downloadable and searchable once");
        assert.ok(extracted.includes((2735.27 * count).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })), "exact downloaded grand net including other allowances");
        if (language === "ar") assert.ok(extracted.includes("الموظف التجريبي"), "logical Arabic name is copyable");
        // Firefox/PDF.js consumes the glyph Unicode map, while Poppler also
        // consumes ActualText. Verify both paths rather than trusting one reader.
        const parsedPdf = await getDocument({ data: new Uint8Array(await fs.readFile(downloaded)), useSystemFonts: false }).promise;
        try {
          for (let pageNumber = 1; pageNumber <= parsedPdf.numPages; pageNumber++) {
            const content = await (await parsedPdf.getPage(pageNumber)).getTextContent();
            const copied = content.items.map(item => item.str || "").join(" ").normalize("NFKC");
            assert.ok(copied.includes("Modern Plastic Bag Factory") && copied.includes("2,735.27 SAR") && copied.includes("125.25 SAR"), "PDF.js can copy factory and allowance amounts");
            if (language === "ar") assert.ok(copied.includes("الموظف التجريبي"), "PDF.js can search normalized Arabic glyph text");
          }
        } finally { await parsedPdf.destroy(); }
        // PDF geometry, not only DOM geometry: no text can cross the paper edge.
        const bbox = execFileSync("pdftotext", ["-bbox", downloaded, "-"], { encoding: "utf8" });
        for (const match of bbox.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)"/g)) {
          assert.ok(+match[1] >= 26 && +match[2] >= 26 && +match[3] <= 570 && +match[4] <= 816, "downloaded text fits portrait margins");
        }
        const images = execFileSync("pdfimages", ["-list", downloaded], { encoding: "utf8" });
        assert.ok(!/\s(?:image|smask)\s+(?:[1-9]\d{3,})\s/.test(images), "no full-page raster text");
        await fs.rename(downloaded, path.join(output, `downloaded-${language}-${count}.pdf`));
        console.log("PASS", language, count, "rows", texts.length, "physical pages");
      }
      for (const tab of ["Shifts", "Daily", "Period"]) {
        for (const count of [1, 9, 40]) {
          const prepared = await evaluate(`(async()=>{
            const n=${count}, columns=${tab === "Daily" ? 6 : 4};
            window.attendanceFixture={language:lang,title:${JSON.stringify(tab)}+' الحضور',month:'2026-11',
              filters:['القسم: الاختبار','الحالة: الحضور','Search: synthetic only'],
              headers:Array.from({length:columns},(_,i)=>'العنوان Header '+i),
              columnWidths:columns===6?[24,14,19,13,14,16]:[26,19,24,31],
              rows:Array.from({length:n},(_,i)=>({
                nameAr:'الموظف التجريبي '+(i+1),nameEn:'Worker '+String(i+1).padStart(3,'0'),
                section:'اختبار',worked:'7:00',days:1,absent:0,incomplete:0,overtime:'2:00',
                cells:Array.from({length:columns},(_,c)=>c===0?'Department verification '+(i+1):'الحضور الفعلي\\nIn 07:00 · Out 15:00\\nOvertime 02:00\\nالتزام 100%')
              }))};
            const p=await attendanceReports.prepareMonthlyReport(attendanceFixture,branding);
            const result={html:p.frame.contentDocument.documentElement.outerHTML,pages:p.pages.map(page=>({
              rows:page.querySelectorAll('tbody tr').length,
              fits:page.querySelector('table').getBoundingClientRect().bottom+8<=page.querySelector('footer').getBoundingClientRect().top,
              text:page.textContent,headers:page.querySelectorAll('thead th').length,
              overflow:[...page.querySelectorAll('td,th')].some(cell=>cell.scrollWidth>cell.clientWidth+1)
            }))};p.dispose();return result;
          })()`);
          assert.equal(prepared.pages.reduce((n, p) => n + p.rows, 0), count, "filtered attendance rows exported exactly once");
          assert.ok(prepared.pages.every(page => page.fits && !page.overflow && page.headers === (tab === "Daily" ? 6 : 4)));
          assert.ok(prepared.pages.every(page => page.text.includes("Search: synthetic only") && page.text.includes("Modern Plastic Bag Factory")));
          assert.ok(prepared.pages[0].text.includes("Department verification"), "first grouped cell retains section and metadata");
          const tree = await send("Page.getFrameTree", {}, printSession);
          await send("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html: prepared.html }, printSession);
          await evaluate("document.fonts.ready", printSession);
          const printed = await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true }, printSession);
          const printedName = path.join(output, `hr-${tab}-${language}-${count}-print.pdf`);
          await fs.writeFile(printedName, Buffer.from(printed.data, "base64"));
          const printInfo = execFileSync("pdfinfo", [printedName], { encoding: "utf8" });
          assert.equal(+printInfo.match(/Pages:\s+(\d+)/)[1], prepared.pages.length, "no blank physical attendance pages");
          const download = path.join(output, `${language === "en" ? "attendance" : "كشف-الحضور"}-2026-11.pdf`);
          await fs.rm(download, { force: true });
          await evaluate("attendanceReports.downloadMonthlyPdf(attendanceFixture)");
          let bytes;
          for (let retry = 0; retry < 100; retry++) {
            try { bytes = await fs.readFile(download); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
          }
          assert.ok(bytes, "attendance PDF downloaded");
          const info = execFileSync("pdfinfo", [download], { encoding: "utf8" });
          assert.equal(+info.match(/Pages:\s+(\d+)/)[1], prepared.pages.length);
          const size = info.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
          assert.ok(Math.abs(+size[1] - 595.28) < 1 && Math.abs(+size[2] - 841.89) < 1, "all HR tabs A4 portrait");
          const text = execFileSync("pdftotext", ["-layout", download, "-"], { encoding: "utf8" }).normalize("NFKC");
          assert.ok(text.includes("الموظف") && text.includes("التجريبي") && /Department\s+(?:[\u200e\u200f\u202a-\u202e]*\s*)?verification/.test(text), "searchable wrapped Arabic and first-cell metadata");
          assert.equal((text.match(/Worker \d{3}/g) || []).length, count);
          const parsed = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
          for (let i = 1; i <= parsed.numPages; i++) {
            const content = await (await parsed.getPage(i)).getTextContent();
            const copied = content.items.map(item => item.str || "").join(" ").normalize("NFKC");
            assert.ok(copied.includes("الموظف التجريبي") && copied.includes("Modern Plastic Bag Factory"), "searchable Arabic in PDF.js on every attendance page");
          }
          await parsed.destroy();
          const bbox = execFileSync("pdftotext", ["-bbox", download, "-"], { encoding: "utf8" });
          for (const match of bbox.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)"/g))
            assert.ok(+match[1] >= 26 && +match[2] >= 26 && +match[3] <= 570 && +match[4] <= 816, "HR PDF text fits portrait bounds");
          await fs.rename(download, path.join(output, `hr-${tab}-${language}-${count}-download.pdf`));
          console.log("PASS", tab, language, count, "rows", prepared.pages.length, "portrait pages");
        }
      }
      await send("Page.bringToFront");
      const semantics = await evaluate(`(async()=>{
        const valid=fixture(1);const reviewed=report.payrollReportHtml(valid,branding,lang);
        const missing=fixture(1);missing.entries[0].days.pop();
        const incomplete=report.payrollReportHtml(missing,branding,lang);
        const malicious=fixture(1);malicious.employees[0].nameEn='<img src=x onerror=alert(1)>';
        const escaped=await report.preparePayrollReport(malicious,branding,lang);
        const imageCount=escaped.pages[0].querySelectorAll('img').length;escaped.dispose();
        const arabicName=fixture(1);arabicName.employees[0].nameEn='اسم عربي';arabicName.employees[0].username='اسم';
        const strict=await report.preparePayrollReport(arabicName,branding,'en');
        const englishName=strict.pages[0].querySelector('tbody td').textContent;strict.dispose();
        let rejects=0;
        for(const value of [{...valid,revision:0},{...valid,entries:[]}]){
          try{await report.preparePayrollReport(value,branding,lang)}catch{rejects++}
        }
        try{await report.preparePayrollReport(valid,{...branding,companyNameEn:''},lang)}catch{rejects++}
        const approved=report.payrollReportHtml({...valid,status:'approved'},branding,lang);
        const inconsistent=report.payrollReportHtml({...missing,status:'approved'},branding,lang);
        const monthly=fixture(1,true);
        monthly.entries[0].monthlySummary={overtimeHours:10.25,absenceDays:1.5};
        monthly.entries[0].calculationVersion=2;
        monthly.entries[0].days=[];
        monthly.totals[1].pending=0;monthly.totals[1].ready=true;
        const summaryReport=report.payrollReportHtml(monthly,branding,lang);
        const summarySlip=report.payrollPayslipHtml({...slip(),entry:monthly.entries[0],totals:monthly.totals[1]},branding,lang);
        return {reviewed,incomplete,imageCount,englishName,rejects,approved,inconsistent,summaryReport,summarySlip};
      })()`);
      assert.ok(!semantics.reviewed.includes('payroll-warning" role'));
      assert.ok(semantics.incomplete.includes('payroll-warning" role'));
      assert.ok(semantics.approved.includes(language==='en'?'Approved / locked':'معتمد / مقفل'));
      assert.ok(semantics.inconsistent.includes(language==='en'?'Preliminary / unapproved':'أولي / غير معتمد'));
      assert.equal(semantics.imageCount, 1); assert.equal(semantics.englishName, "Employee 1"); assert.equal(semantics.rejects, 3);
      assert.ok(!semantics.summaryReport.includes('payroll-warning" role') && !semantics.summarySlip.includes('class="payroll-warning"'), "monthly summary is ready without fabricated daily records");
      assert.ok(semantics.summarySlip.includes("10.25") && semantics.summarySlip.includes("1.5"), "monthly quantities appear in payslip");
      // Individual documents contain one employee, preserve financial state and fit one real portrait page.
      const payslip = await evaluate(`(async()=>{
        const s=slip(true);s.employee.nameEn='<img src=x onerror=alert(1)>';
        const prepared=await report.preparePayrollPayslip(s,branding,lang);
        const result={html:prepared.frame.contentDocument.documentElement.outerHTML,
          text:prepared.page.textContent,images:prepared.page.querySelectorAll('img').length};
        prepared.dispose();
        result.approved=report.payrollPayslipHtml({...slip(),status:'approved'},branding,lang);
        let rejects=0;for(const bad of [{...slip(),revision:0},{...slip(),employee:{...slip().employee,id:2}}]){
          try{report.payrollPayslipHtml(bad,branding,lang)}catch{rejects++}
        }result.rejects=rejects;return result;
      })()`);
      assert.equal(payslip.images, 1, "employee text cannot inject HTML");
      assert.equal(payslip.rejects, 2);
      assert.ok(!payslip.text.includes("Employee 002"), "no colleague");
      assert.ok(payslip.text.includes("2,735.27") && payslip.text.includes("125.25") &&
        payslip.text.includes(language === "en" ? "2 hours" : "2 ساعة"));
      assert.ok(payslip.text.includes(language === "en" ? "PRELIMINARY" : "قسيمة أولية"));
      assert.ok(payslip.approved.includes(language === "en" ? "Payroll approved / locked" : "المسير معتمد / مقفل"));
      const slipTree = await send("Page.getFrameTree", {}, printSession);
      await send("Page.setDocumentContent", {frameId:slipTree.frameTree.frame.id,html:payslip.html}, printSession);
      await evaluate("document.fonts.ready", printSession);
      const slipPdf = await send("Page.printToPDF", {preferCSSPageSize:true,printBackground:true}, printSession);
      const slipFile = path.join(output, "printed-payslip-" + language + ".pdf");
      await fs.writeFile(slipFile, Buffer.from(slipPdf.data, "base64"));
      const slipInfo = execFileSync("pdfinfo", [slipFile], {encoding:"utf8"});
      assert.match(slipInfo, /Pages:\s+1\b/);
      const slipSize = slipInfo.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
      assert.ok(slipSize && Math.abs(+slipSize[1] - 595.28) < 1 && Math.abs(+slipSize[2] - 841.89) < 1, "A4 portrait");
      await send("Page.bringToFront");
      await rowAction(1);
      await wait("prints.length===1");
      assert.ok(await evaluate("requests.some(x=>x.includes('/payslips/1'))&&!prints[0].includes('Employee 002')"));
      await evaluate("window.prints=[]");
      await evaluate("window.failReport=true");
      await rowAction(1);
      await wait("!!document.querySelector('.mp-alert.error')");
      assert.equal(await evaluate("prints.length"), 0, "denied payslip cannot print");
      await evaluate("window.failReport=false");
      await rowAction(2);
      await wait("requests.filter(x=>x.includes('/payslips/1')).length===3&&![...document.querySelectorAll('.mp-supporting-tools button')].find(b=>b.textContent.includes("+JSON.stringify(language === "en" ? "Print saved" : "طباعة المسير")+")).disabled");
      // Fresh server data wins over the version already visible in the UI.
      await evaluate(`saved.revision=4;saved.entries[0].salary='9999.99';[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(language === "en" ? "Print saved" : "طباعة المسير")})).click()`);
      await wait("previewWindows.length===1&&!!previewWindows[0].document.querySelector('.payroll-preview-tools button:not(:disabled)')");
      assert.equal(await evaluate("prints.length"), 0, "opening browser preview never automatically prints");
      assert.ok(await evaluate("previewWindows[0].document.querySelectorAll('.payroll-page').length>0&&previewWindows[0].document.body.textContent.includes('9,999.99')"), "preview displays fresh saved payroll");
      const previewTree = await send("Page.getFrameTree", {}, printSession);
      const previewHtml = await evaluate("previewWindows[0].document.documentElement.outerHTML");
      await send("Page.setDocumentContent", {frameId:previewTree.frameTree.frame.id,html:previewHtml}, printSession);
      await evaluate("document.fonts.ready", printSession);
      const previewPdf = await send("Page.printToPDF", {preferCSSPageSize:true,printBackground:true}, printSession);
      const previewFile = path.join(output, `preview-printed-${language}.pdf`);
      await fs.writeFile(previewFile, Buffer.from(previewPdf.data,"base64"));
      const previewText=execFileSync("pdftotext",["-layout",previewFile,"-"],{encoding:"utf8"}).normalize("NFKC");
      assert.ok(!previewText.includes(language==="en"?"Saved payroll preview":"معاينة المسير المحفوظ"), "browser preview toolbar stays off printed pages");
      await evaluate("previewWindows[0].print=()=>prints.push(previewWindows[0].document.body.textContent);previewWindows[0].document.querySelector('.payroll-preview-tools button').click()");
      await wait("prints.length===1");
      assert.ok(await evaluate("prints[0].includes('9,999.99')&&requests.some(x=>x.endsWith('/report'))"));
      await evaluate("previewWindows[0].close()");
      await send("Page.bringToFront");
      await evaluate("window.failReport=true");
      await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(language === "en" ? "Print saved" : "طباعة المسير")})).click()`);
      await wait("!!document.querySelector('.mp-alert.error')");
      assert.ok(await evaluate("previewWindows.at(-1).closed"), "denied saved-report fetch closes empty preview");
      assert.equal(await evaluate("prints.length"), 1, "permission failure cannot print");
      const beforeBlockedPreview = await evaluate("requests.length");
      await evaluate(`window.realOpen=window.open;window.open=()=>null;[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(language === "en" ? "Print saved" : "طباعة المسير")})).click()`);
      await wait("!!document.querySelector('.mp-alert.error')");
      assert.equal(await evaluate("requests.length"), beforeBlockedPreview, "blocked popup reports error before any payroll fetch");
      assert.ok((await evaluate("document.querySelector('.mp-alert.error').textContent")).includes(language==="en"?"pop-ups":"النوافذ المنبثقة"));
      await evaluate("window.open=window.realOpen");
      await evaluate("window.failReport=false;report.downloadPayrollPdf(fixture(2,true),lang).then(()=>window.pdfDone=true).catch(e=>window.pdfError=e.message);true");
      await wait("window.pdfDone||window.pdfError");
      assert.equal(await evaluate("window.pdfError"), undefined);
      await evaluate("report.downloadPayrollPayslipPdf({...slip(true),revision:9},lang)");
      const pendingSlip = path.join(output, `payslip-2026-11-1-r9-${language}.pdf`);
      await checkPayslipDownload(pendingSlip, language, true);
      await evaluate(`(async()=>{
        const s=slip();s.revision=10;
        s.entry={...s.entry,salary:'3000.00',food:'400.00',other:'200.00',days:[],calculationVersion:2,monthlySummary:{overtimeHours:10.25,absenceDays:1.5}};
        s.totals={overtimeMinutes:615,deductionMinutes:720,overtime:'192.19',deduction:'180.00',net:'3612.19',pending:0,ready:true};
        await report.downloadPayrollPayslipPdf(s,lang);
      })()`);
      await checkPayslipDownload(path.join(output, `payslip-2026-11-1-r10-${language}.pdf`), language, false, "3,612.19", "200.00");
      await fs.rename(pendingSlip, path.join(output, `verified-pending-payslip-${language}.pdf`));
      // A failed local asset must not produce a partial or image-only fallback.
      const failedFont = await evaluate(`(async()=>{
        const original=window.fetch;
        window.fetch=async(url,options)=>String(url).startsWith('/fonts/')?{ok:false}:original(url,options);
        try{await report.downloadPayrollPdf(fixture(1),lang);return false;}
        catch{return document.querySelectorAll('iframe[data-hr-payroll-report]').length===0;}
        finally{window.fetch=original;}
      })()`);
      assert.ok(failedFont, "font failure rejects and removes sensitive report frame");
      // Bulk payslips ZIP: cancel confirmation -> no request, confirm -> full ZIP with searchable individual PDFs, failure -> no partial ZIP.
      await evaluate("document.querySelector('.mp-supporting-tools').open=true;true");
      const activeMonth = await evaluate("document.querySelector('.mp-month').value");
      dialogAccept = false;
      const dialogsBefore = dialogMessages.length;
      const reqsBefore = await evaluate("window.requests.length");
      await evaluate("document.querySelector('[data-testid=\"payroll-export-payslips-zip\"]').click();true");
      await wait(`true`);
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(dialogMessages.length, dialogsBefore + 1, "bulk ZIP confirms scope and count before creation");
      const confirmMsg = dialogMessages[dialogMessages.length - 1];
      assert.ok(confirmMsg.includes(activeMonth) && confirmMsg.includes("2") && confirmMsg.includes("4"), "confirmation shows month, count, and revision");
      assert.equal(await evaluate("window.requests.length"), reqsBefore, "cancelling confirmation makes no server request");
      dialogAccept = true;
      await evaluate("window.failReport=true;document.querySelector('[data-testid=\"payroll-export-payslips-zip\"]').click();true");
      await wait("!!document.querySelector('[role=alert]')");
      assert.ok(await evaluate("document.querySelector('[role=alert]').textContent.includes(" + JSON.stringify(language === "en" ? "payroll permission" : "صلاحية مسير الرواتب") + ")"), "permission error shown for bulk ZIP");
      await evaluate("window.failReport=false;true");
      // Verify generation error aborts without downloading a partial ZIP.
      const bulkFailSafe = await evaluate(`(async()=>{
        const p=fixture(2);
        const batch={month:p.month,revision:p.revision,status:p.status,count:2,payslips:[
          {month:p.month,revision:p.revision,status:p.status,employee:p.employees[0],entry:p.entries[0],totals:p.totals[1]},
          {month:p.month,revision:p.revision,status:p.status,employee:{...p.employees[1],id:999},entry:p.entries[1],totals:p.totals[2]},
        ]};
        try{await report.downloadPayrollPayslipsZip(batch,lang);return false;}
        catch(e){return Boolean(e&&e.message)&&document.querySelectorAll('iframe[data-hr-payroll-payslip]').length===0;}
      })()`);
      assert.ok(bulkFailSafe, "mismatched batch entry fails loudly without partial ZIP");
      // Verify cancellation stops without downloading a ZIP.
      const bulkCancelled = await evaluate(`(async()=>{
        const p=fixture(2);
        const batch={month:p.month,revision:p.revision,status:p.status,count:2,payslips:[
          {month:p.month,revision:p.revision,status:p.status,employee:p.employees[0],entry:p.entries[0],totals:p.totals[1]},
          {month:p.month,revision:p.revision,status:p.status,employee:p.employees[1],entry:p.entries[1],totals:p.totals[2]},
        ]};
        let calls=0;
        const res=await report.downloadPayrollPayslipsZip(batch,lang,{isCancelled:()=>(++calls)>2});
        return res.downloaded===false&&res.count===0&&document.querySelectorAll('iframe[data-hr-payroll-payslip]').length===0;
      })()`);
      assert.ok(bulkCancelled, "cancelled bulk ZIP aborts cleanly without downloading");
      // Now run actual bulk ZIP download from UI and inspect the downloaded ZIP archive.
      await evaluate("window.saved={...fixture(2),revision:4};document.querySelector('[data-testid=\"payroll-export-payslips-zip\"]').click();true");
      const zipPath = path.join(output, `payslips-${activeMonth}-r4-${language}.zip`);
      for (let retry = 0; retry < 150; retry++) {
        try { const st = await fs.stat(zipPath); if (st.size > 2000) break; } catch {}
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await wait("![...document.querySelectorAll('[data-testid=\"payroll-export-payslips-zip\"]')][0].disabled");
      assert.ok(await evaluate("document.querySelector('.mp-alert.success')?.textContent?.includes('2')"), "success notice reports downloaded payslip count");
      const zip = await JSZip.loadAsync(await fs.readFile(zipPath));
      const zipEntries = Object.keys(zip.files).sort();
      assert.deepEqual(zipEntries, [
        `payslip-${activeMonth}-1-r4-${language}.pdf`,
        `payslip-${activeMonth}-2-r4-${language}.pdf`,
      ], "ZIP contains one PDF per saved employee");
      const slip1Path = path.join(temp, `zip-slip-1-${language}.pdf`);
      const slip2Path = path.join(temp, `zip-slip-2-${language}.pdf`);
      await fs.writeFile(slip1Path, await zip.files[zipEntries[0]].async("nodebuffer"));
      await fs.writeFile(slip2Path, await zip.files[zipEntries[1]].async("nodebuffer"));
      await checkPayslipDownload(slip1Path, language, activeMonth !== "2026-11");
      const slip2Text = execFileSync("pdftotext", ["-layout", slip2Path, "-"], { encoding: "utf8" }).replace(/[\u200e\u200f\u202a-\u202e]/g, "").normalize("NFKC");
      assert.ok(slip2Text.includes("Employee 002") && !slip2Text.includes("Employee 001") && slip2Text.includes("2,735.27 SAR"), "second ZIP payslip is isolated to employee 2");
      if (language === "ar") {
        await rowAction(0);
        await wait("!!document.querySelector('.mp-detail input[type=number]')");
        await evaluate(`(()=>{
          const input=document.querySelector('.mp-detail input[type=number]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'1234');
          input.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await wait("document.querySelector('.mp-detail input[type=number]').value==='1234'");
        await openRowMenu();
        assert.equal(await evaluate("document.querySelectorAll('[role=menuitem][data-disabled]').length"), 2, "draft disables payslips");
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape" });
        assert.ok(await evaluate("(()=>{const buttons=[...document.querySelectorAll('.mp-supporting-tools button')].filter(b=>/طباعة المسير|PDF/.test(b.textContent));return buttons.length===2&&buttons.every(b=>b.disabled)})()"), "unsaved edit disables both exports");
        assert.equal(await evaluate("document.querySelector('[data-testid=\"payroll-export-payslips-zip\"]').disabled"), true, "unsaved edit disables bulk payslips ZIP");
      }
      for (let retry = 0; retry < 100; retry++) {
        const files = (await fs.readdir(output)).filter(name => /^(payroll|مسير-الرواتب)-/.test(name) && name.endsWith(".pdf"));
        if (files.length >= (language === "ar" ? 1 : 2)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    const downloads = (await fs.readdir(output)).filter(name => /^(payroll|مسير-الرواتب|payslip)-/.test(name) && name.endsWith(".pdf"));
    assert.equal(downloads.filter(name => name.startsWith("payslip-")).length, 4, "Arabic/English daily and monthly-summary individual PDFs downloaded");
    assert.equal(downloads.filter(name => !name.startsWith("payslip-")).length, 2, "Arabic/English report PDF downloads");
    for (const file of downloads) {
      assert.ok((await fs.stat(path.join(output, file))).size > 2000);
      if (file.startsWith("payslip-")) await checkPayslipDownload(path.join(output, file), file.endsWith("-ar.pdf") ? "ar" : "en", false,
        file.includes("-r10-") ? "3,612.19" : "2,735.27", file.includes("-r10-") ? "200.00" : "125.25");
    }
    assert.ok(await evaluate("requests.every(url=>url.startsWith('/fonts/payroll/')||url==='/api/public-branding'||url.startsWith('/api/hr/'))"), "no external conversion or payroll uploads");
    assert.equal(await evaluate("document.querySelectorAll('iframe[data-hr-payroll-report],iframe[data-hr-payroll-payslip]').length"), 0, "sensitive export frames removed");
    console.log("PASS saved server data, permission failure, RTL/LTR, totals, escaping, draft rejection and PDF downloads");
  } finally {
    ws?.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise(resolve => chrome.once("exit", resolve));
      chrome.kill("SIGKILL"); await exited;
    }
    server?.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
