/**
 * "Touch and carry" play for the bag preview: finger dents, a hand lifting the bag, and synthesized plastic sounds.
 * Everything about it lives here; BagScene only mounts <BagPlay> around the bag and <BagPlayControls> over the stage.
 * It is a visual and audible impression, not a strength or load test.
 */
import { useFrame, useThree } from "@react-three/fiber";
import { Hand, ShoppingBag, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Raycaster, Vector2, Vector3, type BufferGeometry, type Group } from "three";
import { contentBase, contentsFit, isHd, itemSize, stackHeight, type Design } from "../../../../shared/studio";
import { tx } from "./util";
import "./bag-interaction.css";

/** Values to tune. Lengths are centimetres unless stated. */
const TUNE = {
  dent: { radius: 0.2 /* of bag width */, depth: 0.7 /* of radius */, stiffness: 190, damping: 13 },
  lift: { height: 0.35 /* scene units */, stiffness: 60, damping: 11 },
  swing: { perPixel: 0.004, max: 0.3, stiffness: 28, damping: 2.2 },
  sound: { volume: 0.9 },
};

export type PlayMode = "off" | "touch" | "carry";

/* ------------------------------------------------------------------ sound */

/** Sparse decaying clicks sound like film being handled: HDPE is dense and crisp, LDPE sparse and soft. */
function createSound() {
  let context: AudioContext | null = null, muted = false, current: boolean | null = null;
  let source: AudioBufferSourceNode | null = null, gain: GainNode;
  const prepare = (hd: boolean) => {
    if (muted) return null;
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume();
    if (current === hd) return context;
    current = hd;
    source?.stop();
    const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate), data = buffer.getChannelData(0);
    let envelope = 0;
    for (let i = 0; i < data.length; i++) {
      if (Math.random() < (hd ? 0.004 : 0.0016)) envelope = 0.25 + Math.random() * 0.75;
      envelope *= hd ? 0.985 : 0.994;
      data[i] = (Math.random() * 2 - 1) * (envelope + 0.025);
    }
    const high = context.createBiquadFilter(), low = context.createBiquadFilter();
    high.type = "highpass"; high.frequency.value = hd ? 2200 : 500;
    low.type = "lowpass"; low.frequency.value = hd ? 9000 : 2800;
    gain = context.createGain(); gain.gain.value = 0;
    source = context.createBufferSource(); source.buffer = buffer; source.loop = true;
    source.connect(high).connect(low).connect(gain).connect(context.destination);
    source.start();
    return context;
  };
  return {
    /** A short rustle, `strength` 0..1, fading over `length` seconds. */
    rustle(hd: boolean, strength: number, length = 0.08) {
      const audio = prepare(hd);
      if (!audio) return;
      const now = audio.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(Math.min(1, strength) * TUNE.sound.volume, now, 0.012);
      gain.gain.setTargetAtTime(0, now + length, length * 0.8);
    },
    /** The soft knock of the contents settling when lifted. */
    thud(hd: boolean) {
      const audio = prepare(hd);
      if (!audio) return;
      const now = audio.currentTime, tone = audio.createOscillator(), level = audio.createGain();
      tone.frequency.setValueAtTime(120, now);
      tone.frequency.exponentialRampToValueAtTime(55, now + 0.18);
      level.gain.setValueAtTime(0.35, now);
      level.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      tone.connect(level).connect(audio.destination);
      tone.start(now); tone.stop(now + 0.25);
    },
    mute(value: boolean) { muted = value; if (value) void context?.suspend(); },
    close() { void context?.close(); context = null; source = null; current = null; },
  };
}

export type BagPlayState = ReturnType<typeof useBagPlay>;
export function useBagPlay() {
  const [mode, setMode] = useState<PlayMode>("off");
  const [muted, setMuted] = useState(false);
  const sound = useMemo(createSound, []);
  useEffect(() => () => sound.close(), [sound]);
  return {
    mode, muted, sound,
    // Browsers only allow audio to start from a tap, so it is woken here.
    choose(next: PlayMode, hd: boolean) { const value = mode === next ? "off" : next; setMode(value); if (value !== "off") sound.rustle(hd, value === "carry" ? 1 : 0.4, value === "carry" ? 0.35 : 0.1); },
    toggleMute() { sound.mute(!muted); setMuted(!muted); },
  };
}

