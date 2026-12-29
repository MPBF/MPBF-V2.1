import { ContactShadows, Environment, Lightformer, OrbitControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { CanvasTexture, DoubleSide, SRGBColorSpace, type Group, type Texture } from "three";
import { contentBase, contentsFit, filmOpacity, itemSize, type Design, type StudioConfig } from "../../../../shared/studio";
import { buildBag } from "./bag-geometry";
import { BagPlay, BagPlayControls, useBagPlay, type BagPlayState } from "./bag-interaction";
import { cutPath, renderPrint } from "./util";

export type Lighting = { key: number; fill: number; back: number; ambient: number; angle: number; kelvin: number; shadow?: number };
export const PRESETS: Record<string, { label: [string, string]; background: string; lighting: Lighting }> = {
  neutral: { label: ["محايدة", "Neutral"], background: "#e9ecea", lighting: { key: 1.6, fill: 0.7, back: 0.6, ambient: 0.7, angle: 35, kelvin: 6000 } },
  commercial: { label: ["تصوير تجاري", "Commercial"], background: "#ffffff", lighting: { key: 2.2, fill: 1, back: 0.9, ambient: 0.8, angle: 45, kelvin: 5400 } },
  transparency: { label: ["فحص الشفافية", "Transparency"], background: "#111111", lighting: { key: 0.5, fill: 0.3, back: 3, ambient: 0.35, angle: 10, kelvin: 6500 } },
  surface: { label: ["فحص السطح والطباعة", "Surface and print"], background: "#8a8f8d", lighting: { key: 2.8, fill: 0.2, back: 0.3, ambient: 0.45, angle: 78, kelvin: 5000 } },
};

/** Approximate colour of a black body, good enough for a preview light. */
function kelvinColor(kelvin: number) {
  const t = kelvin / 100, clamp = (v: number) => Math.round(Math.min(255, Math.max(0, v)));
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return `rgb(${clamp(r)},${clamp(g)},${clamp(b)})`;
}

function canvasTexture(canvas: HTMLCanvasElement) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function usePrint(d: Design, side: "front" | "back") {
  const [texture, setTexture] = useState<Texture | null>(null);
  const invalidate = useThree(state => state.invalidate);
  const items = d[side];
  useEffect(() => {
    let alive = true;
    if (!items.length) { setTexture(null); return; }
    void renderPrint(d, items, d.whiteBase).then(canvas => { if (alive) setTexture(canvasTexture(canvas)); });
    return () => { alive = false; };
  }, [items, d.width, d.length, d.type, d.cutWidth, d.cutDepth, d.cutTop, d.whiteBase]);
  useEffect(() => { invalidate(); return () => texture?.dispose(); }, [texture, invalidate]);
  return texture;
}

/** Alpha mask that makes the grip hole a real opening, and recycled speckles. */
function useSurfaceMaps(d: Design) {
  const mask = useMemo(() => {
    if (d.type !== "diecut") return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1024;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 1024, 1024);
    context.scale(1024 / (d.width * 10), 1024 / (d.length * 10));
    context.fillStyle = "#000";
    context.beginPath();
    cutPath(context, d);
    context.fill();
    return new CanvasTexture(canvas);
  }, [d.type, d.width, d.length, d.cutWidth, d.cutDepth, d.cutTop]);
  const speckle = useMemo(() => {
    if (!d.speckles || !d.resin.startsWith("R_")) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 900; i++) {
      context.fillStyle = `rgba(60,55,45,${0.15 + (i % 5) * 0.09})`;
      context.fillRect((i * 193.7) % 512, (i * 431.3 + i * i * 0.17) % 512, 1 + (i % 3), 1 + (i % 2));
    }
    return canvasTexture(canvas);
  }, [d.speckles, d.resin]);
  useEffect(() => () => mask?.dispose(), [mask]);
  useEffect(() => () => speckle?.dispose(), [speckle]);
  return { mask, speckle };
}

