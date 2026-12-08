export type ReportBranding = { companyNameAr: string; companyNameEn: string; logoSrc: string };

const timeout = async <T>(work: Promise<T>, stage = "assets"): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Report ${stage} timed out`)), 15000);
    })]);
  } finally { clearTimeout(timer!); }
};

/** Fail explicitly rather than export a report without the requested identity. */
export async function loadReportBranding(language: "ar" | "en"): Promise<ReportBranding> {
  try {
    const response = await timeout(fetch("/api/public-branding", { credentials: "include" }));
    if (!response.ok) throw new Error("Branding unavailable");
    const branding = await response.json();
    if (!branding || !["companyNameAr", "companyNameEn", "logoSrc"].every(key => typeof branding[key] === "string") ||
      !branding.logoSrc || !(branding.companyNameAr || branding.companyNameEn)) throw new Error("Missing factory identity");
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = branding.logoSrc;
    await timeout(image.decode());
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 600 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { companyNameAr: branding.companyNameAr, companyNameEn: branding.companyNameEn, logoSrc: canvas.toDataURL("image/png") };
  } catch {
    throw new Error(language === "en"
      ? "Could not load the factory logo and name required for this report."
      : "تعذر تحميل شعار المصنع واسمه المطلوبين لهذا التقرير.");
  }
}
