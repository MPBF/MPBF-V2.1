import {
  Barcode,
  Calculator,
  Clock,
  DollarSign,
  Droplets,
  FlaskConical,
  Layers,
  Palette,
  Ruler,
  Wrench,
} from "lucide-react";
import { useCallback, useState } from "react";
import "../notifications.css";
import "./tools.css";
import BarcodeStudioTool from "./BarcodeStudioTool";
import CostPlanningTools, { type CostToolId } from "./CostPlanningTools";
import FilmBagTools, { type FilmToolId } from "./FilmBagTools";
import PrintColorTools, { type PrintToolId } from "./PrintColorTools";
import { tx, type SharedBagContext } from "./tools-physics";

type CategoryId = "film" | "print" | "cost" | "barcode";
type ToolId = FilmToolId | PrintToolId | CostToolId | "barcode";

type Props = {
  user: { permissions?: string[] };
};

export default function ToolsPage({ user }: Props) {
  const isAdmin = Boolean(user.permissions?.includes("admin"));
  const [category, setCategory] = useState<CategoryId>("film");
  const [tool, setTool] = useState<ToolId>("bag-weight");
  const [sharedBag, setSharedBag] = useState<SharedBagContext | null>(null);

  const handleShareBag = useCallback((ctx: SharedBagContext) => {
    setSharedBag(ctx);
  }, []);

  if (!isAdmin) {
    return (
      <div className="error" role="alert">
        {tx("صفحة الأدوات مخصصة لمدير النظام فقط.", "The Tools page is restricted to administrators.")}
      </div>
    );
  }

  const categories: {
    id: CategoryId;
    title: string;
    subtitle: string;
    Icon: typeof Calculator;
    defaultTool: ToolId;
    tools: { id: ToolId; label: string; Icon: typeof Calculator }[];
  }[] = [
    {
      id: "film",
      title: tx("حسابات الأكياس والفيلم", "Film & Bag Calculations"),
      subtitle: tx("وزن الكيس · الرول · السماكة", "Bag Weight · Roll · Thickness"),
      Icon: Calculator,
      defaultTool: "bag-weight",
      tools: [
        { id: "bag-weight", label: tx("حاسبة وزن الكيس", "Bag Weight"), Icon: Calculator },
        { id: "roll", label: tx("حاسبة الرول", "Roll Calculator"), Icon: Layers },
        { id: "thickness", label: tx("محول السماكة", "Thickness & GSM"), Icon: Ruler },
      ],
    },
    {
      id: "print",
      title: tx("الطباعة والألوان", "Printing & Colors"),
      subtitle: tx("استخراج الألوان · الخلط · الحبر", "Extract · Mix · Ink Usage"),
      Icon: Palette,
      defaultTool: "colors",
      tools: [
        { id: "colors", label: tx("استخراج الألوان", "Color Extractor"), Icon: Palette },
        { id: "color-mix", label: tx("خلط الألوان", "Color Mixer"), Icon: Palette },
        { id: "ink-usage", label: tx("استهلاك الحبر", "Ink Usage"), Icon: Droplets },
      ],
    },
    {
      id: "cost",
      title: tx("التكاليف والإنتاج والخلطات", "Costing, Time & Blends"),
      subtitle: tx("التسعير · BOM · الزمن · الخلطات", "Cost · BOM · Time · Blends"),
      Icon: DollarSign,
      defaultTool: "order-cost",
      tools: [
        { id: "order-cost", label: tx("تكلفة الطلبية", "Quick Cost"), Icon: DollarSign },
        { id: "order-cost-advanced", label: tx("التكلفة المتقدمة BOM", "Advanced BOM"), Icon: DollarSign },
        { id: "job-time", label: tx("زمن التشغيل", "Job Time"), Icon: Clock },
        { id: "blends", label: tx("الخلطات التجريبية", "Exp. Blends"), Icon: FlaskConical },
      ],
    },
    {
      id: "barcode",
      title: tx("الباركود والملصقات", "Barcodes & Labels"),
      subtitle: tx("1D · QR · تسلسل · Zebra & A4", "1D · QR · Batch · Zebra & A4"),
      Icon: Barcode,
      defaultTool: "barcode",
      tools: [
        { id: "barcode", label: tx("استوديو الباركود وـ QR", "Barcode & QR Studio"), Icon: Barcode },
      ],
    },
  ];

  const activeCategory = categories.find((c) => c.id === category) || categories[0];

  const selectCategory = (cat: (typeof categories)[number]) => {
    setCategory(cat.id);
    if (!cat.tools.some((t) => t.id === tool)) {
      setTool(cat.defaultTool);
    }
  };

  return (
    <div className="tools-page">
      <header className="notify-hero">
        <div className="notify-hero-copy">
          <div className="eyebrow">{tx("أدوات تصنيع البلاستيك · للإدارة فقط", "ADMIN PRODUCTION TOOLKIT")}</div>
          <h2>{tx("الأدوات", "Tools")}</h2>
          <p>
            {tx(
              "11 أداة هندسية وإنتاجية مصنفة لحساب الأوزان والفيلم والألوان والتكاليف وزمن التشغيل والخلطات التجريبية والباركود مع طباعة فورية بشعار المصنع.",
              "11 categorized plastic manufacturing tools for weights, film rolls, ink colors, costing, job planning, experimental blends, and barcode labels with factory-branded printing.",
            )}
          </p>
        </div>
        <div className="notify-hero-mark" aria-hidden="true">
          <Wrench size={28} />
        </div>
      </header>

      {/* Category Cards */}
      <div className="tools-cat-bar" role="tablist" aria-label={tx("تصنيفات الأدوات", "Tool categories")}>
        {categories.map((cat) => {
          const Icon = cat.Icon;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={category === cat.id}
              className="tools-cat-card"
              onClick={() => selectCategory(cat)}
            >
              <span className="tools-cat-icon"><Icon size={18} /></span>
              <div>
                <strong>{cat.title}</strong>
                <small>{cat.subtitle}</small>
              </div>
            </button>
          );
        })}
      </div>

      {/* Tools inside selected category */}
      {activeCategory.tools.length > 1 && (
        <div className="notify-subtabs" role="tablist" aria-label={activeCategory.title}>
          {activeCategory.tools.map((t) => {
            const Icon = t.Icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tool === t.id}
                onClick={() => setTool(t.id)}
              >
                <Icon size={15} />
                {t.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Active Tool Workspace */}
      <section className="notify-panel">
        <div className="notify-panel-body">
          {category === "film" && (
            <FilmBagTools activeTool={tool as FilmToolId} onShareBag={handleShareBag} />
          )}
          {category === "print" && (
            <PrintColorTools activeTool={tool as PrintToolId} sharedBag={sharedBag} />
          )}
          {category === "cost" && (
            <CostPlanningTools activeTool={tool as CostToolId} sharedBag={sharedBag} />
          )}
          {category === "barcode" && <BarcodeStudioTool />}
        </div>
      </section>
    </div>
  );
}