/** A take-away cup with lid and straw, all inside the given height. */
function Cup({ x, base, r, h, color }: { x: number; base: number; r: number; h: number; color: string }) {
  return <group position={[x, base, 0]}>
    <mesh position={[0, h * 0.39, 0]}><cylinderGeometry args={[r * 0.93, r * 0.68, h * 0.78, 32]} /><meshStandardMaterial color={color} roughness={0.6} /></mesh>
    <mesh position={[0, h * 0.4, 0]}><cylinderGeometry args={[r * 0.87, r * 0.79, h * 0.27, 32]} /><meshStandardMaterial color="#6b4a2f" roughness={0.85} /></mesh>
    <mesh position={[0, h * 0.81, 0]}><cylinderGeometry args={[r * 0.9, r * 0.98, h * 0.06, 32]} /><meshStandardMaterial color="#f7f7f5" roughness={0.35} /></mesh>
    <mesh position={[r * 0.3, h * 0.91, 0]} rotation={[0, 0, -0.14]}><cylinderGeometry args={[r * 0.08, r * 0.08, h * 0.17, 12]} /><meshStandardMaterial color="#c2410c" /></mesh>
  </group>;
}

function ContentsMeshes({ d }: { d: Design }) {
  const c = d.contents;
  if (c.kind === "none" || !contentsFit(d)) return null;
  const base = contentBase(d);
  if (c.kind === "trash") {
    const size = itemSize(c);
    return <>{Array.from({ length: Math.min(40, c.count * 4) }, (_, i) => {
      const r = (Math.min(size.w, size.d, size.h) / 2) * (0.5 + ((i * 7) % 5) / 12);
      const place = (half: number, t: number) => t * Math.max(0, half - r);
      return <mesh key={i} position={[place(size.w / 2, Math.sin(i * 2.4)), base + r + ((i * 0.618) % 1) * Math.max(0, size.h - 2 * r), place(size.d / 2, Math.cos(i * 1.7))]} rotation={[i, i * 2, i * 3]}>
        <dodecahedronGeometry args={[r, 0]} /><meshStandardMaterial color={i % 3 ? c.color : "#8c8f86"} roughness={0.9} flatShading />
      </mesh>;
    })}</>;
  }
  if (c.kind === "drink") return <>{Array.from({ length: c.count }, (_, i) =>
    <Cup key={i} x={(i + 0.5 - c.count / 2) * c.width} base={base} r={c.width / 2} h={c.height} color={c.color} />)}</>;
  const { w, d: depth, h } = itemSize(c);
  return <>{Array.from({ length: c.count }, (_, i) => <mesh key={i} position={[0, base + h / 2 + i * h, 0]}
    rotation={c.kind === "cylinder" && c.lying ? [0, 0, Math.PI / 2] : [0, 0, 0]}>
    {(c.kind === "box" || c.kind === "sandwich") && <boxGeometry args={[w * 0.995, h * 0.985, depth * 0.995]} />}
    {c.kind === "cylinder" && <cylinderGeometry args={[c.width / 2, c.width / 2, c.height * 0.985, 40]} />}
    <meshStandardMaterial color={c.color} roughness={0.65} />
  </mesh>)}</>;
}

/** The bag is fitted into 10 scene units on its longest side and centred vertically. */
const bagScale = (d: Design) => 10 / Math.max(d.length, d.width);

function Bag({ d, config, play }: { d: Design; config: StudioConfig; play: BagPlayState }) {
  const bag = useMemo(() => buildBag(d), [d.type, d.resin, d.width, d.length, d.gussetLeft, d.gussetRight, d.cutWidth, d.cutDepth, d.cutTop, d.contents]);
  useEffect(() => () => [...bag.front, ...bag.back, ...bag.folds].forEach(g => g.dispose()), [bag]);
  const geometries = useMemo(() => [...bag.front, ...bag.back, ...bag.folds], [bag]);
  const contents = useRef<Group>(null);
  const front = usePrint(d, "front"), back = usePrint(d, "back");
  const { mask, speckle } = useSurfaceMaps(d);
  const opacity = filmOpacity(d, config);
  const roughness = Math.min(1, config.materials[d.resin].roughness * (1.45 - d.gloss * 0.9));
  const film = (alphaMap: Texture | null) => <meshPhysicalMaterial key={`${alphaMap?.uuid}-${speckle?.uuid}`} color={d.color} map={speckle} alphaMap={alphaMap}
    alphaTest={0.02} roughness={roughness} metalness={0} ior={1.5} clearcoat={d.gloss * 0.4} transparent opacity={opacity} depthWrite={opacity > 0.9} side={DoubleSide} />;
  const ink = (map: Texture) => <meshPhysicalMaterial key={map.uuid} map={map} transparent opacity={d.whiteBase ? 1 : 0.88} alphaTest={0.02}
    roughness={roughness} metalness={0} side={DoubleSide} depthWrite={false} polygonOffset polygonOffsetFactor={-4} />;
  const scale = bagScale(d);
  return <group scale={scale} position={[0, -(d.length * scale) / 2, 0]}>
    <BagPlay design={d} geometries={geometries} scale={scale} play={play} contents={contents}>
    <group ref={contents}><ContentsMeshes d={d} /></group>
    {[{ parts: bag.front, print: front }, { parts: bag.back, print: back }].map((face, side) => face.parts.map((geometry, i) =>
      <group key={`${side}-${i}`}>
        <mesh geometry={geometry} renderOrder={side ? 1 : 3}>{film(mask)}</mesh>
        {face.print && <mesh geometry={geometry} renderOrder={side ? 2 : 4}>{ink(face.print)}</mesh>}
      </group>))}
    {bag.folds.map((geometry, i) => <mesh key={i} geometry={geometry} renderOrder={2}>{film(null)}</mesh>)}
    </BagPlay>
  </group>;
}

