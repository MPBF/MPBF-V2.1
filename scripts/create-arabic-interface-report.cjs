// Generate an offline, self-contained review from the checked-in findings and audit evidence.
const fs = require("node:fs");
const path = require("node:path");
const output = path.resolve("generated-artifacts/arabic-interface");
const branding = JSON.parse(fs.readFileSync(path.join(output, "branding.json"), "utf8"));
if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(branding.logoSrc ?? "")) {
  throw new Error("The report requires the factory's actual embedded logo.");
}
const audit = JSON.parse(fs.readFileSync(path.join(output, "coverage.json"), "utf8"));
const flows = JSON.parse(fs.readFileSync(path.join(output, "flows/coverage.json"), "utf8"));
if (audit.coverage.length !== 260 || audit.findings.length || audit.errors.length || flows.errors.length || flows.fixtureWrites.length !== 3) {
  throw new Error("Audit evidence is incomplete; do not generate a successful review.");
}
const escape = value => String(value).replace(/[&<>"']/g, value => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[value]);
const inline = value => escape(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
function markdown(value) {
  return value.split(/\n\s*\n/).map(block => {
    if (block.startsWith("```")) return `<pre dir="ltr">${escape(block.split("\n").slice(1,-1).join("\n"))}</pre>`;
    if (block.startsWith("|")) {
      const rows = block.split("\n").filter(line => !/^\|[\s|:-]+\|$/.test(line));
      return `<div class="table-wrap"><table>${rows.map((row,index) => `<tr>${row.split("|").slice(1,-1).map(cell=>`<${index ? "td" : "th"}>${inline(cell.trim())}</${index ? "td" : "th"}>`).join("")}</tr>`).join("")}</table></div>`;
    }
    if (/^#{1,3} /.test(block)) {
      const [line, ...rest] = block.split("\n"), level = line.match(/^#+/)[0].length;
      return `<h${level}>${inline(line.replace(/^#+ /,""))}</h${level}>${rest.length ? `<p>${inline(rest.join(" "))}</p>` : ""}`;
    }
    if (/^- /.test(block)) return `<ul>${block.split("\n").map(line=>`<li>${inline(line.replace(/^- /,""))}</li>`).join("")}</ul>`;
    if (/^\d+\. /.test(block)) return `<ol>${block.split("\n").map(line=>`<li>${inline(line.replace(/^\d+\. /,""))}</li>`).join("")}</ol>`;
    return `<p>${inline(block)}</p>`;
  }).join("\n");
}
const font = subset => fs.readFileSync(`client/public/fonts/noto-sans-arabic-${subset}.woff2`).toString("base64");
const screenshots = [
  ["live-login-390.jpg", "الدخول الحي · هاتف"],
  ["ar-customers-390.png", "العملاء · هاتف · بيانات اصطناعية"],
  ["fixture-hr-390.jpg", "الورديات · هاتف · بيانات اصطناعية"],
  ["final-customers-1280.jpg", "العملاء · كمبيوتر · بيانات اصطناعية"],
].map(([file,label]) => `<details><summary>${escape(label)}</summary><img loading="lazy" alt="${escape(label)}" src="data:image/${file.endsWith(".png") ? "png" : "jpeg"};base64,${fs.readFileSync(path.join(output,file)).toString("base64")}"></details>`).join("");
const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>مراجعة الواجهة العربية · ${escape(branding.companyNameAr)}</title>
<style>
@font-face{font-family:Noto;src:url(data:font/woff2;base64,${font("latin")}) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:Noto;src:url(data:font/woff2;base64,${font("arabic")}) format("woff2");font-weight:100 900;font-display:swap;unicode-range:U+0600-06FF,U+0750-077F,U+0870-08FF,U+FB50-FDFF,U+FE70-FEFF}
*{box-sizing:border-box}body{margin:0;background:#f4f7f4;color:#182a2c;font:15px/1.85 Noto,Tahoma,Arial,sans-serif}header,main{max-width:1040px;margin:auto;padding:28px}header{display:flex;gap:20px;align-items:center;border-bottom:3px solid #0b7770}header img{width:100px;height:100px;object-fit:contain}header strong{font-size:21px;display:block}header span{color:#5d7173}main{background:white}h1{font-size:28px}h2{font-size:21px;color:#07524f;border-bottom:1px solid #d9e3df;padding-bottom:10px;margin-top:36px}h3{font-size:18px}li{padding-block:5px}code{direction:ltr;unicode-bidi:isolate;font:12px/1.7 monospace;background:#edf3f0;padding:2px 5px;overflow-wrap:anywhere}pre{overflow:auto;background:#102e2b;color:#f5fbf8;padding:20px;border-radius:8px;font:12px/1.8 monospace}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:530px}td,th{border-bottom:1px solid #d9e3df;padding:12px;text-align:start}th{background:#edf3f0;color:#07524f}details{border:1px solid #d9e3df;border-radius:8px;margin-block:16px;padding:14px}summary{cursor:pointer;color:#07524f;font-weight:700}details img{display:block;width:auto;max-width:100%;height:auto;margin:18px auto}a:focus-visible,summary:focus-visible{outline:3px solid #0b7770;outline-offset:4px}.notice{padding:15px;background:#fff7e5;border-inline-start:4px solid #b7852b}footer{max-width:1040px;margin:auto;padding:24px;color:#5d7173}@media(max-width:600px){header,main{padding:18px}header img{width:70px;height:70px}header strong{font-size:17px}h1{font-size:23px}body{font-size:14px}}@media print{body{background:white}header,main{max-width:none}details{break-inside:avoid}pre{white-space:pre-wrap}footer{display:none}}
</style></head><body><header><img alt="شعار المصنع" src="${escape(branding.logoSrc)}"><div><strong>${escape(branding.companyNameAr)}</strong><span lang="en" dir="ltr">${escape(branding.companyNameEn)}</span></div></header><main>
${markdown(fs.readFileSync("docs/arabic-interface-review.md","utf8"))}
<h2>لقطات المراجعة</h2><p class="notice">لقطات الصفحات المحمية تستخدم بيانات اصطناعية. لقطة الدخول فقط من التطبيق الحي. افتح أي لقطة لرؤيتها.</p>${screenshots}
</main><footer>تقرير فحص محدود بالنطاق المبين أعلاه · لا يحتوي على بيانات أعمال فعلية · يعمل دون اتصال بالإنترنت.</footer></body></html>`;
fs.writeFileSync(path.join(output, "arabic-interface-review.html"), html);
console.log(`Created ${path.join(output, "arabic-interface-review.html")}`);
