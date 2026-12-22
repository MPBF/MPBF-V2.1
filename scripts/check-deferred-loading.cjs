// Test the actual production chunks with a fixture-only HTTP server.
// No account credentials, application database access, or real business writes.
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { Workbook } = require("exceljs");
const { PNG } = require("pngjs");
const { collectInitialAssets, assertLoginAssets } = require("./lib/initial-load-budget.cjs");
const { makeReceiptFixture, checkReceiptPagination } = require("./lib/receipt-pagination.cjs");

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "deferred-loading-"));
  const root = path.resolve("dist/public");
  const fixtureLogo = new PNG({ width: 16, height: 16 });
  fixtureLogo.data.fill(120);
  const logoSrc = `data:image/png;base64,${PNG.sync.write(fixtureLogo).toString("base64")}`;
  const initialAssets = collectInitialAssets(root);
  const initialCss = (await Promise.all(initialAssets.filter(file => file.endsWith(".css"))
    .map(file => fs.readFile(path.join(root, file), "utf8")))).join("\n");
  assert.ok(!initialCss.includes(".order-status--new"), "Order table feature CSS must not enter the initial bundle");
  let language = "ar", signedIn = false, permissions = ["admin"], failChunk = false;
  let productionBinding, roleName = "Administrator", failAdminChunk = "";
  const filmRole = { id: 891, name: "Night team", name_ar: "فريق الليل",
    permissions: ["view_production", "view_film_dashboard"],
    production_role_binding: { mode: "operator", stages: ["film"] } };
  const assets = [], apiRequests = [], errors = [];
  const employee = { id: 42, username: "fixture", display_name: "Fixture Employee",
    display_name_ar: "موظف تجريبي", section_id: "S1", section_name: "Fixture Section" };
  const customer = { id: "CID010", name: "Fixture Customer", name_ar: "عميل تجريبي", phone: null, plate_drawer_code: null };
  const order = { id: 7, order_number: "ORD123", customer_id: customer.id, status: "waiting",
    notes: "", created_at: "2026-10-02T06:00:00Z", delivery_date: "2026-10-18", delivery_days: 16 };
  const product = { id: 11, customer_id: customer.id, category_id: "CAT01", item_id: "ITM01",
    size_caption: "40 × 50", width: "40", left_facing: null, right_facing: null,
    cutting_length_cm: 50, thickness: "10", universal_thickness: "25", raw_material: "HDPE", printing_cylinder: "100",
    punching: null, is_printed: false, front_print_colors: [], back_print_colors: [], notes: "",
    cliche_front_design: null, cliche_back_design: null, color: null,
    item: { name: "Fixture Item", name_ar: "صنف تجريبي" } };
  const publicPath = `/shared/orders/7/print?key=${"F".repeat(43)}`;
  const details = { order, customer, creator: null, sales_representative: null,
    production_orders: [{ id: 8, quantity_kg: "100.00", final_quantity_kg: "105.00", product }],
    totals: { requested_kg: "100.00", planned_kg: "105.00", production_order_count: 1, by_status: {} },
    actual_production: { available: false, message: "" }, public_print_path: publicPath };
  const serveInterface = process.argv.includes("--serve-interface");
  const liveLanguageAudit = process.argv.includes("--live-language");
  const forbiddenWrites = [], languageWrites = [];
  const interfaceAudit = serveInterface || process.argv.includes("--arabic-interface") || process.argv.includes("--interface-flows");
  const interfaceFixture = interfaceAudit
    ? require("./lib/arabic-interface-fixture.cjs")({ customer, product, order, employee })
    : null;
  const state = { orders: [], rolls: [], machines: [], queues: [], locations: [], inventory: [], movements: [], receipts: [] };
  let productionFailure = false;
  const mixingState = { materials: [], machines: [], latest_mixes: [], records: [], next_before: null, raw_vouchers: [] };
  const receiptFixture = { id: 1, voucher_number: "FP-Rec0001", created_at: "2026-10-11T06:00:00Z", created_by: 42, notes: null,
    items: [
      { production_order_id: 8, production_order_number: "JO0008", item_id: "ITM01", quantity_kg: "10.00",
        packing: { unit: "packet", quantity: "5", method: "unit_weight", unit_weight_kg: "2" } },
      { production_order_id: 9, production_order_number: "JO0009", item_id: "ITM02", quantity_kg: "10.00",
        packing: { unit: "piece", quantity: "2", method: "piece_weight", pieces_per_unit: 100, piece_weight_grams: "50" } },
      { production_order_id: 10, production_order_number: "JO0010", item_id: "ITM03", quantity_kg: "5.00" },
    ] };
  // Bundle into a disposable directory, never into the application's initial assets.
  await require("esbuild").build({ entryPoints: ["client/src/lib/receipt-print.ts"], bundle: true,
    platform: "node", format: "esm", outfile: path.join(temp, "receipt-print.mjs") });
  const { receiptPrintHtml } = await import(require("node:url").pathToFileURL(path.join(temp, "receipt-print.mjs")).href);
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://fixture.test");
      if (serveInterface && url.pathname === "/__fixture/actor") {
        language = url.searchParams.get("language") === "en" ? "en" : "ar";
        permissions = url.searchParams.has("permissions") ? url.searchParams.get("permissions").split(",") : ["admin"];
        signedIn = url.searchParams.get("signedIn") !== "false";
        response.writeHead(303, { Location: "/customers" }); response.end(); return;
      }
      if (url.pathname === "/fixture-receipt") {
        response.writeHead(200, { "Content-Type": "text/html" });
        const lang = (url.searchParams.get("language") ?? url.searchParams.get("lang")) === "ar" ? "ar" : "en";
        const receipt = url.searchParams.has("lines")
          ? makeReceiptFixture(Number(url.searchParams.get("lines")), lang) : receiptFixture;
        response.end(receiptPrintHtml(receipt, lang)); return;
      }
      if (url.pathname.startsWith("/api/")) {
        apiRequests.push(url.pathname);
        if (liveLanguageAudit) {
          if (url.pathname === "/api/me/language" && request.method === "PUT") {
            let raw = "";
            for await (const chunk of request) raw += chunk;
            language = JSON.parse(raw).preferred_language;
            assert.ok(["ar", "en"].includes(language));
            languageWrites.push(language);
            response.writeHead(200, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ preferred_language: language })); return;
          }
          // Reject before any other fixture handler can simulate a business write.
          if (request.method !== "GET") {
            forbiddenWrites.push(`${request.method} ${url.pathname}`);
            response.writeHead(405, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ message: "Business writes forbidden" })); return;
          }
          const result = require("./lib/live-language-fixture.cjs")({ url, customer, product, employee, order });
          if (result !== undefined) {
            response.writeHead(200, { "Content-Type": "application/json" });
            response.end(JSON.stringify(result)); return;
          }
        }
        if (interfaceFixture) {
          let raw = "";
          for await (const chunk of request) raw += chunk;
          const result = interfaceFixture.respond(url, request.method, raw ? JSON.parse(raw) : null);
          if (result) {
            response.writeHead(result.status ?? 200, { "Content-Type": "application/json" });
            response.end(JSON.stringify(result.data)); return;
          }
        }
        assert.equal(request.method, "GET", "No business writes permitted in this fixture");
        let data = [], status = 200;
        if (url.pathname === "/api/me") {
          status = signedIn ? 200 : 401;
          data = signedIn ? { user: { ...employee, preferred_language: language, permissions,
            role_name: roleName, production_role_binding: productionBinding } } : { message: "Sign in required" };
        } else if (url.pathname === "/api/public-branding") data = { companyNameAr: "مصنع تجريبي", companyNameEn: "Fixture Factory", logoSrc, defaultLanguage: language };
        else if (url.pathname === "/api/dashboard") data = process.argv.includes("--dashboard-products")
          ? { customers: 422, customer_products: 12345, orders: 22, production_orders: 33, machines: 44, users: 55 } : {};
        else if (url.pathname === "/api/notifications/internal/unread-count") data = { count: 0 };
        else if (url.pathname === "/api/users") data = [employee];
        else if (url.pathname === "/api/company-profile") data = { name: "Fixture Factory", name_ar: "مصنع تجريبي", default_language: language, working_hours_per_day: 8 };
        else if (url.pathname === "/api/system-settings") data = [{ id: 1, setting_key: "factory_timezone", setting_value: "Asia/Riyadh" }];
        else if (url.pathname === "/api/roles") data = [filmRole];
        else if (url.pathname === "/api/hr/data") data = { shifts: [], users: [employee], history: [] };
        else if (url.pathname === "/api/hr/attendance-summary") data = { rows: [{ ...employee, workedMinutes: 480,
          daysWorked: 1, absentDays: 2, overtimeMinutes: 30, incompleteDays: 3 }] };
        else if (url.pathname === "/api/hr/self-service-admin") data = { requests: [], users: [employee] };
        else if (url.pathname === "/api/production/state") data = state;
        else if (url.pathname === "/api/production/mixing") data = mixingState;
        else if (url.pathname === "/api/production/monitoring/summary") data = {
          activated_at: "2026-10-01T06:00:00Z", machines: [], production_machines: [],
        };
        else if (url.pathname.startsWith("/api/production/monitoring/")) data = { records: [], next: null };
        else if (url.pathname === "/api/production/delivery-stock") data = { records:[{
          id:1,production_order_id:1,customer_product_id:product.id,item_id:product.item_id,
          production_order_number:"PO-FIXTURE",quantity_kg:"100",received_kg:"100",delivered_kg:"0",
          customer_id:customer.id,order_number:order.order_number,production_complete:true,
          product:{...product,customer_name:customer.name,customer_name_ar:customer.name_ar},
        }],next:null};
        else if (url.pathname === "/api/production/deliveries") data={records:[],next:null};
        else if (url.pathname === "/api/data-transfer/schema") data={
          ready:true,version:"fixture-version",environment:"Development",limits:{bytes:5242880,rows:2000,retentionDays:30},
          tables:[{name:"customers",labelAr:"العملاء",labelEn:"Customers",group:"catalogue",approved:true,
            exportable:true,importable:true,reasonAr:"",reasonEn:"",keys:[["id"]],relations:[],
            columns:[{name:"id",labelAr:"المعرّف",labelEn:"ID",type:"character varying",nullable:false,default:null,
              generated:false,writable:true,maxLength:20,precision:null,scale:null},
              {name:"name",labelAr:"الاسم",labelEn:"Name",type:"character varying",nullable:false,default:null,
              generated:false,writable:true,maxLength:200,precision:null,scale:null}]},
            ...["customer_products","users","roles","discovered_business"].map(name=>({
              name,labelAr:({customer_products:"منتجات العملاء",users:"المستخدمون",roles:"الأدوار",discovered_business:"بيانات أخرى"})[name],
              labelEn:({customer_products:"Customer products",users:"Users",roles:"Roles",discovered_business:"Other data"})[name],
              group:["users","roles"].includes(name)?"accounts":"catalogue",
              approved:true,exportable:true,importable:true,reasonAr:"",reasonEn:"",keys:[["id"]],
              relations:name==="customer_products"?[{columns:["hidden_customer_column"],table:"customers",targets:["hidden_target_column"]}]:[],
              columns:[{name:"id",labelAr:"المعرّف",labelEn:"ID",type:"integer",nullable:false,default:"nextval('fixture_seq')",
                generated:true,writable:true,maxLength:null,precision:32,scale:0}],
            }))]};
        else if (url.pathname.startsWith("/api/production/history/")) data = {
          records: url.pathname.endsWith("/inventory") ? [{
            id: 1, production_order_number: "PO-FIXTURE", quantity_kg: "100",
            location_name: "Fixture Location", location_name_ar: "موقع تجريبي", product,
            unit_balances: [{ id: 1, unit: "carton", method: "unit_weight", unit_quantity: "20",
              unit_weight_kg: "5", quantity_kg: "100" }],
          }] : [], next: null,
        };
        else if (url.pathname === "/api/customers") data = [customer];
        else if (url.pathname === "/api/customer-products") data = [product];
        else if (url.pathname === "/api/orders/next-number") data = { order_number: "O0001" };
        else if (url.pathname === "/api/orders") data = [{ ...order, production_orders_summary: [] }];
        else if (url.pathname === "/api/orders/7/details" || url.pathname === "/api/public/orders/7/print") data = details;
        else if (url.pathname === "/api/orders/7/print-link") data = { path: publicPath };
        else if (url.pathname === "/api/self/attendance") data = {
          events: [], status: "out", month: "2026-10", daysPresent: 0, activeShift: null,
          withinShiftWindow: false, serverNow: "2026-10-09T06:00:00Z",
          workedSeconds: 0, sessionStartedAt: null, actionTimes: {},
        };
        if (productionFailure && /^\/api\/production\/(?:mixing|monitoring)/.test(url.pathname)) {
          status = 503;
          // Deliberately omit message_en: Arabic backend errors must not leak.
          data = { message: "تعذر تحميل بيانات الاختبار" };
        }
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(data));
        return;
      }
      const file = /^\/(?:assets|fonts)\//.test(url.pathname) ? path.join(root, url.pathname) : path.join(root, "index.html");
      assert.ok(file.startsWith(root + path.sep));
      if (url.pathname.startsWith("/assets/")) {
        assets.push(url.pathname);
        if (failChunk && /HumanResources-.*\.js$/.test(url.pathname)) {
          response.writeHead(503); response.end("Fixture chunk failure"); return;
        }
        if (failAdminChunk && url.pathname.includes(`/${failAdminChunk}-`) && url.pathname.endsWith(".js")) {
          response.writeHead(503); response.end("Fixture admin chunk failure"); return;
        }
        // Make the loading state observable on first navigation.
        if (/(?:HumanResources|UsersAdmin|RolesAdmin|SettingsAdmin)-.*\.js$/.test(url.pathname)) await new Promise(resolve => setTimeout(resolve, 350));
      }
      const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".woff2") ? "font/woff2" : "text/html";
      const body = await fs.readFile(file);
      response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
      response.end(body);
    } catch (error) {
      errors.push(error.message);
      response.writeHead(500); response.end("Fixture failure");
    }
  });
  let chrome, ws, session, serial = 0, checks = 0;
  const pending = new Map();
  const check = (name, actual, expected = true) => {
    assert.deepEqual(actual, expected, name); console.log(`PASS ${name}`); checks++;
  };
  try {
    if (serveInterface) {
      signedIn = true;
      await new Promise(resolve => server.listen(6001, "0.0.0.0", resolve));
      console.log("Isolated interface fixture ready on port 6001; no application database or providers connected.");
      await new Promise(() => {});
      return;
    }
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    chrome = spawn(process.env.CHROMIUM_PATH || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${temp}/profile`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe"] });
    const address = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 20000);
      chrome.stderr.on("data", chunk => {
        output += chunk; const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chrome.on("error", reject);
    });
    ws = new WebSocket(address);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const send = (method, params = {}, sessionId = session) => new Promise((resolve, reject) => {
      const id = ++serial; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const nativeDialogs = [];
    ws.on("message", raw => {
      const event = JSON.parse(String(raw));
      if (event.id) {
        const entry = pending.get(event.id);
        if (entry) { pending.delete(event.id); event.error ? entry.reject(Error(event.error.message)) : entry.resolve(event.result); }
      } else if (event.method === "Page.javascriptDialogOpening") nativeDialogs.push(event.params);
      else if (event.method === "Runtime.exceptionThrown") errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
    });
    const target = await send("Target.createTarget", { url: "about:blank" }, null);
    session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
    await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
    await send("Network.setCacheDisabled", { cacheDisabled: true });
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: temp }, null);
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const wait = async (expression, timeout = 15000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        // A navigation may briefly expose a document with no body.
        if (await evaluate(`!!document.body && (${expression})`)) return;
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      const page = await evaluate("({path:location.pathname,text:document.body?.innerText.slice(0,1200)??''})");
      throw Error(`Timed out: ${expression}\n${JSON.stringify({ page, errors, apiRequests: apiRequests.slice(-10) })}`);
    };
    const loadingText = async selector => {
      // Capture text in the same evaluation that observes the transient loader.
      // A later CDP call can run after the chunk has replaced that DOM node.
      await wait(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});
        if(!node)return false;window.__observedLoadingText=node.textContent;return true})()`);
      return evaluate("window.__observedLoadingText");
    };
    const open = async route => { assets.length = 0; await send("Page.navigate", { url: origin + route }); };
    if (process.argv.includes("--dashboard-products")) {
      signedIn = true;
      permissions = ["admin"];
      for (const lang of ["ar", "en"]) {
        language = lang;
        for (const width of [390, 768, 1440]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 481 });
          await open("/");
          await wait("document.querySelectorAll('.stats .stat').length===6&&document.querySelectorAll('.stats .stat')[1].querySelector('strong').textContent==='12,345'");
          const cards = await evaluate("[...document.querySelectorAll('.stats .stat')].map(card=>({label:card.querySelector('label').textContent,count:card.querySelector('strong').textContent,description:card.querySelector('small').textContent}))");
          check(`${lang} ${width} products follow customers`, cards.slice(0,2).map(card=>card.label), lang==="ar"?["العملاء","المنتجات"]:["Customers","Products"]);
          check(`${lang} ${width} total counts customer product records`, cards[1].count, "12,345");
          check(`${lang} ${width} product description`, cards[1].description, lang==="ar"?"سجلات منتجات العملاء":"Customer product records");
          check(`${lang} ${width} fits screen`, await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"), true);
          check(`${lang} ${width} responsive columns`, await evaluate("getComputedStyle(document.querySelector('.stats')).gridTemplateColumns.split(' ').length"), width===390?2:width===768?3:6);
          await fs.writeFile(path.join(temp,`dashboard-${lang}-${width}.jpg`),Buffer.from((await send("Page.captureScreenshot",{format:"jpeg",quality:70})).data,"base64"));
        }
      }
      check("Dashboard has no browser exceptions", errors, []);
      console.log(`Verified ${checks} dashboard product checks; screenshots: ${temp}`);
      return;
    }
    if (liveLanguageAudit) {
      signedIn = true;
      await require("./lib/live-language-browser.cjs")({
        open, wait, evaluate, send, check,
        setLanguage: value => { language = value; },
      });
      check("Live language: no business submissions", forbiddenWrites, []);
      check("Live language: both switch directions exercised", [...new Set(languageWrites)].sort(), ["ar", "en"]);
      check("Live language: no fixture or browser errors", errors, []);
      console.log(`Verified ${checks} live-language checks using isolated data only.`);
      return;
    }
    if (interfaceAudit) {
      signedIn = true;
      await require("./lib/arabic-interface-browser.cjs")({
        open, wait, evaluate, send, check, fixture: interfaceFixture, errors, apiRequests, nativeDialogs,
        setActor: (actor = {}) => {
          language = actor.language ?? "ar"; permissions = actor.permissions ?? ["admin"];
          signedIn = actor.signedIn ?? true; productionBinding = actor.productionBinding;
        },
      });
      check("No interface fixture runtime errors", errors, []);
      console.log(`Verified ${checks} Arabic interface checks using isolated data only.`);
      return;
    }
    if (process.argv.includes("--theme-colors")) {
      signedIn = true;
      permissions = ["admin"];
      for (const lang of ["ar", "en"]) {
        language = lang;
        await require("./lib/theme-color-browser.cjs")({ language: lang, open, wait, evaluate, send, check });
      }
      check("No theme fixture browser errors", errors, []);
      console.log(`Verified ${checks} responsive theme checks using isolated data only.`);
      return;
    }
    await checkReceiptPagination({ temp, open, wait, evaluate, send });
    const click = async selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const adminChunks = /(?:UsersAdmin|RolesAdmin|SettingsAdmin|DataTransferAdmin)-.*\.js$/;
    const deferred = /(?:UsersAdmin|RolesAdmin|SettingsAdmin|DataTransferAdmin|HumanResources|UserDashboard|ProductionPage|OrderPrintPage|OrderCreateModal|CustomerProductModal|CustomerModal|ProductionOrderModal|OrderDetailsModal|OrderWorkspaceControls|exceljs|jspdf|html2canvas)[-.]/;
    const download = async extension => {
      for (let attempt = 0; attempt < 400; attempt++) {
        const file = (await fs.readdir(temp)).find(name => name.endsWith(extension) && !name.endsWith("-order.pdf"));
        if (file) return path.join(temp, file);
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      throw Error(`Missing ${extension} download\n${JSON.stringify({
        errors, pageErrors: await evaluate("[...document.querySelectorAll('.error')].map(e=>e.textContent)"),
        assets: assets.slice(-12), files: await fs.readdir(temp),
      })}`);
    };
    for (const lang of ["ar", "en"]) {
      language = lang; signedIn = false;
      await open("/"); await wait("!!document.querySelector('.login-redesign input')");
      // Observe idle time too: a late prefetch must not escape the login check.
      await new Promise(resolve => setTimeout(resolve, 1500));
      const loginAssets = assertLoginAssets(root, assets, initialAssets);
      console.log(`${lang} login network: ${loginAssets.join(", ")}`);
      check(`${lang} login network matches budgeted initial assets`, loginAssets.length, initialAssets.length);
      check(`${lang} login has no page, modal, Excel or PDF chunks`, assets.filter(value => deferred.test(value)), []);
      check(`${lang} document direction`, await evaluate("document.documentElement.dir"), lang === "ar" ? "rtl" : "ltr");
      signedIn = true;
      await open("/customers"); await wait("!!document.querySelector('a[href=\"/hr\"]')");
      check(`${lang} customer navigation does not load administration`, assets.filter(value => adminChunks.test(value)), []);
      await click('a[href="/hr"]');
      check(`${lang} translated loading state`, await loadingText('[role="status"][aria-busy="true"]'), lang === "ar" ? "جارٍ التحميل…" : "Loading…");
      await wait("!!document.querySelector('.hr-tabs')");
      check(`${lang} HR chunk requested on navigation`, assets.some(value => /HumanResources-.*\.js/.test(value)));
      await click('.hr-tabs button:nth-child(3)'); await wait("document.querySelectorAll('.hr-report-sheet tbody tr').length===1");
      check(`${lang} report does not preload export engines`, assets.filter(value => /(?:exceljs|jspdf|html2canvas)/.test(value)), []);
      await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Excel').click()");
      const excel = await download(".xlsx");
      const workbook = new Workbook();
      await workbook.xlsx.readFile(excel);
      const sheet = workbook.worksheets[0];
      const rows = [sheet.getRow(6).values.slice(1), sheet.getRow(7).values.slice(1)];
      check(`${lang} Excel retains factory names and logo`, [sheet.getCell("B1").value, sheet.getCell("B2").value, sheet.getImages().length],
        ["مصنع تجريبي", "Fixture Factory", 1]);
      check(`${lang} Excel has all seven columns`, rows[0].length, 7);
      check(`${lang} Excel names and attendance values`, rows[1], [
        "موظف تجريبي\nFixture Employee", "Fixture Section", lang === "ar" ? "8 س 00 د" : "8 h 00 min", 1, 2, 3, lang === "ar" ? "0 س 30 د" : "0 h 30 min",
      ]);
      check(`${lang} Excel headers localized`, rows[0][0], lang === "ar" ? "اسم المستخدم" : "Username");
      await fs.unlink(excel);
      check(`${lang} Excel engine now requested`, assets.some(value => /exceljs[.-]/.test(value)));
      check(`${lang} Excel does not load PDF engines`, assets.some(value => /(?:jspdf|html2canvas)/.test(value)), false);
      await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='PDF').click()");
      const pdf = await download(".pdf");
      check(`${lang} PDF download valid`, (await fs.readFile(pdf)).subarray(0, 5).toString(), "%PDF-");
      const info = execFileSync("pdfinfo", [pdf], { encoding: "utf8" });
      check(`${lang} PDF uses landscape A4`, /841\.89 x 595\.28/.test(info));
      await fs.unlink(pdf);
      check(`${lang} PDF engines requested`, ["jspdf", "html2canvas"].every(name => assets.some(value => value.includes(name))));
      // Observe the current iframe-based print handoff, not the retired popup.
      // Override only native printing in this disposable fixture browser.
      await evaluate(`window.printFixture=null;window.fixturePrinted=false;
        window.printObserver=new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes){
          if(node instanceof HTMLIFrameElement)node.addEventListener('load',()=>{
            node.contentWindow.focus=()=>{};
            node.contentWindow.print=()=>{window.printFixture=node.contentDocument.documentElement.outerHTML;
              window.fixturePrinted=true;window.printObserver.disconnect();};
          },{once:true});
        }});window.printObserver.observe(document.body,{childList:true});`);
      await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===" + JSON.stringify(lang === "ar" ? "طباعة الكل" : "Print all") + ").click()");
      await wait("!!window.printFixture && !!window.fixturePrinted");
      check(`${lang} attendance print contains employee and direction`, await evaluate(`window.printFixture.includes("Fixture Employee") && window.printFixture.includes('dir="${lang === "ar" ? "rtl" : "ltr"}"')`));
      await click('a[href="/orders"]'); await wait("!!document.querySelector('.order-workspace')");
      check(`${lang} orders navigation loads controls on demand`, assets.some(value => /OrderWorkspaceControls-.*\.js/.test(value)));
      await wait("!!document.querySelector('table .order-status--new')");
      check(`${lang} order CSS requested on navigation`, assets.some(value => /OrderWorkspaceControls-.*\.css/.test(value)));
      check(`${lang} order status retains its color`, await evaluate("getComputedStyle(document.querySelector('table .order-status--new')).backgroundColor"), "rgb(225, 242, 232)");
      check(`${lang} order table retains separate rows`, await evaluate("getComputedStyle(document.querySelector('table:has(.order-number-column)')).borderSpacing"), "0px 8px");
      permissions = ["view_orders"];
      await open("/orders"); await wait("!!document.querySelector('table .order-status--new')");
      check(`${lang} fresh read-only order list loads feature CSS`, await evaluate("getComputedStyle(document.querySelector('table .order-actions')).display"), "grid");
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      check(`${lang} mobile order cards remain visible`, await evaluate("getComputedStyle(document.querySelector('.mobile-cards')).display"), "grid");
      check(`${lang} mobile status retains sizing`, await evaluate("getComputedStyle(document.querySelector('.mobile-cards .order-status')).minHeight"), "28px");
      check(`${lang} mobile order rows retain two action lines`, await evaluate("getComputedStyle(document.querySelector('.mobile-cards .order-actions')).gridTemplateRows.split(' ').length"), 2);
      await send("Emulation.clearDeviceMetricsOverride");
      permissions = ["admin"];
      await open("/planning"); await wait("!!document.querySelector('.planning-page .prod-grid')");
      check(`${lang} planning layout and navigation render`, await evaluate("getComputedStyle(document.querySelector('.planning-header')).display === 'flex' && !!document.querySelector('.planning-nav a[aria-current=\"page\"]')"));
      await click('a[href="/warehouse"]'); await wait("!!document.querySelector('.warehouse-hall-section')");
      check(`${lang} warehouse hall navigation renders`, await evaluate("!!document.querySelector('.prod-view-nav a[aria-current=\"page\"]')"));
      await click('.prod-view-nav a[href="/warehouse/finished-inventory"]');
      await wait("!!document.querySelector('.finished-inventory-page .warehouse-order-card')");
      check(`${lang} finished inventory matches hall cards and styles`, await evaluate("getComputedStyle(document.querySelector('.finished-inventory-page .warehouse-order-card')).display !== 'inline' && document.querySelector('.finished-inventory-page .warehouse-order-card').textContent.includes('PO-FIXTURE')"));
      check(`${lang} stock keeps kg metrics and drops legacy unit counts`, await evaluate("document.querySelector('.finished-inventory-page .warehouse-order-metrics').textContent.includes('100')&&!document.querySelector('.warehouse-balance-spec')"));
      const originalViewport=await evaluate("({width:innerWidth,height:innerHeight})");
      for(const [width,columns] of [[390,1],[768,3],[1280,6]]){
        await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<481});
        check(`${lang} ${width}px stock cards fit with ${columns} columns`,
          await evaluate(`(()=>{
            const grid=document.querySelector('.finished-inventory-page .warehouse-hall-grid');
            return grid&&getComputedStyle(grid).gridTemplateColumns.split(' ').length===${columns}&&
              grid.getBoundingClientRect().right<=innerWidth+1;
          })()`));
      }
      await send("Emulation.setDeviceMetricsOverride",{...originalViewport,deviceScaleFactor:1,mobile:false});
      await click(".finished-inventory-page .warehouse-order-select input");
      await wait("!document.querySelector('.finished-inventory-selection .prod-btn').disabled");
      await click(".finished-inventory-selection .prod-btn");
      await wait("!!document.querySelector('.finished-delivery-dialog[role=dialog]')");
      check(`${lang} delivery voucher binds recipient to the selected customer's order`,
        await evaluate("document.querySelector('.finished-delivery-recipient strong').textContent.includes('Fixture Customer') || document.querySelector('.finished-delivery-recipient strong').textContent.includes('عميل تجريبي')"));
      check(`${lang} no voucher number or print exists until saved`,
        await evaluate("!document.querySelector('.finished-delivery-dialog .finished-delivery-saved')&&!document.querySelector('.finished-delivery-dialog .finished-delivery-header-actions .prod-btn')"));
      await click(".finished-delivery-dialog .finished-delivery-close");
      check(`${lang} closing the unsaved voucher does not create stock writes`,
        await evaluate("!document.querySelector('.finished-delivery-dialog')"));
      check(`${lang} planning and warehouse show no loading error`, await evaluate("document.querySelectorAll('.prod-error').length"), 0);
      await open("/production/film"); await wait("!!document.querySelector('.production-app')");
      check(`${lang} production page chunk loads`, assets.some(value => /ProductionPage-.*\.js/.test(value)));
      await open("/orders/7/print"); await wait("!!document.querySelector('.opp-sheet')");
      check(`${lang} private print chunk loads`, assets.some(value => /OrderPrintPage-.*\.js/.test(value)));
      await evaluate("window.print=()=>window.printCalled=true");
      await click(".opp-print-action"); await wait("window.printCalled===true");
      const printed = await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
      const printedFile = path.join(temp, `${lang}-order.pdf`);
      await fs.writeFile(printedFile, Buffer.from(printed.data, "base64"));
      const text = execFileSync("pdftotext", ["-layout", printedFile, "-"], { encoding: "utf8" });
      check(`${lang} printed order preserves identifier and planned quantity`, text.includes("ORD123") && text.includes("105"));
      signedIn = false;
      const beforePublic = apiRequests.length;
      await open(publicPath); await wait("!!document.querySelector('.opp-sheet')");
      check(`${lang} public print does not request authentication`, apiRequests.slice(beforePublic).includes("/api/me"), false);
      check(`${lang} public print requests only its scoped endpoint`, apiRequests.slice(beforePublic).includes("/api/public/orders/7/print"));
      signedIn = true; permissions = ["view_orders"];
      await open("/orders/7/print"); await wait("!!document.querySelector('.opp-sheet')");
      check(`${lang} read-only user can still print`, await evaluate("!!document.querySelector('.opp-print-action')"));
      permissions = [];
      await open("/orders/7/print"); await wait("!!document.querySelector('[role=\"alert\"]')");
      check(`${lang} forbidden print never loads print chunk`, assets.some(value => /OrderPrintPage-.*\.js/.test(value)), false);
      permissions = ["admin"];
      await open("/my-dashboard"); await wait("!!document.querySelector('.self-page') && !document.querySelector('.self-alert-error')");
      check(`${lang} personal dashboard loads on demand`, assets.some(value => /UserDashboard-.*\.js/.test(value)));
      await open("/customers"); await wait("!!document.querySelector('.page-heading .btn-primary')");
      check(`${lang} customer editor not loaded by list`, assets.some(value => /CustomerModal-.*\.js/.test(value)), false);
      await click(".page-heading .btn-primary"); await wait("!!document.querySelector('.customer-modal')");
      check(`${lang} customer editor loaded by create action`, assets.some(value => /CustomerModal-.*\.js/.test(value)));
      await open("/admin");
      const usersLoadingText = await loadingText('#admin-panel-users [role="status"][aria-busy="true"]');
      check(`${lang} admin tabs stay visible while users load`, await evaluate("document.querySelector('#admin-tab-users').getAttribute('aria-selected')"), "true");
      check(`${lang} users translated loading state`, usersLoadingText, lang === "ar" ? "جارٍ التحميل…" : "Loading…");
      await wait("document.querySelectorAll('.users-table tbody tr').length===1");
      check(`${lang} admin initially loads only the users tab`, assets.filter(value => adminChunks.test(value)).map(value => value.match(/(UsersAdmin|RolesAdmin|SettingsAdmin)-/)[1]), ["UsersAdmin"]);
      check(`${lang} users list retains fixture identity`, await evaluate("document.querySelector('.users-table').textContent.includes('Fixture Employee')"));
      await click("#admin-tab-data-transfer");
      await wait("!!document.querySelector('.transfer-page .transfer-statusline')");
      check(`${lang} data tool is deferred until administrator opens it`,assets.some(value=>/DataTransferAdmin-.*\.js$/.test(value)));
      check(`${lang} transfer shows connected environment and discovered catalogue`,
        await evaluate("document.querySelector('.transfer-page').textContent.includes('Development')&&document.querySelector('.transfer-page').textContent.includes('customers')"));
      check(`${lang} table catalogue hides column details including relationship column names`,
        await evaluate("document.querySelectorAll('.transfer-table-card .transfer-column').length===0&&![...document.querySelectorAll('.transfer-table-card')].some(card=>/hidden_customer_column|hidden_target_column/.test(card.textContent))"));
      check(`${lang} catalogue includes products, users, roles and other business tables`,
        await evaluate('["customer_products","users","roles","discovered_business"].every(name=>[...document.querySelectorAll(".transfer-table-card small.mono")].some(label=>label.textContent===name))'));
      for(const width of [390,768,1280]){
        await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<481});
        check(`${lang} ${width}px transfer controls stay within viewport`,
          await evaluate("document.querySelector('.transfer-page').getBoundingClientRect().right<=innerWidth+1"));
      }
      await send("Emulation.setDeviceMetricsOverride",{...originalViewport,deviceScaleFactor:1,mobile:false});
      await click("#admin-tab-users");await wait("document.querySelectorAll('.users-table tbody tr').length===1");
      await click("#admin-panel-users .page-heading button"); await wait("!!document.querySelector('#user-role option[value=\"891\"]')");
      check(`${lang} user create dialog retains password requirement`, await evaluate("document.querySelector('input[type=password][autocomplete=new-password]').required"));
      check(`${lang} user dialog does not preload the roles editor`, assets.some(value => /RolesAdmin-.*\.js$/.test(value)), false);
      await click('button[aria-label=' + JSON.stringify(lang === "ar" ? "إغلاق حوار المستخدم" : "Close user dialog") + ']');
      await click("#admin-tab-roles"); await wait("!!document.querySelector('#admin-panel-roles [role=\"status\"][aria-busy=\"true\"]')");
      check(`${lang} role tab retains navigation during loading`, await evaluate("document.querySelector('#admin-tab-roles').getAttribute('aria-selected')"), "true");
      await wait("!!document.querySelector('.role-card button')");
      check(`${lang} roles chunk loaded by tab click`, assets.some(value => /RolesAdmin-.*\.js$/.test(value)));
      check(`${lang} roles tab does not preload settings`, assets.some(value => /SettingsAdmin-.*\.js$/.test(value)), false);
      await click(".role-card button"); await wait("!!document.querySelector('#production-role-mode')");
      check(`${lang} renamed role editor retains operator binding`, await evaluate("document.querySelector('#production-role-mode').value"), "operator");
      check(`${lang} role editor shows selected stages without adding write grants`,
        await evaluate("[...document.querySelectorAll('fieldset input')].map(input=>input.checked)"), [true, false, false]);
      check(`${lang} role binding fieldset is translated`,
        await evaluate("document.querySelector('fieldset legend').textContent"), lang === "ar" ? "تخصيص لوحة الإنتاج للدور" : "Role production navigation");
      check(`${lang} role binding stage labels are translated`,
        await evaluate("[...document.querySelectorAll('fieldset .permission span')].map(span=>span.textContent)"),
        lang === "ar" ? ["الفيلم", "الطباعة", "القص"] : ["Film", "Printing", "Cutting"]);
      await click("fieldset .permission:nth-child(3) input");
      check(`${lang} editor supports multiple stages`, await evaluate("[...document.querySelectorAll('fieldset input')].map(input=>input.checked)"), [true, false, true]);
      await click(".role-modal footer button[type=button]");
      check(`${lang} cancelling never changes stored role binding`, filmRole.production_role_binding.stages, ["film"]);
      await click("#admin-tab-settings");
      check(`${lang} settings translated loading state`, await loadingText('#admin-panel-settings [role="status"][aria-busy="true"]'), lang === "ar" ? "جارٍ التحميل…" : "Loading…");
      await wait("document.querySelector('#profile-name')?.value==='Fixture Factory'");
      check(`${lang} settings chunk loaded by tab click`, assets.some(value => /SettingsAdmin-.*\.js$/.test(value)));
      check(`${lang} settings retain profile and operation values`, await evaluate("[document.querySelector('#default-language').value, document.querySelector('#factory-timezone').value, document.querySelector('#work-hours-day').value]"), [lang, "Asia/Riyadh", "8"]);
      check(`${lang} settings field is translated`, await evaluate("document.querySelector('label[for=profile-name]').textContent"), lang === "ar" ? "اسم الشركة بالإنجليزية" : "Company name in English");
      await click("#admin-tab-users"); await wait("document.querySelectorAll('.users-table tbody tr').length===1");
      check(`${lang} returning to users retains selection`, await evaluate("document.querySelector('#admin-tab-users').getAttribute('aria-selected')"), "true");
      permissions = ["manage_roles"];
      await open("/admin"); await wait("!!document.querySelector('.role-card button')");
      check(`${lang} role-only account sees only its tab`, await evaluate("[...document.querySelectorAll('.admin-tabs button')].map(button=>button.id)"), ["admin-tab-roles"]);
      check(`${lang} role-only account loads only its permitted editor`, assets.filter(value => adminChunks.test(value)).map(value => value.match(/(UsersAdmin|RolesAdmin|SettingsAdmin)-/)[1]), ["RolesAdmin"]);
      check(`${lang} role-only account cannot delete roles`, await evaluate("!!document.querySelector('.role-card button[title=" + JSON.stringify(lang === "ar" ? "حذف" : "Delete") + "]')"), false);
      await click(".role-card button"); await wait("!!document.querySelector('.role-modal')");
      check(`${lang} role-only account cannot grant admin`, await evaluate("document.querySelector('.permission-groups .permission input').disabled"));
      await click(".role-modal footer button[type=button]");
      permissions = ["manage_settings"];
      await open("/admin"); await wait("document.querySelector('#profile-name')?.value==='Fixture Factory'");
      check(`${lang} settings-only account sees only settings`, await evaluate("[...document.querySelectorAll('.admin-tabs button')].map(button=>button.id)"), ["admin-tab-settings"]);
      check(`${lang} settings-only account loads only settings`, assets.filter(value => adminChunks.test(value)).map(value => value.match(/(UsersAdmin|RolesAdmin|SettingsAdmin)-/)[1]), ["SettingsAdmin"]);
      permissions = ["manage_users"];
      await open("/admin"); await wait("document.querySelectorAll('.users-table tbody tr').length===1");
      check(`${lang} user-only account sees only users`, await evaluate("[...document.querySelectorAll('.admin-tabs button')].map(button=>button.id)"), ["admin-tab-users"]);
      check(`${lang} user-only account loads only users`, assets.filter(value => adminChunks.test(value)).map(value => value.match(/(UsersAdmin|RolesAdmin|SettingsAdmin)-/)[1]), ["UsersAdmin"]);
      check(`${lang} user-only account cannot delete users`, await evaluate("!!document.querySelector('.users-table button[title=" + JSON.stringify(lang === "ar" ? "حذف" : "Delete") + "]')"), false);
      permissions = [...filmRole.permissions]; productionBinding = filmRole.production_role_binding; roleName = filmRole.name;
      await open("/production"); await wait("!!document.querySelector('.prod-view-nav')");
      check(`${lang} renamed operator lands on Film`, await evaluate("location.pathname"), "/production/film");
      check(`${lang} renamed operator has only Film tab`, await evaluate("[...document.querySelectorAll('.prod-view-nav a')].map(a=>a.getAttribute('href'))"), ["/production/film"]);
      permissions = ["view_production"];
      const beforeRevocation = apiRequests.length;
      await open("/production/film"); await wait("!!document.querySelector('.production-app .prod-empty')");
      check(`${lang} revocation removes every production tab`, await evaluate("document.querySelectorAll('.prod-view-nav a').length"), 0);
      check(`${lang} revoked Film route never requests production data`, apiRequests.slice(beforeRevocation).includes("/api/production/state"), false);
      if (lang === "ar") {
        permissions = ["admin"]; productionBinding = undefined;
        const body = () => evaluate("document.body.innerText");
        await open("/production/mixing");
        await wait("!!document.querySelector('.raw-mix-history > summary')");
        await click(".raw-mix-history > summary");
        await wait("document.body.innerText.includes('لا توجد خلطات مسجلة بعد.')");
        check("Arabic mixing title and empty materials", (await body()).includes("خلط مواد الخام") && (await body()).includes("لا توجد مواد خام في الدليل."));
        await open("/warehouse/raw-materials");
        await wait("document.body.innerText.includes('لا توجد مواد خام معتمدة متاحة.')");
        check("Arabic inventory title", (await body()).includes("مخزون المواد الخام"));
        await open("/production/monitoring");
        await wait("document.body.innerText.includes('لا توجد عمليات إنتاج مطابقة.')");
        check("Arabic monitoring title", (await body()).includes("مراقبة الإنتاج"));
        await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='مراقبة الخلط').click()");
        await wait("document.body.innerText.includes('أرصدة الماكينات منذ التفعيل')");
        check("Arabic mix monitoring copy", (await body()).includes("مراقبة الخلط"));
        await open("/warehouse/hall");
        await wait("!!document.querySelector('[data-receipt-launcher]')");
        await click("[data-receipt-launcher]");
        await wait("!!document.querySelector('[data-receipt-voucher]')");
        check("Arabic receipt dialog quantity label", (await body()).includes("الكمية المطلوب استلامها (كجم)"));
        check("Arabic receipt dialog title", (await body()).includes("سند استلام مواد تامة"));
        check("Arabic receipt dialog direction", await evaluate("document.querySelector('[data-receipt-voucher]').dir"), "rtl");
        await open("/fixture-receipt?lang=ar");
        await wait("!!document.querySelector('.signatures')");
        check("Arabic receipt print direction", await evaluate("document.documentElement.dir"), "rtl");
        check("Arabic receipt print title and total", (await body()).includes("سند استلام مواد تامة") && (await body()).includes("إجمالي السند"));
      }
      if (lang === "en") {
        permissions = ["admin"]; productionBinding = undefined;
        const body = () => evaluate("document.body.innerText");
        const englishOnly = async name => check(name, !/[\u0600-\u06ff]/.test(await body()));
        await open("/production/mixing");
        await wait("!!document.querySelector('.raw-mix-history > summary')");
        await click(".raw-mix-history > summary");
        await wait("document.body.innerText.includes('No mixes have been recorded yet.') && document.body.innerText.includes('There are no raw materials in the catalog.')");
        check("English mixing empty materials", (await body()).includes("There are no raw materials in the catalog."));
        check("English mixing empty machines", (await body()).includes("No film machines are available."));
        check("English mixing preserves the local Save action", await evaluate("[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Save')"));
        await englishOnly("English mixing empty state has no Arabic");
        productionFailure = true;
        await open("/production/mixing");
        await wait("!!document.querySelector('[role=alert]')");
        check("English mixing backend error fallback", (await body()).includes("The operation could not be completed."));
        await englishOnly("English mixing error has no Arabic");
        productionFailure = false;
        await open("/warehouse/raw-materials");
        await wait("document.body.innerText.includes('No movements recorded yet.') && document.body.innerText.includes('No approved raw materials are available.')");
        check("English inventory empty catalog", (await body()).includes("No approved raw materials are available."));
        await englishOnly("English inventory empty state has no Arabic");
        productionFailure = true;
        await open("/warehouse/raw-materials");
        await wait("!!document.querySelector('[role=alert]')");
        check("English inventory backend error fallback", (await body()).includes("The operation could not be completed."));
        await englishOnly("English inventory error has no Arabic");
        productionFailure = false;
        await open("/production/monitoring");
        await wait("document.body.innerText.includes('No production events match these filters.')");
        await englishOnly("English production monitoring empty state has no Arabic");
        await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Mix monitoring').click()");
        await wait("document.body.innerText.includes('No mixes are recorded for this machine.')");
        await englishOnly("English mix monitoring empty state has no Arabic");
        productionFailure = true;
        await open("/production/monitoring");
        await wait("!!document.querySelector('[role=alert]')");
        await englishOnly("English monitoring errors have no Arabic");
        productionFailure = false;
        await open("/warehouse/hall");
        await wait("!!document.querySelector('[data-receipt-launcher]')");
        await click("[data-receipt-launcher]");
        await wait("!!document.querySelector('[role=dialog]')");
        check("English receipt dialog quantity label", (await body()).includes("Quantity to receive (kg)"));
        check("English receipt uses the current local Save copy", await evaluate("document.querySelector('[data-receipt-voucher] button[type=submit]').textContent.trim()"), "Save");
        check("English receipt local receiver heading does not become Received", (await body()).includes("Receiver"));
        check("English receipt accepts kg without unit or factor controls",await evaluate("!!document.querySelector('[data-receipt-quantity]')&&!document.querySelector('[data-receipt-unit],[data-receipt-factor],[data-receipt-method]')"));
        await englishOnly("English receipt dialog has no Arabic");
        await evaluate("document.querySelector('[role=dialog] form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
        await wait("document.body.innerText.includes('Choose a production order in line 1.')");
        await englishOnly("English receipt validation has no Arabic");
        await open("/fixture-receipt");
        await wait("document.querySelectorAll('tbody tr').length===3");
        check("English receipt print direction", await evaluate("document.documentElement.dir"), "ltr");
        check("English receipt print has current kg-only columns",
          await evaluate("[...document.querySelectorAll('table th')].map(node=>node.textContent.trim())"),
          ["Line", "Production order", "Customer", "Item", "Received quantity (kg)"]);
        check("English receipt print exact total", (await body()).includes("Voucher total: 25.00 kg"));
        await englishOnly("English receipt A4 print has no Arabic");
        const pdf = await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
        const receiptPdf = path.join(temp, "receipt-en.pdf");
        await fs.writeFile(receiptPdf, Buffer.from(pdf.data, "base64"));
        check("English receipt generates a real PDF", Buffer.from(pdf.data, "base64").subarray(0, 5).toString(), "%PDF-");
        const receiptInfo = execFileSync("pdfinfo", [receiptPdf], { encoding: "utf8" });
        check("English receipt PDF is one portrait A4 page",
          /Pages:\s+1\b/.test(receiptInfo) && /Page size:\s+59[45]\.\d+ x 84[12]\.\d+ pts \(A4\)/.test(receiptInfo));
        const receiptText = execFileSync("pdftotext", ["-layout", receiptPdf, "-"], { encoding: "utf8" });
        check("English receipt PDF retains every fixture line",
          ["JO0008", "JO0009", "JO0010", "10 kg", "5 kg"].every(text => receiptText.includes(text)));
        check("English receipt PDF omits retired packing information",
          !receiptText.includes("100 × 50 g")&&!receiptText.includes("Not recorded historically")&&!receiptText.includes("Packing quantity"));
        check("English receipt PDF retains total and signatures",
          ["Voucher total: 25.00 kg", "Released by · production hall", "Received by · finished-goods hall"].every(text => receiptText.includes(text)));
        check("English receipt PDF text has no Arabic", !/[\u0600-\u06ff]/.test(receiptText));
      }
      permissions = ["admin"]; productionBinding = undefined; roleName = "Administrator";
    }
    check("No unexpected browser or fixture errors", errors, []);
    // A fresh document clears the React.lazy cache so failure/retry is real.
    language = "en"; signedIn = true; failChunk = true;
    await open("/hr"); await wait("!!document.querySelector('[role=\"alert\"] button')");
    check("Failed chunk shows translated retry instead of blank screen", await evaluate("document.querySelector('[role=\"alert\"] button').textContent"), "Try again");
    failChunk = false;
    await click('[role="alert"] button'); await wait("!!document.querySelector('.hr-tabs')");
    check("Retry reloads the failed chunk successfully", await evaluate("!!document.querySelector('.hr-tabs')"));
    for (const [chunk, permission, selector] of [
      ["UsersAdmin", "manage_users", ".users-table tbody tr"],
      ["RolesAdmin", "manage_roles", ".role-card"],
      ["SettingsAdmin", "manage_settings", "#profile-name"],
    ]) {
      permissions = [permission]; failAdminChunk = chunk;
      await open("/admin"); await wait("!!document.querySelector('[role=\"tabpanel\"] [role=\"alert\"] button')");
      check(`${chunk} failure keeps admin navigation visible`, await evaluate("document.querySelectorAll('.admin-tabs button').length"), 1);
      check(`${chunk} failure shows translated retry`, await evaluate("document.querySelector('[role=\"tabpanel\"] [role=\"alert\"] button').textContent"), "Try again");
      failAdminChunk = "";
      await click('[role="tabpanel"] [role="alert"] button'); await wait(`!!document.querySelector(${JSON.stringify(selector)})`);
      check(`${chunk} retry succeeds`, await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`));
    }
    console.log(`Verified ${checks} production-build checks. Temporary files: ${temp}`);
  } finally {
    if (ws) ws.close();
    if (chrome) chrome.kill("SIGKILL");
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
