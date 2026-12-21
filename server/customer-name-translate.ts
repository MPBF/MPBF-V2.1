import { z } from "zod";

export const translateCustomerNameSchema = z.object({
  name_ar: z.string().trim().max(200).optional().default(""),
  name: z.string().trim().max(200).optional().default(""),
  source: z.enum(["ar", "en"]).optional(),
});

export type TranslateCustomerNameInput = z.infer<typeof translateCustomerNameSchema>;

export type TranslateCustomerNameResult = {
  direction: "ar_to_en" | "en_to_ar";
  name_ar: string;
  name: string;
};

const TRANSLATION_MODEL = "gpt-6-luna";

function resolveOpenAiConfig(): { apiKey: string; baseUrl: string } | null {
  const aiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY?.trim();
  const aiBase = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL?.trim();
  if (aiKey && aiBase) {
    return { apiKey: aiKey, baseUrl: aiBase.replace(/\/+$/, "") };
  }
  const directKey = process.env.OPENAI_API_KEY?.trim();
  if (directKey) {
    return { apiKey: directKey, baseUrl: "https://api.openai.com/v1" };
  }
  return null;
}

function buildPrompts(direction: "ar_to_en" | "en_to_ar", text: string): { system: string; user: string } {
  if (direction === "en_to_ar") {
    return {
      system: [
        "You translate English customer or business names into Arabic for a Saudi commercial ERP.",
        "Return ONLY the final Arabic name on a single line — no quotes, no prefixes, no explanations.",
        "When the English name has translatable English words, format it as: Arabic meaning ( Arabic phonetic transliteration ).",
        "Examples:",
        "- Car -> سيارة ( كار )",
        "- Dream Door -> باب الأحلام ( دريم دور )",
        "- Waterfall Restaurant -> مطعم الشلال ( ووترفول ريستورانت )",
        "- Golden Star Bakery -> مخبز النجمة الذهبية ( جولدن ستار بيكري )",
        "If the English input is already a pure transliteration of an Arabic proper name with no separate English meaning (e.g., Al-Rajhi, Mohammed), return only the natural Arabic name without redundant parentheses.",
      ].join("\n"),
      user: text,
    };
  }
  return {
    system: [
      "You translate Arabic customer or business names into clean, natural English suitable for commercial invoices.",
      "Return ONLY the final English name on a single line — no quotes, no prefixes, no explanations.",
      "If the Arabic input includes an Arabic transliteration in parentheses like 'باب الأحلام ( دريم دور )', prefer the natural English brand name (e.g., 'Dream Door').",
      "Examples:",
      "- مطعم الشلال -> Waterfall Restaurant",
      "- مؤسسة النور للتجارة -> Al-Noor Trading Est.",
      "- باب الأحلام ( دريم دور ) -> Dream Door",
    ].join("\n"),
    user: text,
  };
}

export async function translateCustomerName(input: TranslateCustomerNameInput): Promise<TranslateCustomerNameResult> {
  const nameAr = input.name_ar.trim();
  const nameEn = input.name.trim();

  if (!nameAr && !nameEn) {
    throw Object.assign(
      new Error("يجب إدخال أحد الحقلين على الأقل: اسم العميل بالعربية أو بالإنجليزية."),
      { status: 400 },
    );
  }

  let direction: "ar_to_en" | "en_to_ar";
  if (nameAr && !nameEn) {
    direction = "ar_to_en";
  } else if (nameEn && !nameAr) {
    direction = "en_to_ar";
  } else {
    direction = input.source === "en" ? "en_to_ar" : "ar_to_en";
  }

  const config = resolveOpenAiConfig();
  if (!config) {
    throw Object.assign(new Error("خدمة الترجمة غير متاحة حالياً."), { status: 503 });
  }

  const sourceText = direction === "ar_to_en" ? nameAr : nameEn;
  const { system, user } = buildPrompts(direction, sourceText);

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: TRANSLATION_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_completion_tokens: 120,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw Object.assign(new Error("تعذر إتمام الترجمة حالياً. حاول مجدداً."), { status: 502 });
  }

  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const translated = (body.choices?.[0]?.message?.content ?? "")
    .replace(/^["'«»“”]+|["'«»“”]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

  if (!translated) {
    throw Object.assign(new Error("لم تُرجع خدمة الترجمة نتيجة صالحة."), { status: 502 });
  }

  return direction === "ar_to_en"
    ? { direction, name_ar: nameAr, name: translated }
    : { direction, name_ar: translated, name: nameEn };
}
