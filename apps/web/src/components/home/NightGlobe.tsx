/**
 * Earth at night: a slowly turning globe with city lights and faint
 * connections between continents. Coastlines are Natural Earth 1:50m land
 * (world-atlas), loaded lazily so the page paints first.
 */
import { useEffect, useRef } from "react";
import { geoInterpolate, geoOrthographic, geoPath } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, LineString } from "geojson";

const TILT = -18;
const RAD = Math.PI / 180;
const toVec = (lon: number, lat: number): [number, number, number] => {
  const l = lon * RAD;
  const p = lat * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
};

// [lon, lat, size 1–5]
const METROS: [number, number, number][] = [
  // North America
  [-74, 40.7, 5], [-71.1, 42.4, 3], [-75.2, 40, 3], [-77, 38.9, 3], [-87.6, 41.9, 4], [-83, 42.3, 2], [-79.4, 43.7, 3], [-73.6, 45.5, 2],
  [-84.4, 33.7, 3], [-80.2, 25.8, 3], [-95.4, 29.8, 3], [-96.8, 32.8, 3], [-98.5, 29.4, 2], [-105, 39.7, 2], [-112, 33.4, 2], [-118.2, 34, 5],
  [-117.2, 32.7, 2], [-122.4, 37.8, 3], [-122.3, 47.6, 2], [-123.1, 49.3, 2], [-93.3, 45, 2], [-90.2, 38.6, 2], [-86.8, 36.2, 1], [-80.8, 35.2, 1],
  [-90, 30, 1], [-111.9, 40.8, 1], [-81.7, 41.5, 2], [-80, 40.4, 1], [-99.1, 19.4, 5], [-103.3, 20.7, 2], [-100.3, 25.7, 2], [-98.2, 19, 2], [-82.4, 23.1, 1],
  // South America
  [-46.6, -23.5, 5], [-43.2, -22.9, 4], [-58.4, -34.6, 4], [-77, -12, 3], [-74.1, 4.7, 3], [-70.6, -33.4, 3], [-66.9, 10.5, 2], [-43.9, -19.9, 2],
  [-47.9, -15.8, 2], [-34.9, -8, 2], [-38.5, -13, 2], [-38.5, -3.7, 2], [-78.5, -0.2, 1], [-75.6, 6.2, 2], [-51.2, -30, 2], [-56.2, -34.9, 1], [-49.3, -25.4, 2],
  // Europe
  [-0.1, 51.5, 5], [-2.2, 53.5, 3], [-1.9, 52.5, 2], [-4.25, 55.9, 1], [-6.3, 53.3, 1], [2.35, 48.86, 5], [4.8, 45.8, 2], [5.4, 43.3, 2],
  [-3.7, 40.4, 3], [2.2, 41.4, 3], [-9.1, 38.7, 2], [13.4, 52.5, 3], [10, 53.6, 2], [11.6, 48.1, 2], [7, 51.4, 4], [8.7, 50.1, 2], [4.9, 52.4, 3],
  [4.35, 50.85, 3], [8.5, 47.4, 2], [9.2, 45.5, 3], [12.5, 41.9, 3], [14.3, 40.9, 2], [16.4, 48.2, 2], [14.4, 50.1, 2], [21, 52.2, 2], [19, 47.5, 2],
  [26.1, 44.4, 2], [23.7, 38, 2], [29, 41, 4], [37.6, 55.75, 5], [30.3, 59.9, 3], [30.5, 50.45, 3], [18.1, 59.3, 2], [12.6, 55.7, 1], [10.75, 59.9, 1], [24.9, 60.2, 1],
  // Africa and the Middle East
  [31.2, 30, 5], [29.9, 31.2, 2], [31.2, 27.2, 1], [32.6, 25.7, 1], [3.4, 6.5, 4], [7.5, 9.1, 1], [8.5, 12, 2], [-0.2, 5.6, 2], [-4, 5.3, 2], [-17.4, 14.7, 1],
  [-7.6, 33.6, 2], [3, 36.75, 2], [10.2, 36.8, 1], [28, -26.2, 4], [18.4, -33.9, 2], [31, -29.9, 2], [36.8, -1.3, 2], [38.7, 9, 2], [15.3, -4.3, 2], [13.2, -8.8, 1],
  [39.3, -6.8, 1], [32.5, 15.6, 1], [34.8, 32.1, 2], [35.5, 33.9, 1], [46.7, 24.7, 3], [39.2, 21.5, 2], [55.3, 25.2, 3], [51.5, 25.3, 1], [48, 29.4, 2],
  [44.4, 33.3, 3], [51.4, 35.7, 4], [59.6, 36.3, 1], [51.7, 32.7, 1], [67, 24.9, 4], [74.3, 31.5, 4], [73, 33.7, 2], [69.2, 34.5, 1],
  // South Asia
  [77.2, 28.6, 5], [72.9, 19.1, 5], [88.4, 22.6, 4], [90.4, 23.8, 4], [80.3, 13.1, 3], [77.6, 13, 3], [78.5, 17.4, 3], [72.6, 23, 3], [73.9, 18.5, 2],
  [80.9, 26.8, 2], [80.3, 26.4, 2], [85.1, 25.6, 2], [75.8, 26.9, 2], [79.9, 6.9, 1], [85.3, 27.7, 1],
  // East and Southeast Asia (North Korea left dark on purpose, as it is at night)
  [116.4, 39.9, 5], [117.2, 39.1, 3], [121.5, 31.2, 5], [118.8, 32.1, 2], [120.2, 30.3, 3], [113.3, 23.1, 5], [114.1, 22.5, 4], [114.2, 22.3, 3],
  [114.3, 30.6, 3], [104.1, 30.7, 3], [106.5, 29.6, 3], [108.9, 34.3, 2], [113.6, 34.7, 2], [123.4, 41.8, 2], [126.6, 45.8, 1], [120.4, 36.1, 2],
  [121.5, 25, 3], [127, 37.6, 5], [129, 35.2, 2], [139.7, 35.7, 5], [135.5, 34.7, 4], [136.9, 35.2, 3], [130.4, 33.6, 2], [141.35, 43.06, 1],
  [121, 14.6, 4], [100.5, 13.75, 4], [106.7, 10.8, 3], [105.8, 21, 3], [101.7, 3.1, 3], [103.8, 1.35, 3], [106.8, -6.2, 5], [112.75, -7.25, 2],
  [107.6, -6.9, 2], [96.2, 16.8, 1],
  // Oceania and northern Asia
  [151.2, -33.9, 3], [145, -37.8, 3], [153, -27.5, 2], [115.9, -31.95, 2], [138.6, -34.9, 1], [174.8, -36.85, 1], [82.9, 55, 1], [60.6, 56.8, 1],
];

