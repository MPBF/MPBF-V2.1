import { BufferGeometry, Float32BufferAttribute } from "three";
import { fitContents, hasSideGusset, isHd, itemSize, type Design } from "../../../../shared/studio";

const smooth = (t: number) => { const v = Math.min(1, Math.max(0, t)); return v * v * (3 - 2 * v); };
const lattice = (i: number, j: number) => { const h = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return (h - Math.floor(h)) * 2 - 1; };
function noise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
  return lattice(i, j) * (1 - u) * (1 - v) + lattice(i + 1, j) * u * (1 - v) + lattice(i, j + 1) * (1 - u) * v + lattice(i + 1, j + 1) * u * v;
}

/** Parametric sheet: `point(u, v)` returns position and UV. */
function sheet(columns: number, rows: number, point: (u: number, v: number) => number[]) {
  const position: number[] = [], uv: number[] = [], index: number[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
    const p = point(i / columns, j / rows);
    position.push(p[0], p[1], p[2]);
    uv.push(p[3], p[4]);
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const a = j * (columns + 1) + i, b = a + 1, c = a + columns + 1;
    index.push(a, b, c, b, c + 1, c);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

export function openingDepth(d: Design) {
  const gusset = hasSideGusset(d.type) ? Math.min(d.gussetLeft, d.gussetRight) : 0;
  let depth = gusset > 0 ? gusset * 0.9 : Math.max(d.width * 0.07, d.gussetBottom);
  // Contents expand the preview within what the film allows; items keep their real size.
  if (d.contents.kind !== "none") {
    const wanted = d.contents.kind === "trash" ? d.contents.depth || d.width * 0.4 : itemSize(d.contents).d * 1.06;
    if (d.contents.kind === "trash" || fitContents(d).status === "fits") depth = Math.max(depth, wanted);
  }
  return Math.min(depth, gusset > 0 ? gusset * 1.96 : d.width * 0.6);
}

/** Thin two-sided film in centimetres, origin at the bottom centre. */
export function buildBag(d: Design) {
  const W = d.width, L = d.length, D = openingDepth(d);
  const gl = hasSideGusset(d.type) ? d.gussetLeft : 0, gr = hasSideGusset(d.type) ? d.gussetRight : 0;
  const b = d.gussetBottom, hd = isHd(d.resin);
  const depthAt = (y: number) => {
    const bottom = b > 0 ? Math.min(D, b * 1.9) : 0;
    let depth = bottom + (D - bottom) * smooth(y / (L * 0.28));
    if (d.type === "tshirt") depth *= 1 - 0.97 * smooth((y - (L - d.cutDepth)) / d.cutDepth);
    else depth *= 1 - (d.contents.kind === "none" ? 0.25 : 0.4) * smooth((y - L * 0.75) / (L * 0.25));
    return depth;
  };
  // Smooth value noise: HDPE creases are finer and sharper, LDPE rounder.
  const amplitude = hd ? 0.13 : 0.1, size = hd ? 3.2 : 6;
  const wrinkle = (x: number, y: number, seed: number) => amplitude *
    (noise(x / size + seed, y / (size * 1.8)) + (hd ? 0.5 : 0.2) * noise((x + y) / (size * 0.45), (y - x) / size + seed));
  const faceZ = (x: number, y: number, side: 1 | -1) => {
    const u = (x / W) * 2, depth = depthAt(y);
    const shape = gl > 0 || gr > 0 ? depth / 2 + depth * 0.08 * (1 - u * u) : (depth / 2) * Math.sqrt(Math.max(0, 1 - u ** 4));
    const fade = Math.max(0, 1 - u ** 8) * Math.min(1, y / 3);
    return side * (Math.max(0.02, shape + wrinkle(x, y, side * 1.7) * fade * Math.min(1, depth + 0.3)));
  };
  const half = d.cutWidth / 2, round = Math.min(half, d.cutDepth);
  const topAt = (x: number) => d.type === "tshirt" && Math.abs(x) <= half + 1e-6
    ? L - (d.cutDepth - round) - round * Math.sqrt(Math.max(0, 1 - (x / half) ** 2)) : L;
  const segments: [number, number, boolean][] = d.type === "tshirt"
    ? [[-W / 2, -half, false], [-half, half, true], [half, W / 2, false]] : [[-W / 2, W / 2, false]];
  const face = (side: 1 | -1) => segments.map(([from, to, mouth]) => sheet(mouth || segments.length === 1 ? 64 : 24, 140, (u, v) => {
    const x = from + (to - from) * u, y = v * (mouth ? topAt(x) : L);
    return [x, y, faceZ(x, y, side), side === 1 ? (x + W / 2) / W : (W / 2 - x) / W, y / L];
  }));
  const folds: BufferGeometry[] = [];
  for (const [g, sign] of [[gl, -1], [gr, 1]] as const) if (g > 0) folds.push(sheet(2, 90, (u, v) => {
    const y = v * L, z = Math.min(g, depthAt(y) / 2);
    const x = u === 0.5 ? W / 2 - Math.sqrt(Math.max(0, g * g - z * z)) : W / 2;
    return [sign * x, y, u === 0 ? Math.max(z, 0.02) : u === 1 ? -Math.max(z, 0.02) : 0, 0, 0];
  }));
  if (b > 0) folds.push(sheet(64, 2, (u, v) => {
    const x = -W / 2 + W * u, z = v === 0.5 ? 0 : faceZ(x, 0, v === 0 ? 1 : -1);
    const lift = v === 0.5 ? Math.sqrt(Math.max(0, b * b - faceZ(x, 0, 1) ** 2)) : 0;
    return [x, lift, z, 0, 0];
  }));
  return { front: face(1), back: face(-1), folds, depth: D, depthAt };
}
