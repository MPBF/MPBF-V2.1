import { translate } from "../i18n";

export function PunchingIcon({ type }: { type?: string | null }) {
  const raw = String(type ?? "").trim();
  const normalized = raw.toLocaleLowerCase();
  const hook = normalized.includes("hook") || normalized.includes("t-shirt") || normalized.includes("علاقي") || normalized.includes("علاقة");
  const banana = normalized.includes("banana") || normalized.includes("بنانة") || normalized.includes("بنان");
  const noPunch = !raw || normalized === "بدون" || normalized === "none" || normalized === "no" || normalized === "-" || normalized === "—";

  if (noPunch || (!hook && !banana)) {
    const label = noPunch ? translate("بدون تخريم") : raw;
    return (
      <span
        title={label}
        aria-label={label}
        style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", verticalAlign: "middle" }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#9e3a3a"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          role="img"
          aria-label={label}
        >
          <title>{label}</title>
          <path d="m7 7 10 10M17 7 7 17" />
        </svg>
      </span>
    );
  }

  const label = raw || (hook ? translate("تخريم علاقي") : translate("تخريم بنانة"));
  const shortText = hook
    ? (normalized.includes("هوك") || normalized.includes("hook") ? translate("هوك") : translate("علاقي"))
    : (normalized.includes("6") ? "6سم" : translate("بنانة"));

  return (
    <span
      title={label}
      aria-label={label}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", verticalAlign: "middle" }}
    >
      <svg
        width="30"
        height="34"
        viewBox="0 0 52 60"
        role="img"
        aria-label={label}
        style={{ display: "block" }}
      >
        <title>{label}</title>
        <rect x="4" y="5" width="44" height="50" rx="3" fill="#e2eae6" stroke="#405b53" strokeWidth="2" />
        {hook
          ? <path d="M16 16h20v11c0 6-4 10-10 10s-10-4-10-10z" fill="#fff" stroke="#435d55" strokeWidth="2" />
          : <rect x="12" y="15" width="28" height="12" rx="6" fill="#fff" stroke="#435d55" strokeWidth="2" />}
        <path d="M8 49h36" stroke="#a7b7ae" strokeWidth="1" strokeDasharray="2 2" />
        <text x="26" y="44" textAnchor="middle" fontSize="8" fontWeight="700" fill="#315d52">{shortText}</text>
      </svg>
    </span>
  );
}
