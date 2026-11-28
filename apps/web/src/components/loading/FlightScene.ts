/**
 * The loading flight: boarding pass in the cabin → pull out through the
 * jet's window → takeoff → a night globe where the jet flies home → the
 * destination while the dub is made → the destination lights up when it's
 * ready.
 *
 * Plain three.js, no React. The intro plays on its own clock; the cruise
 * follows the job's real progress and holds before landing until the dub is
 * done. HTML overlays (ticket, panels) live in FlightLoader and read the
 * phase flags this reports.
 */
import * as THREE from "three";
import { HOME, type Destination } from "./destinations";

export interface FlightUi {
  phase: "walk" | "arm" | "ticket" | "pullout" | "roll" | "climb" | "cruise" | "arrive";
  /** Displayed progress, 10–100 (the plane's place on the route). */
  p: number;
  /** Boarding announcement subtitle. */
  sub: boolean;
  /** Boarding pass. */
  tk: boolean;
  /** Level stamp on the pass. */
  st: boolean;
  /** Globe overlays (route labels, in-flight panel). */
  gu: boolean;
  /** Arrival message. */
  ar: boolean;
}

export interface FlightLabels {
  home: { x: number; y: number };
  dest: { x: number; y: number };
}

interface Options {
  destination: Destination;
  textures: { lights: string; day: string; spec: string };
  onUi: (ui: FlightUi) => void;
  onLabels: (labels: FlightLabels) => void;
  onError: (message: string) => void;
}

/** Story time where the globe takes over from the takeoff. */
const GLOBE_T = 5.6;
/** End of the scripted intro; from here the cruise follows real progress. */
const CRUISE_T = 5.8;
/** The cruise holds here until the dub is ready. */
const HOLD_T = 12.6;
/** Spain (or the destination) lights up. */
const ARRIVE_T = 12.8;
/** The plane never flies faster than this along the route while the dub is being made (percent per second). */
const MAX_PROGRESS_RATE = 14;
/** Once the dub is ready there's nothing to wait for: the jet hurries to land. */
const READY_PROGRESS_RATE = 42;
/** Story speed-up for the cruise, and for the landing, once the dub is ready. */
const READY_CRUISE_SPEED = 2.6;
const READY_LANDING_SPEED = 1.4;

/** Real time → story time: the intro runs a little faster than its storyboard. [realStart, realEnd, storyStart, storyEnd] */
const SEGMENTS: [number, number, number, number][] = [
  [0, 0.85, 0, 1.9],
  [0.85, 1.65, 1.9, 2.8],
  [1.65, 2.35, 2.8, 3.8],
  [2.35, 3.45, 3.8, 5.6],
  [3.45, 3.65, 5.6, 5.8],
];
/** Story seconds per real second at story time t. */
function storySpeed(t: number): number {
  for (const [r0, r1, s0, s1] of SEGMENTS) if (t < s1) return (s1 - s0) / (r1 - r0);
  return 1;
}