export function BagPlayControls({ play, design }: { play: BagPlayState; design: Design }) {
  const hd = isHd(design.resin);
  const button = (mode: PlayMode, label: string, hint: string, Icon: typeof Hand) =>
    <button type="button" aria-pressed={play.mode === mode} title={hint} onClick={() => play.choose(mode, hd)}><Icon size={18} aria-hidden="true" />{label}</button>;
  return <div className="bag-play" dir={tx("rtl", "ltr")}>
    {button("touch", tx("المس", "Touch"), tx("اضغط واسحب على الكيس", "Press and drag on the bag"), Hand)}
    {button("carry", tx("احمل", "Carry"), tx("اسحب لتحريك الكيس", "Drag to swing the bag"), ShoppingBag)}
    {play.mode !== "off" && <button type="button" aria-pressed={play.muted} title={tx("كتم الصوت", "Mute")} aria-label={tx("كتم الصوت", "Mute")} onClick={play.toggleMute}>
      {play.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>}
  </div>;
}

/* ------------------------------------------------------------------ hand */

/** A simplified hand closed around the handles; the origin is the point it holds. */
function HoldingHand() {
  const skin = <meshStandardMaterial color="#c9977a" roughness={0.75} />;
  return <group>
    {[-2.55, -0.85, 0.85, 2.55].map(x => <mesh key={x} position={[x, 0.3, 0]} rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[1.5, 0.8, 12, 28, Math.PI * 1.45]} />{skin}</mesh>)}
    <mesh position={[0, 2.5, -1.7]} scale={[1.45, 1, 0.6]}><sphereGeometry args={[3, 24, 16]} />{skin}</mesh>
    <mesh position={[-3.3, 1.2, 0.9]} rotation={[0.5, 0, -0.75]}><capsuleGeometry args={[0.95, 3.2, 6, 14]} />{skin}</mesh>
    <mesh position={[1.2, 25, -2]} rotation={[0, 0, -0.04]}><cylinderGeometry args={[3.6, 2.7, 44, 24]} />{skin}</mesh>
  </group>;
}

/* ------------------------------------------------------------------ motion */

const smooth = (t: number) => { const v = Math.min(1, Math.max(0, t)); return v * v * (3 - 2 * v); };
type Spring = { value: number; speed: number };
/** Returns false once the spring has settled on its target. */
function step(spring: Spring, target: number, stiffness: number, damping: number, dt: number) {
  for (let i = 0; i < 4; i++) {
    spring.speed += ((target - spring.value) * stiffness - spring.speed * damping) * (dt / 4);
    spring.value += spring.speed * (dt / 4);
  }
  if (Math.abs(spring.value - target) > 0.002 || Math.abs(spring.speed) > 0.01) return true;
  spring.value = target; spring.speed = 0;
  return false;
}

/** How far this design moves when lifted, and where it is held. */
function carryShape(d: Design) {
  const W = d.width, L = d.length;
  const loaded = d.contents.kind !== "none" && contentsFit(d), size = itemSize(d.contents);
  const contentTop = loaded ? contentBase(d) + stackHeight(d.contents) : 0;
  const handle = (d.cutWidth / 2 + W / 2) / 2;
  const sag = L * (loaded ? 0.025 : 0.006), stretch = d.type === "diecut" ? 0 : L * 0.025;
  return {
    loaded, a: size.w / 2, c: size.d / 2, base: contentBase(d), top: contentTop, sag, stretch,
    from: Math.min(L * 0.98, Math.max(L * 0.45, contentTop + 1)),
    narrow: d.type === "tshirt" ? Math.min(0.85, Math.max(0, 1 - 2.5 / handle)) : d.type === "diecut" ? 0.08 : 0.35,
    flatten: d.type === "tshirt" ? 0.85 : 0.9,
    grip: d.type === "diecut" ? L - d.cutTop - d.cutDepth / 2 : L + stretch - 0.8,
    /** Contents drop less than the film under them, so they stay inside. */
    drop: loaded ? sag * Math.max(0, 1 - (size.w / W) ** 2) : 0,
  };
}