/** Zooms out on tall, narrow stages so a wide bag stays whole. */
function FitWidth({ width }: { width: number }) {
  const { camera, size, invalidate } = useThree();
  useEffect(() => {
    camera.zoom = Math.min(1, (12.4 * size.width) / size.height / (width * 1.12));
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, size.width, size.height, width, invalidate]);
  return null;
}

export type Snapshot = (transparent: boolean) => string;

function Capture({ onReady, background }: { onReady: (capture: Snapshot) => void; background: string }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => onReady(transparent => {
    gl.render(scene, camera);
    if (transparent) return gl.domElement.toDataURL("image/png");
    const source = gl.domElement, scale = Math.min(1, 900 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(source.width * scale); canvas.height = Math.round(source.height * scale);
    const context = canvas.getContext("2d")!;
    // Same backdrop the customer sees, so the downloaded image matches the preview.
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  }), [gl, scene, camera, onReady, background]);
  return null;
}

export default function BagScene({ design, config, lighting, background, resetKey, onReady, interactive = false }: {
  interactive?: boolean; design: Design; config: StudioConfig; lighting: Lighting; background: string; resetKey: number; onReady: (capture: Snapshot) => void;
}) {
  const color = kelvinColor(lighting.kelvin), angle = (lighting.angle * Math.PI) / 180;
  // The shadow follows the bag's bottom edge; a wide, short bag would otherwise float above it.
  const floor = -(design.length * bagScale(design)) / 2 - 0.4;
  const play = useBagPlay();
  return <div className="studio-stage" style={{ background, position: "relative" }}>
    <Canvas key={resetKey} frameloop="demand" dpr={[1, 2]} camera={{ position: [3, 1.5, 17], fov: 40 }}
      gl={{ preserveDrawingBuffer: true, alpha: true, antialias: true }}>
      <ambientLight intensity={lighting.ambient} color={color} />
      <directionalLight position={[Math.sin(angle) * 10, 6, Math.cos(angle) * 10]} intensity={lighting.key} color={color} />
      <directionalLight position={[-Math.cos(angle) * 10, 1, 5]} intensity={lighting.fill} color={color} />
      <directionalLight position={[0, 4, -10]} intensity={lighting.back} color={color} />
      <Environment resolution={128}>
        <Lightformer intensity={lighting.key * 0.6} position={[4, 3, 6]} scale={[3, 8, 1]} color={color} />
        <Lightformer intensity={lighting.fill * 0.5} position={[-6, 1, 3]} scale={[2, 8, 1]} color={color} />
        <Lightformer intensity={lighting.back * 0.5} position={[0, 2, -7]} scale={[8, 6, 1]} color={color} />
      </Environment>
      <FitWidth width={design.width * bagScale(design)} />
      <Bag d={design} config={config} play={play} />
      <ContactShadows position={[0, floor, 0]} opacity={lighting.shadow ?? 0.3} scale={16} blur={2.4} far={6} />
      <OrbitControls makeDefault enableDamping={false} minDistance={5} maxDistance={40} />
      <Capture onReady={onReady} background={background} />
    </Canvas>
    {interactive && <BagPlayControls play={play} design={design} />}
  </div>;
}
