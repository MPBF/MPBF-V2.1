import { bagTypeLabel, bagTypeUsesGusset, fmtNum, tx, type BagType } from "./tools-physics";

type BagModelPreviewProps = {
  bagType: BagType;
  widthCm: number;
  lengthCm: number;
  gussetCm: number;
  thicknessMicron: number;
  layers: number;
  hangerHeightCm: number;
};

export default function BagModelPreview({
  bagType,
  widthCm,
  lengthCm,
  gussetCm,
  thicknessMicron,
  layers,
  hangerHeightCm,
}: BagModelPreviewProps) {
  const showGusset = bagTypeUsesGusset(bagType) && gussetCm > 0;
  const isRoll = bagType === "roll-tube" || bagType === "roll-sheet";

  const widthText = `${fmtNum(widthCm, 1)} ${tx("سم", "cm")}`;
  const lengthText = isRoll
    ? tx("100 سم / متر", "100 cm / m")
    : bagType === "hanger" && hangerHeightCm > 0
      ? `${fmtNum(lengthCm, 1)} + ${hangerHeightCm} ${tx("سم", "cm")}`
      : `${fmtNum(lengthCm, 1)} ${tx("سم", "cm")}`;
  const gussetText = `${fmtNum(gussetCm, 1)} ${tx("سم", "cm")}`;

  return (
    <div className="tools-bag-preview" aria-label={bagTypeLabel(bagType)}>
      <div className="tools-bag-preview-head">
        <strong>{bagTypeLabel(bagType)}</strong>
        <span className="tools-bag-preview-badge">
          {layers === 1 ? tx("طبقة واحدة", "1 layer") : tx("طبقتان", "2 layers")} · {fmtNum(thicknessMicron, 0)} µm
        </span>
      </div>

      <div className="tools-bag-preview-stage">
        {bagType === "hanger" && (
          <svg viewBox="0 0 260 220" className="tools-bag-svg" role="img" aria-label={bagTypeLabel(bagType)}>
            <defs>
              <linearGradient id="bagFillHanger" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#e6f4ee" />
                <stop offset="100%" stopColor="#c5e3d6" />
              </linearGradient>
            </defs>
            {/* T-shirt bag body with U-cut handles */}
            <path
              d="M62 24 H96 V66 Q96 84 130 84 Q164 84 164 66 V24 H198 V186 H62 Z"
              fill="url(#bagFillHanger)"
              stroke="#28594d"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            {/* Handle inner top creases */}
            <line x1="62" y1="24" x2="96" y2="24" stroke="#1d3533" strokeWidth="3" />
            <line x1="164" y1="24" x2="198" y2="24" stroke="#1d3533" strokeWidth="3" />
            {/* Side gusset fold lines */}
            {showGusset && (
              <>
                <line x1="78" y1="26" x2="78" y2="185" stroke="#0f766e" strokeWidth="1.6" strokeDasharray="4 3" />
                <line x1="182" y1="26" x2="182" y2="185" stroke="#0f766e" strokeWidth="1.6" strokeDasharray="4 3" />
                <path d="M62 186 L78 178 M198 186 L182 178" stroke="#0f766e" strokeWidth="1.3" />
              </>
            )}
            {/* Bottom weld line */}
            <line x1="64" y1="181" x2="196" y2="181" stroke="#28594d" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
            {/* Width callout */}
            <line x1="62" y1="202" x2="198" y2="202" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="62" y1="197" x2="62" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="198" y1="197" x2="198" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <text x="130" y="216" textAnchor="middle" className="tools-svg-dim">{widthText}</text>
            {/* Length callout */}
            <line x1="216" y1="24" x2="216" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="211" y1="24" x2="221" y2="24" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="211" y1="186" x2="221" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <text x="236" y="108" textAnchor="middle" className="tools-svg-dim" transform="rotate(-90 236 108)">{lengthText}</text>
            {/* Gusset callout */}
            {showGusset && (
              <text x="34" y="112" textAnchor="middle" className="tools-svg-accent">+{gussetText}</text>
            )}
          </svg>
        )}

        {bagType === "banana" && (
          <svg viewBox="0 0 260 220" className="tools-bag-svg" role="img" aria-label={bagTypeLabel(bagType)}>
            <defs>
              <linearGradient id="bagFillBanana" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#efe9fe" />
                <stop offset="100%" stopColor="#ddd2fb" />
              </linearGradient>
            </defs>
            {/* Rectangular bag body */}
            <rect
              x="62"
              y="26"
              width="136"
              height="160"
              rx="4"
              fill="url(#bagFillBanana)"
              stroke="#5b21b6"
              strokeWidth="2.4"
            />
            {/* Banana / die-cut oval handle (9x2 cm) */}
            <rect
              x="102"
              y="44"
              width="56"
              height="15"
              rx="7.5"
              fill="#ffffff"
              stroke="#5b21b6"
              strokeWidth="2"
            />
            {/* Reinforced patch hint */}
            <rect
              x="92"
              y="36"
              width="76"
              height="31"
              rx="4"
              fill="none"
              stroke="#7c3aed"
              strokeWidth="1"
              strokeDasharray="3 3"
              opacity="0.55"
            />
            {/* Side gusset fold lines */}
            {showGusset && (
              <>
                <line x1="78" y1="27" x2="78" y2="185" stroke="#6d28d9" strokeWidth="1.6" strokeDasharray="4 3" />
                <line x1="182" y1="27" x2="182" y2="185" stroke="#6d28d9" strokeWidth="1.6" strokeDasharray="4 3" />
                <path d="M62 186 L78 178 M198 186 L182 178" stroke="#6d28d9" strokeWidth="1.3" />
              </>
            )}
            {/* Width callout */}
            <line x1="62" y1="202" x2="198" y2="202" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="62" y1="197" x2="62" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="198" y1="197" x2="198" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <text x="130" y="216" textAnchor="middle" className="tools-svg-dim">{widthText}</text>
            {/* Length callout */}
            <line x1="216" y1="26" x2="216" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="211" y1="26" x2="221" y2="26" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="211" y1="186" x2="221" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <text x="236" y="108" textAnchor="middle" className="tools-svg-dim" transform="rotate(-90 236 108)">{lengthText}</text>
            {/* Gusset callout */}
            {showGusset && (
              <text x="34" y="112" textAnchor="middle" className="tools-svg-accent">+{gussetText}</text>
            )}
          </svg>
        )}

        {bagType === "trash" && (
          <svg viewBox="0 0 260 220" className="tools-bag-svg" role="img" aria-label={bagTypeLabel(bagType)}>
            <defs>
              <linearGradient id="bagFillTrash" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#475569" />
                <stop offset="100%" stopColor="#1e293b" />
              </linearGradient>
            </defs>
            {/* Heavy-duty trash / flat bag */}
            <path
              d="M66 24 H194 V186 H66 Z"
              fill="url(#bagFillTrash)"
              stroke="#0f172a"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            {/* Top open mouth highlight */}
            <path d="M66 24 Q130 32 194 24" fill="none" stroke="#94a3b8" strokeWidth="1.8" />
            {/* Gloss reflection */}
            <path d="M84 44 L84 164" stroke="#ffffff" strokeWidth="4" strokeLinecap="round" opacity="0.14" />
            {/* Side gusset fold lines */}
            {showGusset && (
              <>
                <line x1="82" y1="26" x2="82" y2="185" stroke="#cbd5e1" strokeWidth="1.6" strokeDasharray="4 3" />
                <line x1="178" y1="26" x2="178" y2="185" stroke="#cbd5e1" strokeWidth="1.6" strokeDasharray="4 3" />
              </>
            )}
            {/* Bottom seal */}
            <line x1="68" y1="180" x2="192" y2="180" stroke="#94a3b8" strokeWidth="1.2" strokeDasharray="3 2" />
            {/* Width callout */}
            <line x1="66" y1="202" x2="194" y2="202" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="66" y1="197" x2="66" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="194" y1="197" x2="194" y2="207" stroke="#1d3533" strokeWidth="1.4" />
            <text x="130" y="216" textAnchor="middle" className="tools-svg-dim">{widthText}</text>
            {/* Length callout */}
            <line x1="214" y1="24" x2="214" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="209" y1="24" x2="219" y2="24" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="209" y1="186" x2="219" y2="186" stroke="#1d3533" strokeWidth="1.4" />
            <text x="234" y="108" textAnchor="middle" className="tools-svg-dim" transform="rotate(-90 234 108)">{lengthText}</text>
            {showGusset && (
              <text x="34" y="112" textAnchor="middle" className="tools-svg-accent">+{gussetText}</text>
            )}
          </svg>
        )}

        {bagType === "table-cover" && (
          <svg viewBox="0 0 260 220" className="tools-bag-svg" role="img" aria-label={bagTypeLabel(bagType)}>
            <defs>
              <linearGradient id="sheetFill" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#fff7ed" />
                <stop offset="100%" stopColor="#fed7aa" />
              </linearGradient>
            </defs>
            {/* Open single-layer table cover sheet with folded corner */}
            <path
              d="M36 52 H200 L224 76 V174 H36 Z"
              fill="url(#sheetFill)"
              stroke="#c2410c"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            <path d="M200 52 V76 H224 Z" fill="#fdba74" stroke="#c2410c" strokeWidth="1.8" strokeLinejoin="round" />
            {/* Decorative pattern lines */}
            <rect x="48" y="64" width="144" height="98" fill="none" stroke="#ea580c" strokeWidth="1" strokeDasharray="4 4" opacity="0.55" />
            <text x="120" y="118" textAnchor="middle" className="tools-svg-accent" style={{ fill: "#9a3412" }}>
              {tx("شريحة مفتوحة · طبقة واحدة", "Open Sheet · 1 Layer")}
            </text>
            {/* Width callout */}
            <line x1="36" y1="194" x2="224" y2="194" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="36" y1="189" x2="36" y2="199" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="224" y1="189" x2="224" y2="199" stroke="#1d3533" strokeWidth="1.4" />
            <text x="130" y="210" textAnchor="middle" className="tools-svg-dim">{widthText}</text>
            {/* Length callout */}
            <line x1="238" y1="52" x2="238" y2="174" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="233" y1="52" x2="243" y2="52" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="233" y1="174" x2="243" y2="174" stroke="#1d3533" strokeWidth="1.4" />
            <text x="252" y="115" textAnchor="middle" className="tools-svg-dim" transform="rotate(-90 252 115)">{lengthText}</text>
          </svg>
        )}

        {(bagType === "roll-tube" || bagType === "roll-sheet") && (
          <svg viewBox="0 0 260 220" className="tools-bag-svg" role="img" aria-label={bagTypeLabel(bagType)}>
            <defs>
              <linearGradient id="rollCyl" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#d8f0e6" />
                <stop offset="50%" stopColor="#f2fbf7" />
                <stop offset="100%" stopColor="#a7d7c5" />
              </linearGradient>
            </defs>
            {/* Unrolled film tail */}
            {bagType === "roll-tube" ? (
              <>
                <path d="M56 128 H172 L212 162 H96 Z" fill="#c7e8da" stroke="#0f766e" strokeWidth="1.8" strokeLinejoin="round" />
                <path d="M56 120 H172 L212 152 H96 Z" fill="#e6f7f0" stroke="#0f766e" strokeWidth="2" strokeLinejoin="round" />
              </>
            ) : (
              <path d="M56 124 H172 L212 158 H96 Z" fill="#e6f7f0" stroke="#0f766e" strokeWidth="2" strokeLinejoin="round" />
            )}
            {/* Cylindrical roll body */}
            <path
              d="M56 44 H172 A24 42 0 0 1 172 128 H56 A24 42 0 0 1 56 44 Z"
              fill="url(#rollCyl)"
              stroke="#28594d"
              strokeWidth="2.3"
            />
            {/* Right end ellipse + cardboard core */}
            <ellipse cx="172" cy="86" rx="22" ry="42" fill="#e9f5ef" stroke="#28594d" strokeWidth="2.2" />
            <ellipse cx="172" cy="86" rx="11" ry="21" fill="#d6b48c" stroke="#8c6239" strokeWidth="1.8" />
            <ellipse cx="172" cy="86" rx="6" ry="12" fill="#ffffff" stroke="#8c6239" strokeWidth="1.3" />
            {/* Width callout across roll face */}
            <line x1="56" y1="26" x2="172" y2="26" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="56" y1="21" x2="56" y2="31" stroke="#1d3533" strokeWidth="1.4" />
            <line x1="172" y1="21" x2="172" y2="31" stroke="#1d3533" strokeWidth="1.4" />
            <text x="114" y="18" textAnchor="middle" className="tools-svg-dim">{widthText}</text>
            {/* Layer caption */}
            <text x="130" y="196" textAnchor="middle" className="tools-svg-accent">
              {bagType === "roll-tube"
                ? tx("رول أنبوبي · طبقتان (وزن لكل متر طولي)", "Tubular Roll · 2 Layers (g/m)")
                : tx("رول شريحة · طبقة واحدة (وزن لكل متر طولي)", "Flat Sheet Roll · 1 Layer (g/m)")}
            </text>
          </svg>
        )}
      </div>

      <div className="tools-bag-preview-specs">
        <span>{tx("العرض", "W")}: <b>{widthText}</b></span>
        {!isRoll && <span>{tx("الطول", "L")}: <b>{lengthText}</b></span>}
        {bagTypeUsesGusset(bagType) && <span>{tx("الدخلة", "Gusset")}: <b>{gussetText}</b></span>}
      </div>
    </div>
  );
}