interface Light {
  p: [number, number];
  v: [number, number, number];
  b: number;
  s: number;
  ph: number;
}

/** City lights, each metro scattered into a small cluster so it glows like a city. Seeded, so identical on every load. */
function buildLights(): Light[] {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => {
    let u = 0;
    while (!u) u = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const lights: Light[] = [];
  for (const [lon, lat, w] of METROS) {
    const n = 2 + w * w * 2;
    const spread = 0.35 + w * 0.22; // bigger cities: more lights, wider sprawl (degrees)
    for (let k = 0; k < n; k++) {
      const core = k === 0;
      const lo = core ? lon : lon + (gauss() * spread) / Math.cos(lat * RAD);
      const la = core ? lat : lat + gauss() * spread;
      lights.push({
        p: [lo, la],
        v: toVec(lo, la),
        b: core ? 0.32 + w * 0.07 : 0.1 + rand() * 0.22,
        s: core ? 5 + w * 1.8 : 2.5 + rand() * 3,
        ph: rand() * 6.28,
      });
    }
  }
  return lights;
}

// Faint connections between cities on every continent.
const HUBS: [number, number][] = [
  [-74.0, 40.7], [-99.1, 19.4], [-46.6, -23.5], [-58.4, -34.6], [-0.1, 51.5], [2.35, 48.86], [13.4, 52.5], [37.6, 55.75],
  [31.2, 30.0], [3.4, 6.5], [36.8, -1.3], [28.0, -26.2], [55.3, 25.2], [72.9, 19.1], [77.2, 28.6], [100.5, 13.75],
  [116.4, 39.9], [121.5, 31.2], [126.98, 37.57], [139.7, 35.7], [106.8, -6.2], [151.2, -33.9], [-122.4, 37.8], [-79.4, 43.7],
];
const ARCS: [number, number][] = [[4, 8], [0, 5], [2, 9], [13, 16], [19, 22], [6, 12], [17, 21], [3, 10], [7, 14], [1, 23], [11, 20], [18, 15], [22, 0], [5, 13]];

/** One soft glow, drawn once and stamped for every light. */
function makeSprite(): HTMLCanvasElement {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 64;
  const g = sprite.getContext("2d")!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.08, "rgba(255,255,255,0.75)");
  r.addColorStop(0.3, "rgba(235,238,245,0.18)");
  r.addColorStop(1, "rgba(235,238,245,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return sprite;
}

let landPromise: Promise<FeatureCollection | Feature> | null = null;
function loadLand() {
  landPromise ??= Promise.all([import("topojson-client"), import("world-atlas/land-50m.json")]).then(([topojson, atlas]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const topology = (atlas as any).default ?? atlas;
    return topojson.feature(topology, topology.objects.land) as FeatureCollection | Feature;
  });
  return landPromise;
}

export function NightGlobe({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;

    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const projection = geoOrthographic().clipAngle(90).precision(0.5);
    const path = geoPath(projection, ctx);
    const sphere = { type: "Sphere" } as const;
    const lights = buildLights();
    const sprite = makeSprite();
    const arcLines: LineString[] = ARCS.map(([a, b]) => ({ type: "LineString", coordinates: [HUBS[a]!, HUBS[b]!] }));
    const arcInterp = ARCS.map(([a, b]) => geoInterpolate(HUBS[a]!, HUBS[b]!));
    let land: FeatureCollection | Feature<Geometry> | null = null;

    let W = 0;
    let H = 0;
    let dpr = 1;
    let lambda = 20;
    const t0 = performance.now();
    let last = t0;
    let frame = 0;
    let disposed = false;

    const size = () => {
      const r = cv.getBoundingClientRect();
      dpr = Math.min(2, devicePixelRatio || 1);
      W = r.width;
      H = r.height;
      cv.width = Math.max(1, W * dpr);
      cv.height = Math.max(1, H * dpr);
    };

    const draw = (now: number) => {
      if (!W || !H) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const R = Math.min(W * 0.42, H * 0.46);
      const cx = W / 2;
      const cy = H / 2 - 4;
      projection.translate([cx, cy]).scale(R).rotate([lambda, TILT]);
      const c = toVec(-lambda, -TILT); // centre of the side facing us
      const t = (now - t0) / 1000;

      // Afterglow: a soft halo around the planet, kept inside the canvas so
      // it fades out instead of being cut off flat at the edges.
      const haloR = Math.max(R * 1.05, Math.min(R * 1.34, cy - 2, H - cy - 2, cx - 2));
      const halo = ctx.createRadialGradient(cx, cy, R * 0.92, cx, cy, haloR);
      halo.addColorStop(0, "rgba(225,230,240,0.22)");
      halo.addColorStop(0.3, "rgba(225,230,240,0.08)");
      halo.addColorStop(1, "rgba(225,230,240,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, haloR, 0, 7);
      ctx.fill();

      // Night ocean, faintly lit from the upper left.
      const ocean = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      ocean.addColorStop(0, "#131518");
      ocean.addColorStop(1, "#050607");
      ctx.beginPath();
      path(sphere);
      ctx.fillStyle = ocean;
      ctx.fill();

      // Land: a shade lighter than the sea, with a faint coastline.
      if (land) {
        ctx.beginPath();
        path(land);
        ctx.fillStyle = "#16181c";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = 0.6;
        ctx.lineJoin = "round";
        ctx.stroke();
      }

      // City lights, added together so dense regions bloom.
      ctx.globalCompositeOperation = "lighter";
      for (const L of lights) {
        const d = L.v[0] * c[0] + L.v[1] * c[1] + L.v[2] * c[2];
        if (d <= 0.05) continue; // behind the globe
        const fade = Math.min(1, (d - 0.05) / 0.35);
        const flicker = 0.88 + 0.12 * Math.sin(t * 1.3 + L.ph);
        const [x, y] = projection(L.p)!;
        ctx.globalAlpha = L.b * fade * flicker;
        ctx.drawImage(sprite, x - L.s, y - L.s, L.s * 2, L.s * 2);
      }

      // Connections and travelling pulses.
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      arcLines.forEach((line, i) => {
        ctx.beginPath();
        path(line);
        ctx.strokeStyle = "rgba(255,255,255,0.10)";
        ctx.stroke();
        const head = (t * 0.2 + i * 0.31) % 1.5;
        if (head > 1) return;
        const p = arcInterp[i]!(head);
        const v = toVec(p[0], p[1]);
        if (v[0] * c[0] + v[1] * c[1] + v[2] * c[2] < 0.05) return;
        const [x, y] = projection(p)!;
        ctx.globalAlpha = 0.9;
        ctx.drawImage(sprite, x - 6, y - 6, 12, 12);
      });
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";

      // Atmosphere at the edge: brightest at the horizon, fading inward.
      const limb = ctx.createRadialGradient(cx, cy, R * 0.8, cx, cy, R);
      limb.addColorStop(0, "rgba(220,225,235,0)");
      limb.addColorStop(1, "rgba(220,225,235,0.16)");
      ctx.beginPath();
      path(sphere);
      ctx.fillStyle = limb;
      ctx.fill();
      ctx.strokeStyle = "rgba(230,234,242,0.32)";
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const loop = (now: number) => {
      const dt = now - last;
      // ~4° per second at ~30 fps; skip work while the tab is hidden.
      if (dt >= 33 && !document.hidden) {
        lambda = (lambda + dt * 0.004) % 360;
        last = now;
        draw(now);
      }
      frame = requestAnimationFrame(loop);
    };

    const observer = new ResizeObserver(() => {
      size();
      draw(performance.now());
    });
    observer.observe(cv);
    size();
    draw(performance.now());
    if (!reduce) frame = requestAnimationFrame(loop);

    void loadLand().then(
      (feature) => {
        if (disposed) return;
        land = feature;
        draw(performance.now());
      },
      () => undefined, // Lights alone still read as a globe.
    );

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden className={className} />;
}
