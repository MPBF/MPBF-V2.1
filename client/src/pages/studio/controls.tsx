import { contentsFit, containContents, type Design } from "../../../../shared/studio";
import { num } from "./util";

/** Applies a change, keeping dependent measures and contents inside the bag. */
export function fitDesign(design: Design, change: Partial<Design>) {
  const next = { ...design, ...change };
  const half = Math.floor(next.width) / 2;
  next.gussetLeft = Math.min(next.gussetLeft, half);
  next.gussetRight = Math.min(next.gussetRight, half);
  next.cutWidth = Math.min(next.cutWidth, Math.floor((next.width - (next.type === "diecut" ? 6 : 5)) * 2) / 2);
  next.cutDepth = Math.min(next.cutDepth, Math.floor(next.length * 0.9) / 2);
  const contents = containContents(next);
  const shrunk = !contentsFit(next) && JSON.stringify(contents) !== JSON.stringify(next.contents);
  return { design: { ...next, contents }, shrunk };
}

/** Bounded slider with fine-step buttons; no typed values. */
export function Measure({ label, value, min, max, step = 0.5, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void;
}) {
  const low = Math.min(min, value), high = Math.max(max, low);
  const move = (v: number) => onChange(Math.min(high, Math.max(low, Math.round(v / step) * step)));
  return <div className="studio-measure">
    <span>{label}<b>{num(value, 1)}</b></span>
    <div>
      <button type="button" aria-label={`${label} -`} onClick={() => move(value - step)} disabled={value <= low}>−</button>
      <input type="range" aria-label={label} min={low} max={high} step={step} value={value} onChange={e => move(Number(e.target.value))} />
      <button type="button" aria-label={`${label} +`} onClick={() => move(value + step)} disabled={value >= high}>+</button>
    </div>
  </div>;
}
