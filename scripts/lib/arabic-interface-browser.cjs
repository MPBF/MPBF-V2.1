// Browser audit of the real built UI with isolated synthetic API data.
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function auditInterface({ open, wait, evaluate, send, check, setActor, fixture, errors, nativeDialogs }) {
  const output = path.resolve("generated-artifacts/arabic-interface", process.argv.includes("--interface-flows") ? "flows" : "");
  await fs.mkdir(output, { recursive: true });
  const coverage = [], findings = [];
  const recording = process.argv.includes("--interface-record");
  const pause = () => new Promise(resolve => setTimeout(resolve, 180));
  const click = selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.click()})()`);
  const visible = selector => wait(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.getBoundingClientRect().width>0)`);
  const navigate = async (route, selector) => {
    await evaluate("window.__oldInterfaceDocument=true");
    await open(route);
    await wait(`!window.__oldInterfaceDocument&&!!document.querySelector(${JSON.stringify(selector)})`);
    await pause();
  };
  const inspect = async (name, selector, { screenshot = false, dialog = false } = {}) => {
    await visible(selector);
    await evaluate("document.fonts.ready");
    await pause();
    const result = await evaluate(`(()=>{
      const root=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getBoundingClientRect().width>0);
      const rect=root.getBoundingClientRect(),style=getComputedStyle(root);
      const heading=document.querySelector('.topbar h1,.login-redesign h1,.login-redesign h2');
      const unlabeled=[...root.querySelectorAll('input:not([type=hidden]),select,textarea,button')].filter(e=>{
        if(e.getBoundingClientRect().width===0||e.closest('[aria-hidden=true]'))return false;
        return !e.getAttribute('aria-label')&&!e.getAttribute('aria-labelledby')&&
          !e.labels?.length&&!(e.tagName==='BUTTON'&&e.textContent.trim())&&!e.getAttribute('title');
      }).map(e=>({tag:e.tagName,id:e.id,type:e.type,placeholder:e.getAttribute('placeholder'),html:e.outerHTML.slice(0,160)}));
      const viewport=document.documentElement.clientWidth;
      return {width:viewport,direction:document.documentElement.dir,
        font:getComputedStyle(document.body).fontFamily,
        fontLoaded:document.fonts.check('400 14px "IBM Plex Sans Arabic"',document.documentElement.lang==='ar'?'واجهة عربية':'Readable interface'),
        headingSpacing:heading?getComputedStyle(heading).letterSpacing:null,
        fits:rect.left>=-1&&rect.right<=viewport+1,
        pageFits:document.documentElement.scrollWidth<=viewport+1,
        heightFits:!${dialog}||(rect.top>=-1&&rect.bottom<=innerHeight+1),
        unlabeled,bounds:{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom},
        alerts:[...document.querySelectorAll('[role=alert],.prod-error,.hr-alert.error,.self-alert-error')].map(e=>e.textContent.slice(0,180)),
        text:root.innerText.slice(0,180)};
    })()`);
    const row = { name, language: await evaluate("document.documentElement.lang"), ...result };
    coverage.push(row);
    for (const key of ["fits", "pageFits", "heightFits", "fontLoaded"]) if (!result[key]) findings.push({ name, width: result.width, key, result });
    if (result.unlabeled.length) findings.push({ name, width: result.width, key: "accessibleNames", result });
    if (screenshot) {
      const image = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      await fs.writeFile(path.join(output, `${row.language}-${name}-${result.width}.png`), Buffer.from(image.data, "base64"));
    }
    console.log(`AUDIT ${row.language} ${result.width}px ${name}: ${result.fits && result.pageFits ? "fits" : "LAYOUT"}; unnamed controls: ${result.unlabeled.length}`);
    return result;
  };
  const routes = [
    ["/", ".stats", "dashboard"],
    ["/customers", "#customer-panel-customers", "customers"],
    ["/customers?tab=products", "#customer-panel-products", "customer-products"],
    ["/customers/CID010", ".customer-summary", "customer-profile"],
    ["/orders", "#orders-panel-orders", "orders"],
    ["/orders?tab=production", "#orders-panel-production", "production-orders"],
    ["/orders/7/workflow", ".workflow-page", "order-workflow"],
    ["/planning", ".planning-page", "planning"],
    ["/production/film", ".production-app", "film"],
    ["/production/printing", ".production-app", "printing"],
    ["/production/cutting", ".production-app", "cutting"],
    ["/production/rolls/9", ".production-app", "roll-record"],
    ["/production/mixing", ".raw-ops", "mixing"],
    ["/planning/monitoring", ".pm-page", "monitoring"],
    ["/warehouse/raw-materials", ".raw-ops", "raw-inventory"],
    ["/warehouse/hall", ".production-app", "warehouse-hall"],
    ["/warehouse/finished-inventory", ".finished-inventory-page", "finished-inventory"],
    ["/warehouse/customer-deliveries", ".customer-deliveries", "customer-deliveries"],
    ["/my-dashboard", ".self-page", "personal-dashboard"],
  ];
  try {
    for (const language of process.argv.includes("--interface-flows") ? [] : ["ar", "en"]) {
      setActor({ language, signedIn: false });
      await navigate("/", ".login-redesign");
      for (const width of [390, 768, 1280]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 700 });
        await inspect("login", ".login-redesign", { screenshot: language === "ar" });
      }
      setActor({ language });
      for (const width of [390, 768, 1280]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 700 });
        for (const [route, selector, name] of routes) {
          await navigate(route, selector);
          await inspect(name, ".content", { screenshot: language === "ar" && ["customers", "film", "customer-products"].includes(name) });
        }
        await navigate("/admin", "#admin-panel-users .users-table");
        const adminTabs = await evaluate("[...document.querySelectorAll('.admin-tabs [role=tab]')].map(e=>e.id)");
        for (const id of adminTabs) {
          await click(`#${id}`);
          const panel = id.replace("admin-tab-", "admin-panel-");
          await wait(`!!document.querySelector('#${panel}')&&!document.querySelector('#${panel} [aria-busy=true]')`);
          await inspect(id, ".content");
        }
        await navigate("/hr", ".hr-tabs");
        for (let i = 0; i < 5; i++) {
          await click(`.hr-tabs button:nth-child(${i + 1})`);
          await pause();
          await inspect(`hr-${i}`, ".hr-page");
        }
        await navigate("/notifications", "#notify-tab-internal");
        const notificationTabs = await evaluate("[...document.querySelectorAll('.notify-tabs [role=tab]')].map(e=>e.id)");
        for (const id of notificationTabs) {
          await click(`#${id}`);
          await pause();
          await inspect(id, ".notify-page");
        }
      }
    }
    // Minimum roles, not only administrators. Verify the rendered nav follows grants.
    for (const [name, permissions, route, selector, forbidden] of [
      ["orders-reader", ["view_orders"], "/orders", "#orders-panel-orders", ".page-heading .btn-primary"],
      ["film-operator", ["view_film_dashboard", "operate_film"], "/production/film", ".production-app", 'a[href="/planning"]'],
      ["warehouse-reader", ["view_finished_inventory"], "/warehouse/finished-inventory", ".finished-inventory-page", 'a[href="/customers"]'],
      ["hr-operator", ["manage_attendance"], "/hr", ".hr-tabs", ".hr-tabs button:nth-child(5)"],
      ["personal-notifications", ["view_notifications"], "/notifications", "#notify-tab-internal", "#notify-tab-compose"],
    ]) {
      setActor({ permissions });
      await navigate(route, selector);
      check(`${name}: unauthorized controls stay absent`, await evaluate(`!document.querySelector(${JSON.stringify(forbidden)})`));
    }
    setActor({});
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await navigate("/customers", "#customer-panel-customers");
    await click(".page-heading .btn-primary");
    await visible(".customer-modal");
    await inspect("customer-create-dialog", ".customer-modal", { screenshot: true, dialog: true });
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait("!document.querySelector('.customer-modal')");
    await wait("document.activeElement===document.querySelector('.page-heading .btn-primary')");
    check("Escape restores customer create focus", await evaluate("document.activeElement===document.querySelector('.page-heading .btn-primary')"));
    await navigate("/hr", ".hr-page");
    await click(".hr-shift-section .hr-primary"); await wait("!!document.querySelector('.hr-modal[role=dialog]')");
    await inspect("shift-dialog", ".hr-modal", { screenshot: true, dialog: true });
    check("shift dialog receives keyboard focus", await evaluate("document.querySelector('.hr-modal').contains(document.activeElement)"));
    await evaluate("document.querySelector('.hr-modal footer button:last-child').focus()");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    check("shift dialog traps forward Tab", await evaluate("document.activeElement===document.querySelector('.hr-modal header button')"));
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
    check("shift dialog traps reverse Tab", await evaluate("document.activeElement===document.querySelector('.hr-modal footer button:last-child')"));
    await evaluate("Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition(success){window.__fixtureLocation=success}}})");
    await click(".hr-location");
    await evaluate("document.querySelector('#shift-name-ar').focus()");
    await send("Input.insertText", { text: "وردية معدلة" });
    await evaluate("window.__fixtureLocation({coords:{latitude:24.7,longitude:46.7}})");
    await wait("document.querySelector('#shift-name-ar').value==='وردية معدلة'");
    check("late location preserves the latest shift edits", true);
    await click(".hr-location"); await click(".hr-modal footer button:last-child");
    await wait("!document.querySelector('.hr-modal')");
    await evaluate("window.__fixtureLocation({coords:{latitude:24.8,longitude:46.8}})");
    await pause();
    check("late location does not reopen a cancelled dialog", await evaluate("!document.querySelector('.hr-modal')"));
    await click(".hr-shift-section .hr-primary"); await wait("!!document.querySelector('.hr-modal')");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait("!document.querySelector('.hr-modal')&&document.activeElement===document.querySelector('.hr-shift-section .hr-primary')");
    check("shift Escape restores its trigger", true);
    fixture.setCustomerFailure(true);
    await navigate("/customers", "#customer-panel-customers");
    await wait("!!document.querySelector('.error')");
    check("Customer read failure is visible", await evaluate("document.querySelector('.error').textContent.includes('تعذر تحميل العملاء')"));
    fixture.setCustomerFailure(false);
    await navigate("/customers", "#customer-panel-customers");
    await wait("document.body.textContent.includes('عميل تجريبي')");
    check("Customer view recovers after read failure", true);
    check("Audit traversal never made writes", fixture.writes, []);
    // Full lifecycle only in the in-memory fixture, never the application database.
    const fill = async (selector, value) => {
      await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.select()})()`);
      await send("Input.insertText", { text: value });
    };
    await click(".page-heading .btn-primary"); await visible(".customer-modal");
    await fill("#customer-name", "AR-AUDIT-SYNTHETIC");
    await fill("#customer-name-ar", "عميل فحص اصطناعي");
    await click(".customer-modal-submit");
    await wait("location.pathname.startsWith('/customers/CID1')&&!!document.querySelector('.customer-summary')");
    const created = fixture.customers.find(row => row.name === "AR-AUDIT-SYNTHETIC");
    check("synthetic customer was created once", fixture.writes.filter(row => row.method === "POST").length, 1);
    check("customer creation navigates to its saved profile", await evaluate("location.pathname"), `/customers/${created.id}`);
    await navigate("/customers", "#customer-panel-customers");
    await fill("#customers-search", "AR-AUDIT-SYNTHETIC");
    await wait("document.querySelectorAll('.mobile-cards .entity-card').length===1&&document.querySelector('.mobile-cards').textContent.includes('عميل فحص اصطناعي')");
    const edit = '.mobile-cards .entity-card button[aria-label^="تعديل"]';
    const remove = '.mobile-cards .entity-card button[aria-label^="حذف"]';
    await click(edit); await visible(".customer-modal");
    await fill("#customer-city", "Riyadh Test");
    await click(".customer-modal-submit"); await wait("!document.querySelector('.customer-modal')");
    check("synthetic customer edit is saved", fixture.customers.find(row => row.id === created.id).city, "Riyadh Test");
    const writesBeforeCancel = fixture.writes.length;
    await click(edit); await visible(".customer-modal"); await fill("#customer-city", "UNSAVED");
    await click(".customer-modal-footer button[type=button]"); await wait("!document.querySelector('.customer-modal')");
    check("cancelled customer edit makes no write", fixture.writes.length, writesBeforeCancel);
    const confirmDelete = async accept => {
      const count = nativeDialogs.length;
      const activation = click(remove);
      for (let attempt=0; attempt<100 && nativeDialogs.length===count; attempt++) {
        await new Promise(resolve => setTimeout(resolve,10));
      }
      check("customer delete opens native confirmation", nativeDialogs[count]?.type, "confirm");
      check("customer confirmation explains deletion", nativeDialogs[count]?.message.includes("حذف"));
      await send("Page.handleJavaScriptDialog", { accept });
      await activation;
    };
    await confirmDelete(false);
    check("cancelled customer deletion makes no write", fixture.writes.length, writesBeforeCancel);
    await confirmDelete(true);
    await wait("document.querySelectorAll('.mobile-cards .entity-card').length===0");
    check("synthetic delete leaves original fixture customer intact", fixture.customers.map(row => row.id), ["CID010"]);
    check("lifecycle writes were only the explicit synthetic customer", fixture.writes.map(row => row.method), ["POST", "PUT", "DELETE"]);
  } finally {
    await fs.writeFile(path.join(output, "coverage.json"), JSON.stringify({ coverage, findings, errors, fixtureWrites: fixture.writes }, null, 2));
    console.log(`Interface coverage: ${coverage.length} views; ${findings.length} layout/font findings. Evidence: ${output}`);
  }
  if (!recording) check("All audited views fit and load the local font", findings, []);
};