type Dent = { x: number; y: number; side: 1 | -1 };

export function BagPlay({ design: d, geometries, scale, play, contents, children }: {
  design: Design; geometries: BufferGeometry[]; scale: number; play: BagPlayState; contents: React.RefObject<Group>; children: ReactNode;
}) {
  const { camera, gl, invalidate } = useThree();
  const controls = useThree(state => state.controls) as unknown as { enabled: boolean } | null;
  const pivot = useRef<Group>(null), body = useRef<Group>(null), finger = useRef<Group>(null), hand = useRef<Group>(null);
  const rest = useRef(new WeakMap<BufferGeometry, Float32Array>());
  const state = useRef({ dent: null as Dent | null, pressed: false, push: { value: 0, speed: 0 }, lift: { value: 0, speed: 0 }, swing: { value: 0, speed: 0 }, pull: 0, deformed: null as BufferGeometry[] | null });
  const release = useRef<() => void>(() => {});
  const carry = useMemo(() => carryShape(d), [d]);
  const hd = isHd(d.resin);

  useEffect(() => {
    release.current();
    if (play.mode === "carry") { state.current.swing.speed += 0.55; if (carry.loaded) play.sound.thud(hd); }
    invalidate();
  }, [play.mode, invalidate]);
  useEffect(() => { invalidate(); }, [geometries[0], carry, invalidate]);
  useEffect(() => () => release.current(), []);

  const raycaster = useMemo(() => new Raycaster(), []);
  /** The point of the film under the pointer, in bag centimetres. */
  const touched = (clientX: number, clientY: number): Dent | null => {
    const box = gl.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new Vector2(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1), camera);
    const hit = body.current && raycaster.intersectObject(body.current, true)[0];
    if (!hit || !body.current) return null;
    const point = body.current.worldToLocal(new Vector3().copy(hit.point));
    return { x: point.x, y: point.y, side: point.z < 0 ? -1 : 1 };
  };

  const press = (event: { nativeEvent: PointerEvent; stopPropagation: () => void }) => {
    if (play.mode === "off") return;
    const start = touched(event.nativeEvent.clientX, event.nativeEvent.clientY);
    if (!start) return;
    event.stopPropagation();
    release.current();
    const s = state.current, first = event.nativeEvent;
    let lastX = first.clientX, lastY = first.clientY;
    if (controls) controls.enabled = false;
    s.pressed = true;
    if (play.mode === "touch") s.dent = start;
    play.sound.rustle(hd, 0.7, 0.14);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== first.pointerId) return;
      const speed = Math.hypot(e.clientX - lastX, e.clientY - lastY);
      lastX = e.clientX; lastY = e.clientY;
      if (play.mode === "touch") s.dent = touched(e.clientX, e.clientY) ?? s.dent;
      else s.pull = Math.max(-TUNE.swing.max, Math.min(TUNE.swing.max, (e.clientX - first.clientX) * TUNE.swing.perPixel));
      if (speed > 1) play.sound.rustle(hd, 0.15 + speed / 30);
      invalidate();
    };
    const up = (e?: PointerEvent) => {
      if (e && e.pointerId !== first.pointerId) return;
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      release.current = () => {};
      if (controls) controls.enabled = true;
      s.pressed = false; s.pull = 0;
      if (e) play.sound.rustle(hd, 0.35, 0.12);
      invalidate();
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
    release.current = () => up();
    invalidate();
  };

  useFrame((_, delta) => {
    const s = state.current, dt = Math.min(delta, 1 / 30);
    const pushing = step(s.push, s.pressed && play.mode === "touch" ? 1 : 0, TUNE.dent.stiffness, TUNE.dent.damping, dt);
    const lifting = step(s.lift, play.mode === "carry" ? 1 : 0, TUNE.lift.stiffness, TUNE.lift.damping, dt);
    const swinging = step(s.swing, play.mode === "carry" ? s.pull : 0, TUNE.swing.stiffness, TUNE.swing.damping, dt);
    if (swinging && Math.abs(s.swing.speed) > 0.9) play.sound.rustle(hd, Math.abs(s.swing.speed) * 0.12);
    const push = s.push.value, lift = s.lift.value;

    // Lift and swing around the grip.
    if (pivot.current) {
      pivot.current.position.set(0, carry.grip + (lift * TUNE.lift.height) / scale, 0);
      pivot.current.rotation.z = s.swing.value * Math.min(1, lift);
    }
    if (contents.current) contents.current.position.y = -carry.drop * lift;
    if (hand.current) { hand.current.visible = play.mode === "carry"; hand.current.position.y = (1 - Math.min(1, lift)) * d.length * 0.15; }

    // Bend the film: always from its resting shape, so nothing accumulates.
    const dent = push !== 0 ? s.dent : null, shaped = dent !== null || lift !== 0;
    if (finger.current) {
      finger.current.visible = !!dent && s.pressed;
      if (dent) finger.current.position.set(dent.x, dent.y, dent.side * (Math.max(0.5, finger.current.userData.z ?? 1) + 1.4));
    }
    if (shaped || s.deformed === geometries) {
      const radius = Math.min(14, Math.max(3, d.width * TUNE.dent.radius));
      let surface = 0;
      for (const geometry of geometries) {
        const position = geometry.getAttribute("position");
        let original = rest.current.get(geometry);
        if (!original) rest.current.set(geometry, original = Float32Array.from(position.array));
        for (let i = 0; i < position.count; i++) {
          let x = original[i * 3], y = original[i * 3 + 1], z = original[i * 3 + 2];
          if (dent && z * dent.side > 0) {
            const distance = Math.hypot(x - dent.x, y - dent.y) / radius;
            if (distance < 1) {
              const f = (1 - distance * distance) ** 2, magnitude = Math.abs(z);
              if (distance < 0.12) surface = Math.max(surface, magnitude);
              // Never push the film through what is inside.
              const floor = carry.loaded && Math.abs(x) <= carry.a && y >= carry.base && y <= carry.top ? carry.c + 0.1 : 0.02;
              const creases = 0.4 * f * Math.sin(x * 2.1 + y * 1.3) * Math.sin(y * 2.7 - x);
              z = dent.side * Math.max(Math.min(magnitude, floor), magnitude - (radius * TUNE.dent.depth * f - creases) * push);
            }
          }
          if (lift !== 0) {
            const top = smooth((y - carry.from) / Math.max(1, d.length - carry.from)) * lift;
            const bottom = (1 - smooth(y / (d.length * 0.3))) * Math.max(0, 1 - ((2 * x) / d.width) ** 2);
            y += carry.stretch * top - carry.sag * bottom * lift;
            x *= 1 - carry.narrow * top;
            z *= 1 - carry.flatten * top;
          }
          position.setXYZ(i, x, y, z);
        }
        position.needsUpdate = true;
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
      }
      if (dent && surface && finger.current) finger.current.userData.z = Math.max(0, surface - radius * TUNE.dent.depth * push);
      s.deformed = shaped ? geometries : null;
    }
    if (pushing || lifting || swinging) invalidate();
  });

  return <group ref={pivot} position={[0, carry.grip, 0]}>
    <group ref={body} position={[0, -carry.grip, 0]} onPointerDown={press}>{children}</group>
    <group ref={hand} visible={false}><HoldingHand /></group>
    <group position={[0, -carry.grip, 0]}>
      <group ref={finger} visible={false}>
        <mesh rotation={[Math.PI / 2, 0, 0]}><capsuleGeometry args={[0.9, 1.2, 6, 14]} /><meshStandardMaterial color="#c9977a" roughness={0.75} transparent opacity={0.85} /></mesh>
      </group>
    </group>
  </group>;
}
