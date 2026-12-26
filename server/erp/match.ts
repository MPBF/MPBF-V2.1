/** Name/tax based suggestions for linking ERP accounts to customers. Suggestions only. */
export type MatchCustomer = { id: string; name: string | null; name_ar: string | null; commercial_name: string | null; tax_number: string | null };
export type MatchAccount = { name: string; tax_numbers: string[] };
export type Suggestion = { customer_id: string; score: number; by: "tax" | "name" };

// Business-type words are shared by unrelated names, so they carry little weight.
const GENERIC = new Set(("شركه موسسه محل محلات مصنع مركز معرض التجاريه تجاريه للتجاره التجاره المحدوده محدوده فرع مطعم مطاعم مخبز مخابز " +
  "حلويات صيدليه صيدليات اسواق سوق تموينات مغسله كافيه مقهي مجموعه company co est establishment trading factory restaurant " +
  "shop store market center centre group ltd llc branch cafe bakery sweets pharmacy the and").split(" "));
const GENERIC_WEIGHT = 0.15;
/** Below this, two names have too little in common to be worth offering. */
const WEAKEST = 0.35;

export function normalizeName(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

type Prepared = { tokens: Set<string>; pairs: Set<string>; key: string };
function prepare(value: string | null): Prepared | null {
  const words = normalizeName(value ?? "").split(" ").filter(Boolean)
    .map(word => (word.length > 3 && word.startsWith("ال") && !GENERIC.has(word) ? word.slice(2) : word));
  if (!words.length) return null;
  const core = words.filter(word => !GENERIC.has(word));
  const key = core.join("");
  const pairs = new Set<string>();
  for (let i = 0; i < key.length - 1; i++) pairs.add(key.slice(i, i + 2));
  return { tokens: new Set(words), pairs, key };
}

const weight = (token: string) => (GENERIC.has(token) ? GENERIC_WEIGHT : 1);
const total = (tokens: Set<string>) => { let sum = 0; for (const t of tokens) sum += weight(t); return sum; };
function shared<T>(a: Set<T>, b: Set<T>, score: (item: T) => number) {
  let sum = 0;
  for (const item of a) if (b.has(item)) sum += score(item);
  return sum;
}

function similarity(a: Prepared, b: Prepared) {
  // Nothing distinctive in one of them (only business-type words): never a match.
  if (!a.key || !b.key) return 0;
  if (a.key === b.key) return total(a.tokens) === total(b.tokens) && shared(a.tokens, b.tokens, weight) === total(a.tokens) ? 1 : 0.95;
  const common = shared(a.tokens, b.tokens, weight);
  const words = (2 * common) / (total(a.tokens) + total(b.tokens));
  const letters = a.pairs.size && b.pairs.size ? (2 * shared(a.pairs, b.pairs, () => 1)) / (a.pairs.size + b.pairs.size) : 0;
  // A distinctive short name fully contained in a longer one (branch suffixes).
  const [small, large] = a.tokens.size <= b.tokens.size ? [a, b] : [b, a];
  const contained = [...small.tokens].every(t => large.tokens.has(t)) && small.key.length >= 5 ? 0.75 : 0;
  return Math.min(0.94, Math.max(0.5 * words + 0.5 * letters, contained, letters * 0.9));
}

const validTax = (value: string | null | undefined) => (value && /^\d{15}$/.test(value.trim()) ? value.trim() : null);

export function buildMatcher(customers: MatchCustomer[], ownTaxNumber: string | null = null) {
  const prepared = customers.map(c => ({ id: c.id,
    names: [c.name_ar, c.name, c.commercial_name].map(prepare).filter((p): p is Prepared => !!p) }));
  const byTax = new Map<string, string[]>();
  for (const c of customers) {
    const tax = validTax(c.tax_number);
    if (tax) byTax.set(tax, [...(byTax.get(tax) ?? []), c.id]);
  }
  return (account: MatchAccount): Suggestion[] => {
    const found = new Map<string, Suggestion>();
    for (const raw of account.tax_numbers) {
      const tax = validTax(raw);
      const ids = tax && tax !== ownTaxNumber ? byTax.get(tax) : undefined;
      if (ids?.length === 1) found.set(ids[0], { customer_id: ids[0], score: 1, by: "tax" });
    }
    const name = prepare(account.name);
    if (name) for (const customer of prepared) {
      if (found.has(customer.id)) continue;
      let score = 0;
      for (const candidate of customer.names) score = Math.max(score, similarity(name, candidate));
      if (score >= WEAKEST) found.set(customer.id, { customer_id: customer.id, score: Math.round(score * 100) / 100, by: "name" });
    }
    return [...found.values()].sort((a, b) => b.score - a.score || a.customer_id.localeCompare(b.customer_id)).slice(0, 3);
  };
}
