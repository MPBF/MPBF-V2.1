// Exercises the real built forms and language selector, never application APIs.
module.exports = async ({ open, wait, evaluate, send, check, setLanguage }) => {
  const q = JSON.stringify;
  const click = async selector => {
    await wait(`!!document.querySelector(${q(selector)})`);
    await evaluate(`document.querySelector(${q(selector)}).click()`);
  };
  const fill = (selector, value) => evaluate(`(()=>{
    const el=document.querySelector(${q(selector)});
    const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${q(value)});
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
  })()`);
  const text = selector => evaluate(`document.querySelector(${q(selector)}).textContent.trim()`);
  // Combobox text is a localized display name, not an editable stored value.
  // Verify the selected customer/product separately in each language below.
  const snapshot = selector => evaluate(`Array.from(document.querySelectorAll(${q(`${selector} input:not([role=combobox]),${selector} select,${selector} textarea`)}),e=>({id:e.id,value:e.value,checked:e.checked??null}))`);
  const navigate = async (route, selector, language) => {
    setLanguage(language);
    await evaluate("window.__previousLanguageDocument=true");
    await open(route);
    await wait(`!window.__previousLanguageDocument&&document.documentElement.lang===${q(language)}&&!!document.querySelector(${q(selector)})`);
  };
  const switchLanguage = async (language, selector, titleSelector, title) => {
    await evaluate(`void(window.__languageDocument=document);void(window.__languageDialog=document.querySelector(${q(selector)}))`);
    // The selector remains in the shell behind modal overlays; keyboard activation
    // uses its real handler without exporting or replacing the i18n instance.
    await evaluate("document.querySelector('.language-switcher .flag-language-selector__trigger').focus()");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await wait(`!!document.querySelector('[data-language="${language}"]')`);
    await click(`[data-language="${language}"]`);
    await wait(`document.documentElement.lang===${q(language)}&&document.querySelector(${q(titleSelector)})?.textContent.trim()===${q(title)}`);
    check(`${selector} ${language}: same document and open dialog`, await evaluate(`document===window.__languageDocument&&document.querySelector(${q(selector)})===window.__languageDialog`));
    check(`${selector} ${language}: document, body and dialog direction`, await evaluate(`[
      document.documentElement.dir,document.body.dir,getComputedStyle(document.querySelector(${q(selector)})).direction]`),
      Array(3).fill(language === "ar" ? "rtl" : "ltr"));
  };
  const roundTrip = async ({ selector, heading, titles, verify }, start) => {
    const values = await snapshot(selector);
    for (const language of [start === "ar" ? "en" : "ar", start]) {
      await switchLanguage(language, selector, heading, titles[language]);
      await verify(language);
      check(`${selector} ${language}: preserves every input and selection`, await snapshot(selector), values);
    }
  };
  for (const start of ["ar", "en"]) {
    for (const editing of [false, true]) {
    await navigate("/customers", ".page-heading .btn-primary", start);
    await click(editing ? `.mobile-cards .entity-card button[aria-label^="${start === "ar" ? "تعديل" : "Edit"}"]` : ".page-heading .btn-primary");
    await wait("!!document.querySelector('#customer-sales-rep option[value=\"42\"]')");
    await fill("#customer-name", "");
    await fill("#customer-name-ar", "مسودة اختبار");
    await fill("#customer-phone", "0500000000");
    await fill("#customer-sales-rep", "42");
    await fill("#customer-drawer-letter", "C");
    await fill("#customer-drawer-number", "24");
    await click("#customer-active");
    await click(".customer-modal-submit"); // Missing English name: local validation only.
    await wait("!!document.querySelector('.customer-modal-save-error')");
    await roundTrip({
      selector: ".customer-modal", heading: "#customer-modal-title",
      titles: editing ? { ar: "تعديل بيانات العميل", en: "Edit customer details" } : { ar: "إضافة عميل", en: "Add customer" },
      verify: async language => {
        check(`customer ${language}: actual field label`, await text('label[for="customer-phone"]'), language === "ar" ? "الهاتف" : "Phone");
        check(`customer ${language}: existing validation translates`, await text(".customer-modal-save-error"),
          language === "ar" ? "اسم العميل بالإنجليزية مطلوب." : "Customer name in English is required.");
        check(`customer ${language}: explicit name directions stay fixed`, await evaluate("[getComputedStyle(document.querySelector('#customer-name-ar')).direction,getComputedStyle(document.querySelector('#customer-name')).direction]"), ["rtl", "ltr"]);
      },
    }, start);
    }

    for (const editing of [false, true]) {
      await navigate("/orders", ".page-heading .btn-primary", start);
      await click(editing ? `.mobile-cards .entity-card button[aria-label^="${start === "ar" ? "تعديل" : "Edit"}"]` : ".page-heading .btn-primary");
      await wait("!!document.querySelector('.order-create-form')&&!document.querySelector('.order-create-save').disabled");
      if (!editing) {
        await evaluate("document.querySelector('#order-customer').focus()");
        await wait("!!document.querySelector('#order-customer-option-CID010')");
        await click("#order-customer-option-CID010");
        await wait("!!document.querySelector('.order-product-picker input')");
        await click(".order-product-picker input");
        await wait("!!document.querySelector('.order-product-picker-option')");
        await click(".order-product-picker-option");
      }
      await fill('[id^="order-quantity-"]', "12.50");
      await fill("#order-notes", "مسودة Draft 157");
      await fill("#order-delivery-days", "0"); // Invalid locally, retains chosen customer/product.
      await click(".order-create-save");
      await wait("!!document.querySelector('.order-create-form [role=alert]')");
      await roundTrip({
        selector: ".order-create-modal", heading: "#order-create-title",
        titles: editing ? { ar: "تعديل طلب العميل", en: "Edit customer order" } : { ar: "تسجيل طلب عميل", en: "Create customer order" },
        verify: async language => {
          check(`order ${language}: actual notes label`, (await text('label[for="order-notes"]')).replace(/\s+/g, " "), language === "ar" ? "ملاحظات (اختياري)" : "Notes (Optional)");
          check(`order ${language}: existing validation translates`, await text(".order-create-form [role=alert]"),
            language === "ar" ? "أدخل مدة تسليم صحيحة من يوم واحد إلى 3650 يوماً." : "Enter a valid delivery period from 1 to 3650 days.");
          check(`order ${language}: actual selected product description`, await evaluate("document.querySelector('.order-product-picker input').value.includes('40 × 50')"));
          await evaluate("document.querySelector('.order-product-picker input').focus()");
          await click(".order-product-picker input");
          await wait("!!document.querySelector('.order-product-picker-option[aria-selected=true]')");
          check(`order ${language}: retains selected product identity`, await evaluate("document.querySelector('.order-product-picker-option[aria-selected=true]').id===document.querySelector('.order-product-picker input').id+'-option-11'"));
          await evaluate("document.querySelector('#order-notes').focus()");
          await wait("document.querySelector('.order-product-picker input').getAttribute('aria-expanded')==='false'");
          const customerName = editing
            ? await evaluate("document.querySelector('label[for=\"order-customer\"]').parentElement.querySelector('.order-create-field-static').textContent.trim()")
            : await evaluate("document.querySelector('#order-customer').value");
          check(`order ${language}: retains selected customer`, customerName, language === "ar" ? "عميل تجريبي" : "Fixture Customer");
        },
      }, start);
    }

    await navigate("/warehouse/hall", "[data-receipt-launcher]", start);
    await click("[data-receipt-launcher]");
    await wait("!!document.querySelector('[data-receipt-voucher] select option[value=\"8\"]')");
    await fill("[data-receipt-voucher] select", "8");
    await fill("[data-receipt-quantity]", "-1");
    await fill("#receipt-notes", "Receipt draft مسودة");
    await click("[data-receipt-submit]");
    await wait("!!document.querySelector('.receipt-voucher-error')");
    await roundTrip({
      selector: "[data-receipt-voucher]", heading: "#receipt-voucher-title",
      titles: { ar: "سند استلام مواد تامة", en: "Finished goods receipt voucher" },
      verify: async language => {
        check(`receipt ${language}: quantity accessible label`, await evaluate("document.querySelector('[data-receipt-quantity]').getAttribute('aria-label')"),
          language === "ar" ? "الكمية المطلوب استلامها (كجم)" : "Quantity to receive (kg)");
        check(`receipt ${language}: existing validation translates`, await text(".receipt-voucher-error span"),
          language === "ar" ? "أدخل كمية استلام موجبة بالكيلو بمنزلتين عشريتين كحد أقصى." : "Enter a positive receipt quantity in kg with at most two decimal places.");
        check(`receipt ${language}: actual notes label`, await text('label[for="receipt-notes"]'), language === "ar" ? "ملاحظات السند" : "Voucher notes");
      },
    }, start);

    for (const bulk of [false, true]) {
      await navigate("/hr", "#hr-tab-audit", start);
      await click("#hr-tab-audit");
      await wait("!!document.querySelector('.hr-audit-select-checkbox')");
      if (bulk) {
        await click(".hr-audit-table tbody tr:nth-child(1) .hr-audit-select-checkbox");
        await click(".hr-audit-table tbody tr:nth-child(2) .hr-audit-select-checkbox");
        await click(".hr-audit-selection-toolbar .hr-primary");
      } else {
        await click(".hr-audit-status.incomplete");
      }
      await wait("!!document.querySelector('.hr-correction-modal')");
      await fill("#correction-check_in-hour", "08");
      await fill("#correction-check_in-minute", "17");
      await fill("#correction-check_out-hour", "16");
      await fill("#correction-break_start-hour", "12");
      await fill("#correction-break_start-minute", ""); // Real inline validation, no submit.
      if (bulk) await click(".hr-bulk-correction-confirm input");
      await wait("!!document.querySelector('.hr-correction-pair-error')");
      const titles = bulk ? { ar: "2 سجلًا محددًا", en: "2 selected records" } : { ar: "موظف تجريبي", en: "Fixture Employee" };
      await roundTrip({
        selector: ".hr-correction-modal", heading: ".hr-correction-modal h3", titles,
        verify: async language => {
          check(`attendance ${language}: actual correction heading`, await text(".hr-correction-modal header span"),
            bulk ? (language === "ar" ? "تصحيح جماعي" : "BULK CORRECTION") : (language === "ar" ? "تصحيح سجل الوردية" : "SHIFT ATTENDANCE CORRECTION"));
          check(`attendance ${language}: inline validation translates`, await text(".hr-correction-pair-error"),
            language === "ar" ? "أكمل اختيار الساعة والدقيقة لكل وقت تم تغييره." : "Choose both an hour and minute for every time you edit.");
          check(`attendance ${language}: hour accessible label`, await evaluate("document.querySelector('#correction-check_in-hour').getAttribute('aria-label')"), language === "ar" ? "حضور — الساعة" : "Check-in — hour");
          check(`attendance ${language}: invalid minute marked`, await evaluate("document.querySelector('#correction-break_start-minute').getAttribute('aria-invalid')"), "true");
          check(`attendance ${language}: invalid draft cannot save`, await evaluate("document.querySelector('.hr-correction-modal footer .hr-primary').disabled"));
        },
      }, start);
    }
  }
};