const clamp = (t: number) => Math.max(0, Math.min(1, t));
const ease = (t: number) => {
  t = clamp(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const smooth = (a: number, b: number, t: number) => {
  const x = clamp((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};
function ll(lat: number, lon: number, r = 1) {
  const u = (lon + 180) / 360;
  const phi = u * Math.PI * 2;
  const th = ((90 - lat) / 180) * Math.PI;
  return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)).multiplyScalar(r);
}

const SKY_FRAGMENT =
  "varying vec3 vW; void main(){ float h = vW.y; vec3 hor = vec3(0.62,0.66,0.74); vec3 mid = vec3(0.07,0.075,0.09); vec3 top = vec3(0.0,0.0,0.0);" +
  " vec3 c = mix(hor, mid, smoothstep(0.0, 0.16, h)); c = mix(c, top, smoothstep(0.14, 0.6, h)); c += vec3(0.9,0.95,1.0)*exp(-abs(h)*26.0)*0.35; if(h < 0.0) c = mix(vec3(0.02,0.02,0.025), c, exp(h*30.0));" +
  " gl_FragColor = vec4(c,1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}";

export class FlightScene {
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: Options;
  private renderer!: THREE.WebGLRenderer;
  private pmrem!: THREE.PMREMGenerator;
  private glow!: THREE.CanvasTexture;
  private readonly geoCache: Record<string, THREE.BufferGeometry> = {};
  private M!: Record<string, THREE.Material>;

  private cabin!: THREE.Scene;
  private cabinCam!: THREE.PerspectiveCamera;
  private cabinRT!: THREE.WebGLRenderTarget;
  private world!: THREE.Scene;
  private worldCam!: THREE.PerspectiveCamera;
  private moon!: THREE.DirectionalLight;
  private planeRoot!: THREE.Group;
  private jet!: THREE.Group;
  private gear!: THREE.Group;
  private clouds!: THREE.Group;
  private portal!: THREE.Mesh;
  private portalMat!: THREE.ShaderMaterial;
  private engGlows: THREE.Sprite[] = [];
  private strobes: THREE.Sprite[] = [];
  private beacon!: THREE.Sprite;
  private logoTex!: THREE.CanvasTexture;
  private logoCanvas!: HTMLCanvasElement;
  private logoFixed = false;

  private globe!: THREE.Scene;
  private globeCam!: THREE.PerspectiveCamera;
  private earthMat!: THREE.ShaderMaterial;
  private route!: THREE.CatmullRomCurve3;
  private progTube!: THREE.Mesh;
  private progHalo!: THREE.Mesh;
  private destRing!: THREE.Sprite;
  private gJetWrap!: THREE.Group;
  private gJet!: THREE.Object3D;
  private readonly gJetScale = 0.0021;
  private A!: THREE.Vector3;
  private B!: THREE.Vector3;
  private cruisePos!: THREE.Vector3;
  private cruiseTgt!: THREE.Vector3;
  private arrivePos!: THREE.Vector3;
  /** Camera positions as designed for a 16:10 screen; narrower screens pull back from these. */
  private baseCruisePos!: THREE.Vector3;
  private baseArrivePos!: THREE.Vector3;
  private arriveTgt!: THREE.Vector3;

  private width = 1;
  private height = 1;
  private raf = 0;
  private alive = false;
  private last = 0;
  /** Story time. */
  private t = 0;
  /** Free-running clock for pulses and blinks (keeps going while the cruise holds). */
  private clock = 0;
  private progress = 0;
  private done = false;
  private pShown = 10;
  private ui: FlightUi | null = null;
  private whiteEl: HTMLElement | null = null;

  private sound = false;
  private actx: AudioContext | null = null;
  private au: { hum: GainNode; eng: GainNode; ef: BiquadFilterNode; osc: OscillatorNode; og: GainNode } | null = null;
  private spoke = false;
  private chimed = false;

  constructor(canvas: HTMLCanvasElement, opts: Options) {
    this.canvas = canvas;
    this.opts = opts;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  start(): boolean {
    try {
      this.init();
    } catch (error) {
      this.opts.onError(error instanceof Error ? error.message : String(error));
      return false;
    }
    this.alive = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.alive) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      try {
        this.frame(dt);
      } catch (error) {
        this.alive = false;
        this.opts.onError(error instanceof Error ? error.message : String(error));
        return;
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    return true;
  }

  dispose(): void {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    try {
      this.renderer?.dispose();
      this.cabinRT?.dispose();
      this.pmrem?.dispose();
    } catch {
      // Already gone.
    }
    try {
      void this.actx?.close();
    } catch {
      // Ignore.
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Ignore.
    }
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    if (!this.renderer) return;
    this.renderer.setSize(this.width, this.height, false);
    const aspect = this.width / this.height;
    for (const cam of [this.cabinCam, this.worldCam, this.globeCam]) {
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
    }
    // Keep the whole route in view on narrow (portrait) screens: the lens is
    // fixed vertically, so a narrower screen sees less across.
    if (this.baseCruisePos) {
      const pull = aspect < 1.6 ? Math.min(2.4, 1.6 / aspect) : 1;
      this.cruisePos = this.baseCruisePos.clone().multiplyScalar(Math.pow(pull, 0.8));
      this.arrivePos = this.baseArrivePos.clone().multiplyScalar(Math.pow(pull, 0.55));
    }
    this.reportLabels();
  }

  /** Real job progress, 0–1, and whether the dub is ready. */
  setProgress(progress: number, done: boolean): void {
    this.progress = clamp(progress);
    this.done = done;
  }

  setWhiteout(el: HTMLElement | null): void {
    this.whiteEl = el;
  }

  /** Jump past the boarding and takeoff straight to the globe. */
  skipIntro(): void {
    if (this.t < CRUISE_T) this.t = CRUISE_T + 0.05;
    this.spoke = true;
  }

  setSound(on: boolean): void {
    this.sound = on;
    if (on) this.enableAudio();
    else {
      try {
        window.speechSynthesis?.cancel();
      } catch {
        // Ignore.
      }
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────

  private rrShape(w: number, h: number, r: number) {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  private rbox(w: number, h: number, d: number, r: number) {
    const key = [w, h, d, r].join("_");
    if (this.geoCache[key]) return this.geoCache[key]!;
    const b = Math.min(r, d * 0.45, w * 0.3, h * 0.3);
    const sw = w - 2 * b;
    const sh = h - 2 * b;
    const rc = Math.max(0.0005, Math.min(r, sw / 2, sh / 2) * 0.98);
    const dd = Math.max(0.0005, d - 2 * b);
    const g = new THREE.ExtrudeGeometry(this.rrShape(sw, sh, rc), {
      depth: dd,
      bevelEnabled: true,
      bevelThickness: b,
      bevelSize: b,
      bevelSegments: 3,
      curveSegments: 6,
    });
    g.translate(0, 0, -dd / 2);
    g.computeVertexNormals();
    this.geoCache[key] = g;
    return g;
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent?: THREE.Object3D) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent?.add(m);
    return m;
  }

  private glowTex(inner: string, outer: string) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, inner);
    gr.addColorStop(0.25, inner);
    gr.addColorStop(1, outer);
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private cloudTex() {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d")!;
    for (let i = 0; i < 22; i++) {
      const x = 60 + Math.random() * 136;
      const y = 80 + Math.random() * 96;
      const r = 30 + Math.random() * 60;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, "rgba(255,255,255,0.55)");
      gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private sprite(tex: THREE.Texture, color: THREE.Color, size: number, additive: boolean) {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: tex,
        color,
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        toneMapped: false,
      }),
    );
    s.scale.set(size, size, 1);
    return s;
  }

  // ── Init ───────────────────────────────────────────────────────────

  private init() {
    const r = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance" });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    r.setSize(this.width, this.height, false);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.useLegacyLights = true;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer = r;
    this.pmrem = new THREE.PMREMGenerator(r);
    this.glow = this.glowTex("rgba(255,255,255,1)", "rgba(255,255,255,0)");
    this.buildCabin();
    this.buildWorld();
    this.buildGlobe();
    this.cabinRT = new THREE.WebGLRenderTarget(1280, 800, { samples: 4 });
    this.portalMat.uniforms.map!.value = this.cabinRT.texture;
    this.resize(this.width, this.height);
  }

  private mats() {
    if (this.M) return this.M;
    const S = (c: number, r: number, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
    this.M = {
      seatShell: new THREE.MeshPhysicalMaterial({ color: 0x2c2c31, roughness: 0.62, clearcoat: 0.2 }),
      seatFab: S(0x18181b, 0.95),
      seatHead: S(0x222226, 0.95),
      seatCover: S(0xd6d6d6, 0.9),
      seatBase: S(0x141416, 0.5, 0.5),
      bin: new THREE.MeshPhysicalMaterial({ color: 0x313136, roughness: 0.7, clearcoat: 0.15 }),
      floor: S(0x0f0f11, 0.95),
      runner: S(0x19191c, 0.9),
      cyan: new THREE.MeshBasicMaterial({ color: 0xbfe9ff, toneMapped: false }),
      white: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      ceil: new THREE.MeshBasicMaterial({ color: 0xf4f6ff }),
      screen: new THREE.MeshPhysicalMaterial({ color: 0x030304, roughness: 0.18, clearcoat: 1 }),
      dark: S(0x0a0a0c, 0.5),
    };
    return this.M;
  }

  // ── Cabin ──────────────────────────────────────────────────────────

  private buildCabin() {
    const M = this.mats();
    const s = new THREE.Scene();
    s.background = new THREE.Color(0x060607);
    s.fog = new THREE.Fog(0x0b0b0d, 7, 24);
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.03, 120);
    this.cabin = s;
    this.cabinCam = cam;

    s.add(new THREE.HemisphereLight(0xe8eaf2, 0x0c0c0e, 0.55));
    [0.5, -3.5, -7.5, -11.5].forEach((z) => {
      const L = new THREE.PointLight(0xf2f5ff, 0.9, 9, 2);
      L.position.set(0, 2.3, z);
      s.add(L);
    });
    const key = new THREE.SpotLight(0xffffff, 1.6, 14, 0.55, 0.55, 1.2);
    key.position.set(0.9, 2.4, 1.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0004;
    s.add(key);
    s.add(key.target);
    key.target.position.set(0, 1.0, -2);
    const rim = new THREE.PointLight(0xbfe9ff, 0.8, 6, 2);
    rim.position.set(-0.9, 2.1, -3.2);
    s.add(rim);
    const rim2 = new THREE.PointLight(0xfff3e2, 0.7, 6, 2);
    rim2.position.set(0.9, 2.1, -4.5);
    s.add(rim2);
    const door = new THREE.PointLight(0xfff3e2, 1.5, 9, 2);
    door.position.set(0, 1.4, -15);
    s.add(door);

    // Floor, aisle runner, LED strips.
    const fl = this.mesh(new THREE.PlaneGeometry(3.7, 34), M.floor!, 0, 0, -7.5, s);
    fl.rotation.x = -Math.PI / 2;
    fl.castShadow = false;
    const ru = this.mesh(new THREE.PlaneGeometry(0.7, 34), M.runner!, 0, 0.002, -7.5, s);
    ru.rotation.x = -Math.PI / 2;
    ru.castShadow = false;
    [-0.36, 0.36].forEach((x) => {
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.006, 34), M.cyan);
      l.position.set(x, 0.004, -7.5);
      s.add(l);
    });

    // Curved walls / ceiling shell.
    const wg = new THREE.CylinderGeometry(2.1, 2.1, 34, 64, 1, true, 0.2 * Math.PI, 1.6 * Math.PI);
    wg.rotateX(Math.PI / 2);
    const wall = new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0x2a2a2f, roughness: 0.8, side: THREE.BackSide }));
    wall.position.set(0, 1.05, -7.5);
    wall.receiveShadow = true;
    s.add(wall);

    // Windows + bezels.
    const sky = document.createElement("canvas");
    sky.width = 64;
    sky.height = 128;
    const sg = sky.getContext("2d")!;
    const grd = sg.createLinearGradient(0, 0, 0, 128);
    grd.addColorStop(0, "#05070c");
    grd.addColorStop(0.6, "#3c4658");
    grd.addColorStop(1, "#dfe6f0");
    sg.fillStyle = grd;
    sg.fillRect(0, 0, 64, 128);
    const skyT = new THREE.CanvasTexture(sky);
    skyT.colorSpace = THREE.SRGBColorSpace;
    const winG = new THREE.ShapeGeometry(this.rrShape(0.26, 0.36, 0.1));
    const bezG = new THREE.ShapeGeometry(this.rrShape(0.36, 0.46, 0.14));
    const winM = new THREE.MeshBasicMaterial({ map: skyT });
    const bezM = new THREE.MeshStandardMaterial({ color: 0x3a3a40, roughness: 0.6 });
    const pos = winG.attributes.position!;
    const uv = winG.attributes.uv!;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 0.26 + 0.5, pos.getY(i) / 0.36 + 0.5);
    for (let i = 0; i < 15; i++) {
      const z = 0.2 - i * 1.05;
      [-1, 1].forEach((sd) => {
        const b = new THREE.Mesh(bezG, bezM);
        b.position.set(sd * 2.075, 1.28, z);
        b.rotation.y = (-sd * Math.PI) / 2;
        s.add(b);
        const w = new THREE.Mesh(winG, winM);
        w.position.set(sd * 2.068, 1.28, z);
        w.rotation.y = (-sd * Math.PI) / 2;
        s.add(w);
      });
    }

    // Overhead bins, service units, ceiling light.
    [-1, 1].forEach((sd) => {
      const b = this.mesh(this.rbox(0.82, 0.44, 17, 0.09), M.bin!, sd * 1.32, 2.06, -7.2, s);
      b.rotation.z = -sd * 0.32;
      const lip = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 17), sd < 0 ? M.cyan : M.white);
      lip.position.set(sd * 0.96, 1.86, -7.2);
      s.add(lip);
      for (let i = 0; i < 14; i++) {
        const z = -0.9 - i * 1.05;
        const psu = this.mesh(this.rbox(0.5, 0.05, 0.36, 0.02), M.seatShell!, sd * 1.05, 1.83, z, s);
        psu.rotation.z = -sd * 0.32;
        const rl = new THREE.Mesh(new THREE.CircleGeometry(0.03, 16), new THREE.MeshBasicMaterial({ color: 0xfff1d6 }));
        rl.position.set(sd * 1.0, 1.8, z + 0.08);
        rl.rotation.x = Math.PI / 2;
        rl.rotation.y = -sd * 0.32;
        s.add(rl);
      }
    });
    const cl = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 17), M.ceil);
    cl.position.set(0, 2.47, -7.2);
    cl.rotation.x = Math.PI / 2;
    s.add(cl);
    [-0.43, 0.43].forEach((x, k) => {
      const e = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 17), k ? M.white : M.cyan);
      e.position.set(x, 2.45, -7.2);
      s.add(e);
    });

    // Seats.
    for (let i = 0; i < 14; i++) {
      const z = -1.0 - i * 1.05;
      [-1.2, -0.64, 0.64, 1.2].forEach((x) => s.add(this.seat(x, z)));
    }

    // End wall with a lit doorway and curtain.
    const ew = new THREE.Shape();
    ew.moveTo(-2.1, 0);
    ew.lineTo(2.1, 0);
    ew.lineTo(2.1, 3.2);
    ew.lineTo(-2.1, 3.2);
    ew.lineTo(-2.1, 0);
    const hole = new THREE.Path();
    hole.moveTo(-0.46, 0.0);
    hole.lineTo(0.46, 0.0);
    hole.lineTo(0.46, 1.85);
    hole.quadraticCurveTo(0.46, 2.05, 0.26, 2.05);
    hole.lineTo(-0.26, 2.05);
    hole.quadraticCurveTo(-0.46, 2.05, -0.46, 1.85);
    hole.lineTo(-0.46, 0);
    ew.holes.push(hole);
    const endW = new THREE.Mesh(new THREE.ShapeGeometry(ew), new THREE.MeshStandardMaterial({ color: 0x26262b, roughness: 0.75 }));
    endW.position.set(0, 0, -16.2);
    s.add(endW);
    const dg = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.3), new THREE.MeshBasicMaterial({ color: 0xfff3e2 }));
    dg.position.set(0, 1.1, -16.6);
    s.add(dg);
    [-1, 1].forEach((sd) => {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 2.0), new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.9 }));
      c.position.set(sd * 0.34, 1.02, -16.25);
      s.add(c);
    });

    s.environment = this.pmrem.fromScene(s, 0.05).texture;
    cam.position.set(0, 1.56, 1.4);
    s.add(cam);
  }

  private seat(x: number, z: number) {
    const M = this.mats();
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    this.mesh(this.rbox(0.42, 0.26, 0.42, 0.04), M.seatBase!, 0, 0.17, -0.05, g);
    this.mesh(this.rbox(0.52, 0.14, 0.55, 0.06), M.seatFab!, 0, 0.44, -0.08, g);
    this.mesh(this.rbox(0.56, 0.98, 0.13, 0.07), M.seatShell!, 0, 0.96, 0.22, g);
    this.mesh(this.rbox(0.46, 0.72, 0.06, 0.04), M.seatFab!, 0, 0.92, 0.14, g);
    this.mesh(this.rbox(0.42, 0.22, 0.17, 0.07), M.seatHead!, 0, 1.47, 0.2, g);
    this.mesh(this.rbox(0.34, 0.15, 0.02, 0.01), M.seatCover!, 0, 1.47, 0.29, g);
    this.mesh(this.rbox(0.3, 0.2, 0.012, 0.01), M.dark!, 0, 1.12, 0.2925, g);
    const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.16), M.screen);
    sc.position.set(0, 1.12, 0.3005);
    g.add(sc);
    [-0.29, 0.29].forEach((ax) => this.mesh(this.rbox(0.06, 0.06, 0.46, 0.025), M.seatShell!, ax, 0.64, -0.06, g));
    return g;
  }

  /** First person in the aisle: the gaze settles on the boarding pass, then drops as it's put away. */
  private updateCabinCam(t: number) {
    const C = this.cabinCam;
    const zoom = ease((t - 0.1) / 1.75);
    const down = ease((t - 2.45) / 0.5);
    const bob = Math.sin(t * 2.1) * 0.006;
    C.position.set(0, 1.56 + bob, 1.4);
    C.lookAt(0, 1.24, -4);
    C.fov = 50 - 6 * zoom * (1 - down);
    C.updateProjectionMatrix();
  }

  // ── World: jet and runway ──────────────────────────────────────────

  private buildWorld() {
    const s = new THREE.Scene();
    this.world = s;
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.01, 4000);
    this.worldCam = cam;
    s.fog = new THREE.FogExp2(0x0a0b0e, 0.0016);

    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader:
        "varying vec3 vW; void main(){ vW = normalize((modelMatrix*vec4(position,1.0)).xyz - cameraPosition); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader: SKY_FRAGMENT,
    });
    s.add(new THREE.Mesh(new THREE.SphereGeometry(1800, 48, 24), skyMat));
    const es = new THREE.Scene();
    es.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat));
    s.environment = this.pmrem.fromScene(es, 0.02).texture;

    // Stars.
    const sp: number[] = [];
    for (let i = 0; i < 1600; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = 0.12 + Math.random() * 1.3;
      sp.push(Math.cos(a) * Math.cos(e) * 1500, Math.sin(e) * 1500, Math.sin(a) * Math.cos(e) * 1500);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
    s.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8 })));

    // Lights.
    s.add(new THREE.HemisphereLight(0x8a8e98, 0x060607, 0.7));
    const moon = new THREE.DirectionalLight(0xe6ecff, 0.85);
    moon.position.set(-60, 90, 80);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    Object.assign(moon.shadow.camera, { left: -40, right: 40, top: 30, bottom: -30, far: 400 });
    moon.shadow.bias = -0.0005;
    s.add(moon);
    s.add(moon.target);
    this.moon = moon;
    const sun = new THREE.DirectionalLight(0xdfe7ff, 0.9);
    sun.position.set(200, 25, -160);
    s.add(sun);
    const mg = new THREE.DirectionalLight(0xffffff, 0.45);
    mg.position.set(-100, 10, -60);
    s.add(mg);

    // Ground and runway.
    const gnd = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ color: 0x060607, roughness: 1 }));
    gnd.rotation.x = -Math.PI / 2;
    gnd.receiveShadow = true;
    s.add(gnd);
    const rc = document.createElement("canvas");
    rc.width = 512;
    rc.height = 128;
    const rg = rc.getContext("2d")!;
    rg.fillStyle = "#1b1a22";
    rg.fillRect(0, 0, 512, 128);
    for (let i = 0; i < 1800; i++) {
      rg.fillStyle = `rgba(255,255,255,${Math.random() * 0.04})`;
      rg.fillRect(Math.random() * 512, Math.random() * 128, 2, 2);
    }
    rg.fillStyle = "#e8e8f0";
    rg.fillRect(0, 6, 512, 3);
    rg.fillRect(0, 119, 512, 3);
    rg.fillRect(0, 62, 260, 4);
    const rt = new THREE.CanvasTexture(rc);
    rt.colorSpace = THREE.SRGBColorSpace;
    rt.wrapS = THREE.RepeatWrapping;
    rt.repeat.set(36, 1);
    rt.anisotropy = 8;
    const rw = new THREE.Mesh(new THREE.PlaneGeometry(2400, 46), new THREE.MeshStandardMaterial({ map: rt, roughness: 0.85 }));
    rw.rotation.x = -Math.PI / 2;
    rw.position.set(800, 0.02, 0);
    rw.receiveShadow = true;
    s.add(rw);

    // Runway, taxiway and city lights as glowing points.
    const pts = (arr: number[], color: number, size: number, opacity = 1) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      s.add(
        new THREE.Points(
          g,
          new THREE.PointsMaterial({ map: this.glow, color, size, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false }),
        ),
      );
    };
    const edge: number[] = [];
    const center: number[] = [];
    const taxi: number[] = [];
    const city: number[] = [];
    const cityM: number[] = [];
    for (let x = -300; x < 2000; x += 30) {
      edge.push(x, 0.35, 23.5, x, 0.35, -23.5);
      center.push(x + 15, 0.12, 0);
    }
    for (let x = -300; x < 1200; x += 24) taxi.push(x, 0.3, 70);
    for (let i = 0; i < 3500; i++) {
      const x = -900 + Math.random() * 2600;
      const z = -380 - Math.pow(Math.random(), 0.7) * 900;
      const y = Math.random() * 6;
      (Math.random() < 0.12 ? cityM : city).push(x, y, z);
    }
    pts(edge, 0xfff3e2, 2.6);
    pts(center, 0xffffff, 1.7);
    pts(taxi, 0xbfe9ff, 2.1);
    pts(city, 0xf4f4f4, 3.0, 0.85);
    pts(cityM, 0xbfe9ff, 3.4, 0.9);

    // Terminal and tower silhouettes with lit windows.
    const twc = document.createElement("canvas");
    twc.width = 256;
    twc.height = 64;
    const tg = twc.getContext("2d")!;
    tg.fillStyle = "#0d0c14";
    tg.fillRect(0, 0, 256, 64);
    for (let i = 0; i < 64; i++)
      for (let j = 0; j < 6; j++)
        if (Math.random() < 0.55) {
          tg.fillStyle = Math.random() < 0.15 ? "#bfe9ff" : "#f2f2f2";
          tg.fillRect(i * 4 + 1, 10 + j * 8, 2, 4);
        }
    const twT = new THREE.CanvasTexture(twc);
    twT.colorSpace = THREE.SRGBColorSpace;
    ([[60, -150, 220, 18], [330, -180, 160, 14]] as const).forEach((b) => {
      const side = new THREE.MeshStandardMaterial({ color: 0x0d0c14 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(b[2], b[3], 40), [side, side, side, side, new THREE.MeshBasicMaterial({ map: twT }), side]);
      m.position.set(b[0], b[3] / 2, b[1]);
      s.add(m);
    });
    const tw = new THREE.Mesh(new THREE.CylinderGeometry(3, 4, 40, 16), new THREE.MeshStandardMaterial({ color: 0x15141d }));
    tw.position.set(200, 20, -120);
    s.add(tw);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(7, 5, 6, 16), new THREE.MeshBasicMaterial({ color: 0xbfe9ff }));
    cab.position.set(200, 43, -120);
    s.add(cab);

    // The jet.
    this.planeRoot = new THREE.Group();
    s.add(this.planeRoot);
    this.jet = this.buildJet();
    this.jet.position.set(1.5, 4.0, 0);
    this.planeRoot.add(this.jet);

    // Clouds for the climb.
    const ct = this.cloudTex();
    this.clouds = new THREE.Group();
    s.add(this.clouds);
    for (let i = 0; i < 90; i++) {
      const c = this.sprite(ct, new THREE.Color().setHSL(0.6, 0.1, 0.72 + Math.random() * 0.15), 40 + Math.random() * 60, false);
      c.material.opacity = 0.75;
      c.material.fog = false;
      c.position.set(110 + Math.random() * 300, 48 + Math.random() * 60, -70 + Math.random() * 140);
      this.clouds.add(c);
    }

    // Portal: the hero window shows the cabin.
    this.portalMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: null }, halfV: { value: new THREE.Vector2(0.12, 0.075) }, halfW: { value: new THREE.Vector2(0.15, 0.2) }, rad: { value: 0.12 } },
      vertexShader: "varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader:
        "uniform sampler2D map; uniform vec2 halfV; uniform vec2 halfW; uniform float rad; varying vec2 vP;" +
        " float sdRR(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + vec2(r); return length(max(q,0.0)) + min(max(q.x,q.y),0.0) - r; }" +
        " void main(){ float d = sdRR(vP, halfW, rad); if(d > 0.0) discard; vec2 uv = clamp(vP/(2.0*halfV) + 0.5, 0.0, 1.0); vec3 c = texture2D(map, uv).rgb;" +
        " c *= mix(1.0, 0.25, smoothstep(-0.03, 0.0, d)); gl_FragColor = vec4(c, 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}",
    });
    const portal = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.4), this.portalMat);
    this.placeOnHull(portal, 1.0, 0.55, 0.006);
    this.jet.add(portal);
    this.portal = portal;
  }

  private placeOnHull(m: THREE.Object3D, x: number, y: number, out = 0.004) {
    const R = 2.0;
    const z = Math.sqrt(Math.max(0.01, R * R - y * y));
    const n = new THREE.Vector3(0, y / R, z / R);
    m.position.set(x, y, z).addScaledVector(n, out);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  }

  private drawLogo(g: CanvasRenderingContext2D) {
    g.clearRect(0, 0, 1024, 160);
    g.fillStyle = "#ffffff";
    g.font = 'bold 118px "Bricolage Grotesque", sans-serif';
    g.textBaseline = "middle";
    g.fillText("LevelDub", 60, 84);
  }

  private buildJet() {
    const jet = new THREE.Group();
    const body = new THREE.MeshPhysicalMaterial({ color: 0x2c2c31, metalness: 0.35, roughness: 0.58, clearcoat: 0.25, clearcoatRoughness: 0.4 });
    const wingM = new THREE.MeshPhysicalMaterial({ color: 0x26262b, metalness: 0.4, roughness: 0.6, clearcoat: 0.2, side: THREE.DoubleSide });
    const mag = new THREE.MeshPhysicalMaterial({ color: 0xe9e9ee, metalness: 1.0, roughness: 0.14, clearcoat: 1, side: THREE.DoubleSide });
    const cyan = new THREE.MeshBasicMaterial({ color: 0xbfe9ff, toneMapped: false });
    const magB = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x05060c, metalness: 0.3, roughness: 0.05, clearcoat: 1 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x050507, roughness: 0.7 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd6d6e2, metalness: 1, roughness: 0.22 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x0b0b0e, roughness: 0.9 });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.receiveShadow = true;
      jet.add(o);
      return o;
    };

    // Fuselage (lathe along x).
    const prof = (
      [[0, -18.6], [0.3, -18.45], [0.85, -17.4], [1.4, -15.3], [1.82, -12.3], [2.0, -9.2], [2.0, 12.0], [1.96, 13.7], [1.82, 15.2], [1.55, 16.5], [1.12, 17.55], [0.58, 18.3], [0.0, 18.65]] as const
    ).map((p) => new THREE.Vector2(p[0], p[1]));
    const fg = new THREE.LatheGeometry(prof, 72);
    fg.rotateZ(-Math.PI / 2);
    add(fg, body);
    // Cheatline and pinstripe.
    const band = (thetaStart: number, len: number, mat: THREE.Material, r: number) => {
      const g = new THREE.CylinderGeometry(r, r, 21.2, 64, 1, true, thetaStart, len);
      g.rotateZ(-Math.PI / 2);
      add(g, mat, 1.4, 0, 0);
    };
    band(0.06, 0.13, mag, 2.006);
    band(Math.PI - 0.19, 0.13, mag, 2.006);
    band(0.22, 0.025, cyan, 2.007);
    band(Math.PI - 0.245, 0.025, cyan, 2.007);
    // Windows, skipping the hero window.
    const wg = new THREE.ShapeGeometry(this.rrShape(0.3, 0.4, 0.12));
    const wm = new THREE.MeshBasicMaterial({ color: 0xeef3ff });
    for (let x = -11.8; x <= 12.2; x += 0.53) {
      if (Math.abs(x - 1.0) < 0.2 || (x > 6.8 && x < 7.6)) continue;
      [1, -1].forEach((sd) => {
        const w = new THREE.Mesh(wg, wm);
        this.placeOnHull(w, x, 0.55, 0.003);
        if (sd < 0) {
          w.position.z *= -1;
          w.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.275, -0.96));
        }
        jet.add(w);
      });
    }
    // Doors.
    ([[14.2, 1], [-12.9, 1]] as const).forEach((d) => {
      const fr = new THREE.Mesh(new THREE.ShapeGeometry(this.rrShape(0.95, 1.9, 0.25)), new THREE.MeshStandardMaterial({ color: 0x24242f, roughness: 0.4 }));
      this.placeOnHull(fr, d[0], 0.15, 0.002);
      jet.add(fr);
      const inn = new THREE.Mesh(new THREE.ShapeGeometry(this.rrShape(0.88, 1.83, 0.22)), body);
      this.placeOnHull(inn, d[0], 0.15, 0.003);
      jet.add(inn);
    });
    // Cockpit glass.
    ([[16.55, 0.82, 0.62], [16.55, 0.82, -0.62], [16.2, 0.95, 1.08], [16.2, 0.95, -1.08]] as const).forEach((p) => {
      const gl = new THREE.Mesh(new THREE.ShapeGeometry(this.rrShape(0.56, 0.32, 0.06)), glass);
      gl.position.set(p[0], p[1], p[2]);
      const n = new THREE.Vector3(0.55, p[1] / 1.6, p[2] / 1.6).normalize();
      gl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      jet.add(gl);
    });
    // LevelDub wordmark on the hull.
    const lc = document.createElement("canvas");
    lc.width = 1024;
    lc.height = 160;
    this.drawLogo(lc.getContext("2d")!);
    const lt = new THREE.CanvasTexture(lc);
    lt.colorSpace = THREE.SRGBColorSpace;
    this.logoTex = lt;
    this.logoCanvas = lc;
    const logo = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 0.94), new THREE.MeshBasicMaterial({ map: lt, transparent: true, toneMapped: false, depthWrite: false }));
    this.placeOnHull(logo, 6.6, 1.08, 0.01);
    jet.add(logo);
    // Wings.
    const ws = new THREE.Shape();
    ws.moveTo(4.2, 1.5);
    ws.lineTo(-5.6, 17.2);
    ws.lineTo(-7.9, 17.2);
    ws.lineTo(-3.2, 1.5);
    ws.lineTo(4.2, 1.5);
    const wgeo = new THREE.ExtrudeGeometry(ws, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.08, bevelSegments: 3 });
    wgeo.rotateX(Math.PI / 2);
    [1, -1].forEach((sd) => {
      const g = new THREE.Group();
      g.position.set(0, -1.12, 0);
      g.scale.z = sd;
      g.rotation.x = -0.07 * sd;
      jet.add(g);
      const w = new THREE.Mesh(wgeo, wingM);
      w.castShadow = true;
      g.add(w);
      const leDir = new THREE.Vector3(-9.8, 0, 15.7);
      const le = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, leDir.length(), 8), cyan);
      le.position.set(-0.7 + 0.08, -0.17, 9.35);
      le.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), leDir.clone().normalize());
      g.add(le);
      const wl = new THREE.Shape();
      wl.moveTo(0, 0);
      wl.lineTo(1.6, 0);
      wl.lineTo(0.5, 2.1);
      wl.lineTo(-0.2, 2.1);
      wl.lineTo(0, 0);
      const wlm = new THREE.Mesh(new THREE.ExtrudeGeometry(wl, { depth: 0.08, bevelEnabled: false }), mag);
      wlm.position.set(-7.6, -0.25, 17.15);
      g.add(wlm);
      // Engine.
      const eg = new THREE.Group();
      eg.position.set(1.0, -1.35, 5.7);
      g.add(eg);
      const nac = new THREE.Mesh(
        new THREE.CylinderGeometry(0.93, 0.8, 3.8, 48),
        new THREE.MeshPhysicalMaterial({ color: 0x29292e, metalness: 0.4, roughness: 0.55, clearcoat: 0.2 }),
      );
      nac.rotation.z = -Math.PI / 2;
      nac.castShadow = true;
      eg.add(nac);
      const intake = new THREE.Mesh(new THREE.CircleGeometry(0.8, 40), dark);
      intake.position.x = 1.91;
      intake.rotation.y = Math.PI / 2;
      eg.add(intake);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(0.87, 0.075, 14, 48), magB);
      lip.position.x = 1.9;
      lip.rotation.y = Math.PI / 2;
      eg.add(lip);
      const spin = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.5, 24), chrome);
      spin.rotation.z = -Math.PI / 2;
      spin.position.x = 2.1;
      eg.add(spin);
      const ex = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.9, 32), dark);
      ex.rotation.z = Math.PI / 2;
      ex.position.x = -2.3;
      eg.add(ex);
      const pyl = new THREE.Mesh(this.rbox(2.8, 0.55, 0.24, 0.08), wingM);
      pyl.position.set(0.1, 0.78, 0);
      eg.add(pyl);
      const glow = this.sprite(this.glow, new THREE.Color(0xbfe9ff), 2.4, true);
      glow.position.set(-2.9, 0, 0);
      glow.material.opacity = 0;
      eg.add(glow);
      this.engGlows.push(glow);
      // Wingtip nav light and strobe.
      const nav = this.sprite(this.glow, new THREE.Color(sd > 0 ? 0x3dff7a : 0xff3b3b), 2.4, true);
      nav.position.set(-6.9, 0.05, 17.3);
      g.add(nav);
      const strobe = this.sprite(this.glow, new THREE.Color(0xffffff), 3.2, true);
      strobe.position.set(-7.4, 0.05, 17.3);
      g.add(strobe);
      this.strobes.push(strobe);
    });
    // Tail fin.
    const fs = new THREE.Shape();
    fs.moveTo(-12.2, 0.9);
    fs.lineTo(-16.5, 8.3);
    fs.lineTo(-18.4, 8.3);
    fs.lineTo(-18.1, 0.9);
    fs.lineTo(-12.2, 0.9);
    add(new THREE.ExtrudeGeometry(fs, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 3 }), mag, 0, 0, -0.17);
    const fle = add(new THREE.CylinderGeometry(0.05, 0.05, 8.7, 8), cyan, (-12.2 - 16.5) / 2, (0.9 + 8.3) / 2, 0);
    fle.rotation.z = Math.atan2(4.3, 7.4);
    [0.25, -0.25].forEach((z) => {
      const dmd = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false }));
      dmd.position.set(-16.3, 5.0, z);
      dmd.rotation.z = Math.PI / 4;
      jet.add(dmd);
    });
    // Horizontal stabilisers.
    const hs = new THREE.Shape();
    hs.moveTo(-14.8, 0.6);
    hs.lineTo(-17.1, 6.4);
    hs.lineTo(-18.5, 6.4);
    hs.lineTo(-18.3, 0.6);
    hs.lineTo(-14.8, 0.6);
    const hg = new THREE.ExtrudeGeometry(hs, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2 });
    hg.rotateX(Math.PI / 2);
    [1, -1].forEach((sd) => {
      const m = new THREE.Mesh(hg, wingM);
      m.position.y = 0.75;
      m.scale.z = sd;
      m.castShadow = true;
      jet.add(m);
    });
    // Beacon and tail strobe.
    const beacon = this.sprite(this.glow, new THREE.Color(0xff2a2a), 1.8, true);
    beacon.position.set(2, 2.1, 0);
    jet.add(beacon);
    this.beacon = beacon;
    const ts = this.sprite(this.glow, new THREE.Color(0xffffff), 2.4, true);
    ts.position.set(-18.7, 0.1, 0);
    jet.add(ts);
    this.strobes.push(ts);
    // Landing gear.
    const gear = new THREE.Group();
    gear.name = "gear";
    jet.add(gear);
    this.gear = gear;
    const wheel = new THREE.CylinderGeometry(0.55, 0.55, 0.36, 28);
    const hub = new THREE.CylinderGeometry(0.28, 0.28, 0.38, 20);
    const leg = (x: number, z: number, top: number, len: number) => {
      const st = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, len, 12), chrome);
      st.position.set(x, top - len / 2, z);
      st.castShadow = true;
      gear.add(st);
      [-0.24, 0.24].forEach((dz) => {
        const w = new THREE.Mesh(wheel, rubber);
        w.rotation.x = Math.PI / 2;
        w.position.set(x, -3.45, z + dz);
        w.castShadow = true;
        gear.add(w);
        const h = new THREE.Mesh(hub, chrome);
        h.rotation.x = Math.PI / 2;
        h.position.set(x, -3.45, z + dz);
        gear.add(h);
      });
    };
    leg(-1.5, 2.9, -1.45, 2.0);
    leg(-1.5, -2.9, -1.45, 2.0);
    leg(13.2, 0, -1.8, 1.65);
    return jet;
  }

  private updateWorld(t: number) {
    const tau = t - 2.8;
    const cam = this.worldCam;
    const roll = clamp((tau - 1.0) / 0.6);
    const climb = clamp((tau - 1.6) / 1.0);
    let x = 46 * roll * roll;
    let y = 0;
    const cx = Math.max(0, Math.min(1.3, (tau - 1.6) / 1.0)); // keeps flying through the hand-off
    x += 150 * cx + 70 * cx * cx;
    y = 4 * cx + 78 * cx * cx;
    const pitch = 0.22 * smooth(0.7, 1.0, roll) + 0.04 * smooth(0, 0.4, climb);
    this.planeRoot.position.set(x, y, 0);
    this.planeRoot.rotation.z = pitch;
    this.gear.scale.y = Math.max(0.001, 1 - smooth(0.15, 0.55, climb));
    this.gear.visible = climb < 0.6;
    const thrust = smooth(0.0, 0.3, roll) * (1 - smooth(0.85, 1.0, climb) * 0.4);
    this.engGlows.forEach((g) => {
      g.material.opacity = thrust * (0.75 + Math.random() * 0.2);
    });
    this.blinkLights();
    this.clouds.visible = climb > 0.05;
    this.moon.position.set(x - 60, y + 90, 80);
    this.moon.target.position.set(x, y, 0);
    this.moon.target.updateMatrixWorld();
    this.planeRoot.updateMatrixWorld(true);
    const center = new THREE.Vector3();
    this.jet.getWorldPosition(center);
    if (tau < 1.0) {
      // Pull back out of the hero window.
      const s = ease(tau / 1.0);
      const wp = new THREE.Vector3();
      const wq = new THREE.Quaternion();
      this.portal.getWorldPosition(wp);
      this.portal.getWorldQuaternion(wq);
      const n = new THREE.Vector3(0, 0, 1).applyQuaternion(wq);
      const wUp = new THREE.Vector3(0, 1, 0).applyQuaternion(wq);
      const endPos = new THREE.Vector3(3, 4.6, 44);
      const endTgt = new THREE.Vector3(1.5, 3.2, 0);
      const d0 = 0.075 / Math.tan((25 * Math.PI) / 180);
      const D = endPos.distanceTo(wp);
      const dir = n.clone().lerp(endPos.clone().sub(wp).normalize(), s).normalize();
      const dist = d0 * Math.pow(D / d0, s);
      cam.position.copy(wp).addScaledVector(dir, dist);
      cam.up.copy(wUp.lerp(new THREE.Vector3(0, 1, 0), smooth(0, 0.6, s))).normalize();
      cam.lookAt(wp.clone().lerp(endTgt, smooth(0.05, 0.9, s)));
    } else {
      // Swing from the side shot into a chase camera framed like the globe's opening shot.
      const rollCam = new THREE.Vector3(3 + 0.62 * Math.min(x, 46 + 40 * climb), 4.6, 44);
      const q = new THREE.Quaternion();
      this.jet.getWorldQuaternion(q);
      const F = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const N = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const Z = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      const L = 37;
      const k = ease(climb);
      const chase = center.clone().addScaledVector(F, -2.05 * L).addScaledVector(N, 0.64 * L).addScaledVector(Z, 0.45 * L);
      cam.position.copy(rollCam.lerp(chase, k));
      cam.up.copy(new THREE.Vector3(0, 1, 0).lerp(N, k)).normalize();
      cam.lookAt(center.clone().lerp(center.clone().addScaledVector(F, 0.64 * L), k));
    }
  }

  private blinkLights() {
    const c = this.clock;
    const blink = Math.floor(c * 1.6) % 2 === 0 && (c * 1.6) % 1 < 0.12 ? 1 : 0;
    this.strobes.forEach((s) => {
      s.material.opacity = blink;
    });
    this.beacon.material.opacity = 0.35 + 0.65 * Math.max(0, Math.sin(c * 6));
  }

  // ── Globe ──────────────────────────────────────────────────────────

  private buildGlobe() {
    const dest = this.opts.destination;
    const s = new THREE.Scene();
    this.globe = s;
    const cam = new THREE.PerspectiveCamera(42, 1.6, 0.0005, 500);
    this.globeCam = cam;
    const loader = new THREE.TextureLoader();
    const day = loader.load(this.opts.textures.day);
    const lights = loader.load(this.opts.textures.lights);
    const spec = loader.load(this.opts.textures.spec);
    day.colorSpace = THREE.SRGBColorSpace;
    lights.colorSpace = THREE.SRGBColorSpace;
    [day, lights, spec].forEach((t) => {
      t.anisotropy = 8;
    });

    // Destination mask: lights up on arrival.
    const mc = document.createElement("canvas");
    mc.width = 2048;
    mc.height = 1024;
    const mg = mc.getContext("2d")!;
    mg.fillStyle = "#000";
    mg.fillRect(0, 0, 2048, 1024);
    mg.fillStyle = "#fff";
    mg.beginPath();
    dest.outline.forEach(([lon, lat], i) => {
      const X = ((lon + 180) / 360) * 2048;
      const Y = ((90 - lat) / 180) * 1024;
      if (i) mg.lineTo(X, Y);
      else mg.moveTo(X, Y);
    });
    mg.closePath();
    mg.fill();
    const mask = new THREE.CanvasTexture(mc);

    this.earthMat = new THREE.ShaderMaterial({
      uniforms: { dayT: { value: day }, nightT: { value: lights }, specT: { value: spec }, maskT: { value: mask }, glowOn: { value: 0 }, time: { value: 0 } },
      vertexShader:
        "varying vec2 vUv; varying vec3 vVN; void main(){ vUv = uv; vVN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader:
        "uniform sampler2D dayT; uniform sampler2D nightT; uniform sampler2D specT; uniform sampler2D maskT; uniform float glowOn; uniform float time; varying vec2 vUv; varying vec3 vVN;" +
        " void main(){ vec3 day = texture2D(dayT, vUv).rgb; vec3 lit = texture2D(nightT, vUv).rgb; float sp = texture2D(specT, vUv).r; float m = texture2D(maskT, vUv).r;" +
        " float L = pow(max(lit.r, max(lit.g, lit.b)), 1.3); float lum = dot(day, vec3(0.299,0.587,0.114)); vec3 base = vec3(lum)*0.075*(1.25 - sp*0.85) + vec3(0.004,0.006,0.012)*sp;" +
        " vec3 city = vec3(0.86,0.93,1.0)*L*2.4; float fr = 1.0 - max(dot(vVN, vec3(0.0,0.0,1.0)), 0.0); float rim = pow(fr, 3.0);" +
        " vec3 col = base + city + vec3(0.55,0.72,1.0)*rim*0.85; float pulse = 0.85 + 0.15*sin(time*3.0); float g = m*glowOn;" +
        " col += g*(vec3(1.0,0.95,0.88)*0.22*pulse + vec3(1.0,0.96,0.9)*L*4.2); gl_FragColor = vec4(col, 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}",
    });
    s.add(new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), this.earthMat));
    s.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(1.085, 96, 64),
        new THREE.ShaderMaterial({
          side: THREE.BackSide,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          vertexShader: "varying vec3 vVN; void main(){ vVN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
          fragmentShader:
            "varying vec3 vVN; void main(){ float i = pow(max(0.0, 0.66 - dot(vVN, vec3(0.0,0.0,1.0))), 4.0); gl_FragColor = vec4(vec3(0.62,0.78,1.0)*i*5.0, 1.0); }",
        }),
      ),
    );

    // Stars.
    const sp: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(80 + Math.random() * 40);
      sp.push(v.x, v.y, v.z);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
    s.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.75 })));

    // Lights for the jet.
    s.add(new THREE.HemisphereLight(0x8aa8ff, 0x101018, 0.8));
    const dl = new THREE.DirectionalLight(0xffffff, 0.9);
    dl.position.set(3, 5, 4);
    s.add(dl);
    const es = new THREE.Scene();
    es.background = new THREE.Color(0x2a2d34);
    s.environment = this.pmrem.fromScene(es, 0.04).texture;

    // Route home → destination.
    const A = ll(HOME.lat, HOME.lon);
    const B = ll(dest.lat, dest.lon);
    this.A = A;
    this.B = B;
    const om = Math.acos(A.dot(B));
    const cp: THREE.Vector3[] = [];
    for (let i = 0; i <= 80; i++) {
      const t = i / 80;
      const v = A.clone()
        .multiplyScalar(Math.sin((1 - t) * om))
        .add(B.clone().multiplyScalar(Math.sin(t * om)))
        .divideScalar(Math.sin(om));
      cp.push(v.multiplyScalar(1.012 + 0.06 * Math.sin(Math.PI * t)));
    }
    this.route = new THREE.CatmullRomCurve3(cp);
    s.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(this.route, 240, 0.0028, 6, false),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, toneMapped: false, depthWrite: false }),
      ),
    );
    this.progTube = new THREE.Mesh(new THREE.TubeGeometry(this.route, 240, 0.0036, 8, false), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
    s.add(this.progTube);
    this.progHalo = new THREE.Mesh(
      new THREE.TubeGeometry(this.route, 240, 0.012, 8, false),
      new THREE.MeshBasicMaterial({ color: 0xdfeeff, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
    );
    s.add(this.progHalo);
    const home = this.sprite(this.glow, new THREE.Color(0xffffff), 0.05, true);
    home.position.copy(A.clone().multiplyScalar(1.01));
    s.add(home);
    const rc = document.createElement("canvas");
    rc.width = rc.height = 128;
    const rg = rc.getContext("2d")!;
    rg.strokeStyle = "#FFFFFF";
    rg.lineWidth = 8;
    rg.beginPath();
    rg.arc(64, 64, 50, 0, Math.PI * 2);
    rg.stroke();
    this.destRing = this.sprite(new THREE.CanvasTexture(rc), new THREE.Color(0xfff3e2), 0.06, true);
    this.destRing.position.copy(B.clone().multiplyScalar(1.012));
    s.add(this.destRing);
    const destDot = this.sprite(this.glow, new THREE.Color(0xfff3e2), 0.045, true);
    destDot.position.copy(this.destRing.position);
    s.add(destDot);

    // The same jet, now flying over the globe.
    const j = this.jet.clone(true);
    j.traverse((o) => {
      if (o.name === "gear" || (o as THREE.Mesh).material === this.portalMat) o.visible = false;
    });
    j.position.set(0, 0, 0);
    this.gJetWrap = new THREE.Group();
    this.gJetWrap.add(j);
    s.add(this.gJetWrap);
    this.gJet = j;

    // Cameras.
    const north = new THREE.Vector3(0, 1, 0);
    const mid = A.clone().add(B).normalize();
    this.cruisePos = mid.clone().add(north.clone().multiplyScalar(0.28)).normalize().multiplyScalar(2.75);
    this.cruiseTgt = mid.clone().multiplyScalar(0.62).add(north.clone().multiplyScalar(0.06));
    this.arrivePos = B.clone().add(north.clone().multiplyScalar(0.32)).normalize().multiplyScalar(1.75);
    this.arriveTgt = B.clone().multiplyScalar(0.92);
    this.baseCruisePos = this.cruisePos.clone();
    this.baseArrivePos = this.arrivePos.clone();
  }

  /** Screen positions of the HOME and destination labels in the cruise framing. */
  private reportLabels() {
    if (!this.globeCam || !this.cruisePos) return;
    const cam = new THREE.PerspectiveCamera(42, this.width / this.height, 0.0005, 500);
    cam.position.copy(this.cruisePos);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.cruiseTgt);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const pr = (v: THREE.Vector3) => {
      const q = v.clone().project(cam);
      return { x: ((q.x + 1) / 2) * this.width, y: ((1 - q.y) / 2) * this.height };
    };
    this.opts.onLabels({ home: pr(this.A.clone().multiplyScalar(1.01)), dest: pr(this.B.clone().multiplyScalar(1.01)) });
  }

  private jetOnRoute(p: number) {
    const P = this.route.getPointAt(p);
    const N = P.clone().normalize();
    let F = this.route.getTangentAt(p);
    F = F.sub(N.clone().multiplyScalar(F.dot(N))).normalize();
    const Z = new THREE.Vector3().crossVectors(F, N);
    return { P, N, F, Z, q: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(F, N, Z)) };
  }

  private updateGlobe(t: number, p: number) {
    const cam = this.globeCam;
    const rev = ease((t - 5.62) / 1.45);
    const arr = ease((t - ARRIVE_T) / 1.5);
    const pp = clamp(p / 100);
    const J = this.jetOnRoute(Math.min(0.995, Math.max(0.005, pp)));
    this.gJetWrap.position.copy(J.P);
    this.gJetWrap.quaternion.copy(J.q);
    this.gJet.scale.setScalar(this.gJetScale * (1 - arr * 0.999));
    const drawn = Math.floor(240 * pp) * 8 * 6;
    this.progTube.geometry.setDrawRange(0, drawn);
    this.progHalo.geometry.setDrawRange(0, drawn);
    this.earthMat.uniforms.glowOn!.value = arr;
    this.earthMat.uniforms.time!.value = this.clock;
    const pulse = 1 + 0.35 * Math.sin(this.clock * 4);
    this.destRing.scale.setScalar(0.06 * pulse * (1 + arr * 1.5));
    this.destRing.material.opacity = 0.6 + 0.4 * arr;
    // Chase cam right behind the jet → pull back to the cruise framing → close in on the destination.
    const chasePos = J.P.clone().addScaledVector(J.F, -0.16).addScaledVector(J.N, 0.05).addScaledVector(J.Z, 0.035);
    const chaseTgt = J.P.clone().addScaledVector(J.F, 0.05);
    const pos = chasePos.lerp(this.cruisePos, rev);
    const tgt = chaseTgt.lerp(this.cruiseTgt, rev);
    pos.lerp(this.arrivePos, arr);
    tgt.lerp(this.arriveTgt, arr);
    cam.position.copy(pos);
    cam.up.copy(J.N.clone().lerp(new THREE.Vector3(0, 1, 0), rev)).normalize();
    cam.lookAt(tgt);
    cam.fov = 50 + (42 - 50) * rev;
    cam.updateProjectionMatrix();
  }

  // ── Sound (off until the viewer turns it on) ────────────────────────

  private enableAudio() {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    if (!this.actx) this.actx = new AC();
    const ctx = this.actx;
    if (ctx.state === "suspended") void ctx.resume();
    if (this.au) return;
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
    const mk = (type: BiquadFilterType, f: number, q?: number) => {
      const n = ctx.createBiquadFilter();
      n.type = type;
      n.frequency.value = f;
      if (q) n.Q.value = q;
      return n;
    };
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const hf = mk("lowpass", 420);
    const hum = ctx.createGain();
    hum.gain.value = 0;
    src.connect(hf);
    hf.connect(hum);
    hum.connect(ctx.destination);
    const src2 = ctx.createBufferSource();
    src2.buffer = buf;
    src2.loop = true;
    const ef = mk("bandpass", 300, 0.6);
    const eng = ctx.createGain();
    eng.gain.value = 0;
    src2.connect(ef);
    ef.connect(eng);
    eng.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = 60;
    const of = mk("lowpass", 380);
    const og = ctx.createGain();
    og.gain.value = 0;
    osc.connect(of);
    of.connect(og);
    og.connect(ctx.destination);
    src.start();
    src2.start();
    osc.start();
    this.au = { hum, eng, ef, osc, og };
  }

  private audioFrame(t: number) {
    const a = this.au;
    const ctx = this.actx;
    if (!a || !ctx) return;
    const on = this.sound;
    const now = ctx.currentTime;
    const set = (prm: AudioParam, v: number) => prm.setTargetAtTime(v, now, 0.12);
    const roll = clamp((t - 3.8) / 0.6);
    const climb = clamp((t - 4.4) / 1.0);
    const inGlobe = t > GLOBE_T;
    const thrust = t >= 3.6 && t < 5.7 ? 0.25 + 0.75 * Math.max(roll, climb) : 0;
    set(a.hum.gain, on ? (inGlobe ? 0.12 : 0.35) : 0);
    set(a.eng.gain, on ? thrust * 0.9 : 0);
    set(a.og.gain, on ? thrust * 0.08 : 0);
    set(a.ef.frequency, 250 + 1400 * thrust);
    set(a.osc.frequency, 55 + 110 * thrust);
    if (on && !this.spoke && t > 0.2 && t < 1.6 && window.speechSynthesis) {
      this.spoke = true;
      try {
        const { text, voice } = this.opts.destination.announce;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = voice;
        u.rate = 1.15;
        const prefix = voice.slice(0, 2);
        const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
        const chosen = voices.find((v) => v.lang === voice) ?? voices[0];
        if (chosen) u.voice = chosen;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      } catch {
        // Speech is a nicety.
      }
    }
    if (on && !this.chimed && t > ARRIVE_T + 0.2) {
      this.chimed = true;
      [660, 990].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0, now + i * 0.18);
        g.gain.linearRampToValueAtTime(0.18, now + i * 0.18 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 1.2);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(now + i * 0.18);
        o.stop(now + i * 0.18 + 1.3);
      });
    }
  }

  // ── Frame ──────────────────────────────────────────────────────────

  private frame(dt: number) {
    const r = this.renderer;
    this.clock += dt;

    // Repaint the hull wordmark once the display font has loaded.
    if (!this.logoFixed && document.fonts?.check?.('bold 40px "Bricolage Grotesque"')) {
      this.logoFixed = true;
      this.drawLogo(this.logoCanvas.getContext("2d")!);
      this.logoTex.needsUpdate = true;
    }

    // The plane follows real progress, never faster than a believable cruise.
    const target = this.done ? 100 : 10 + 90 * this.progress;
    if (this.t >= CRUISE_T + (this.done ? 0 : 0.2) && target > this.pShown) {
      // Ease toward the target (at least 2%/s so it never stalls just short), capped at cruise speed.
      const gap = target - this.pShown;
      const rate = this.done ? READY_PROGRESS_RATE : MAX_PROGRESS_RATE;
      const step = Math.min(rate * dt, Math.max(gap * Math.min(1, dt * (this.done ? 6 : 2)), 2 * dt));
      this.pShown = Math.min(target, this.pShown + step);
    }

    // Story time: the intro runs on its own; the cruise waits for the dub before landing.
    const ready = this.done && this.pShown >= 99.5;
    const hurry = this.done && this.t >= CRUISE_T ? (this.t < HOLD_T ? READY_CRUISE_SPEED : READY_LANDING_SPEED) : 1;
    let next = this.t + dt * storySpeed(this.t) * hurry;
    if (!ready && next > HOLD_T) next = Math.max(this.t, HOLD_T);
    this.t = next;
    const t = this.t;
    const p = t < CRUISE_T ? 10 : this.pShown;

    if (t < 2.8) {
      this.updateCabinCam(t);
      r.setRenderTarget(null);
      r.render(this.cabin, this.cabinCam);
    } else if (t < GLOBE_T) {
      if (t < 3.9) {
        this.updateCabinCam(Math.min(t, 3.2));
        r.setRenderTarget(this.cabinRT);
        r.render(this.cabin, this.cabinCam);
        r.setRenderTarget(null);
      }
      this.updateWorld(t);
      r.render(this.world, this.worldCam);
    } else {
      this.blinkLights();
      this.updateGlobe(t, p);
      r.setRenderTarget(null);
      r.render(this.globe, this.globeCam);
    }
    if (this.whiteEl) {
      const w = t < 5.42 ? 0 : t < GLOBE_T ? (0.85 * (t - 5.42)) / 0.18 : Math.max(0, 0.85 * (1 - (t - GLOBE_T) / 0.3));
      this.whiteEl.style.opacity = String(w);
    }
    this.audioFrame(t);

    const phase: FlightUi["phase"] =
      t < 1.2 ? "walk" : t < 1.9 ? "arm" : t < 2.8 ? "ticket" : t < 3.8 ? "pullout" : t < 4.4 ? "roll" : t < GLOBE_T ? "climb" : t < ARRIVE_T ? "cruise" : "arrive";
    const ui: FlightUi = {
      phase,
      p: Math.floor(p),
      sub: t > 0.15 && t < 1.85,
      tk: t < 2.8,
      st: t >= 2.3 && t < 2.8,
      gu: t >= 6.6 && t < 13.2,
      ar: t >= 13.6,
    };
    const prev = this.ui;
    if (!prev || (Object.keys(ui) as (keyof FlightUi)[]).some((k) => ui[k] !== prev[k])) {
      this.ui = ui;
      this.opts.onUi(ui);
    }
  }
}
