import { contentsFit, containContents, shapeRanges, type Design } from "../../../../shared/studio";
import { num } from "./util";

/** Applies a change, keeping dependent measures and contents inside the bag. */
export function fitDesign(design: Design, change: Partial<Design>) {
  const next = { ...design, ...change };
  // Same limits the sliders use (geometry only, factory rules are not forced here).
  const gusset = shapeRanges(next).gusset.max;
  next.gussetLeft = Math.min(next.gussetLeft, gusset);
  next.gussetRight = Math.min(next.gussetRight, gusset);
  next.cutWidth = Math.min(next.cutWidth, shapeRanges(next).cutWidth.max);
  if (next.type === "diecut") next.cutTop = Math.min(next.cutTop, Math.max(2, Math.floor((next.length / 2 - 2) * 2) / 2));
  next.cutDepth = Math.min(next.cutDepth, shapeRanges(next).cutDepth.max);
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
