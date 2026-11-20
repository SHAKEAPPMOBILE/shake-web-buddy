import { useCallback, useEffect, useRef, useState } from "react";
import textureUrl from "@/assets/globe-texture.jpg";
import globeEurasia from "@/assets/discover-globe-eurasia.jpg";
import globeAmericas from "@/assets/discover-globe-americas.jpg";
import globePacific from "@/assets/discover-globe-pacific.jpg";

/* The golden disco globe. At rest it shows one of the three original pictures exactly as it is (so nothing is ever
   deformed). To move to the next one it dissolves into a real spinning sphere (the same pictures joined into one
   world map and wrapped round a ball), turns right to left to the next side, and dissolves into that picture. The
   turn is short, so the small imperfections of the joined map are never looked at, only the rotation is seen. */

const OUT = 320;                     // sphere canvas size in pixels
const TILT = (2.5 * Math.PI) / 180;  // the pictures are almost straight-on views
const TURN_MS = 1300;                // the spin from one side to the next
const FADE_MS = 200;                 // picture <-> sphere dissolve
const HOLD_IDLE_MS = 3200;           // how long each side stays still
const HOLD_BUSY_MS = 700;            // ...while searching
const DISC_RADIUS = 0.4;             // the part of each picture kept: just inside the globe's edge

// Order of travel, right to left: Americas -> Europe/Africa/Asia -> Pacific -> back to the Americas.
// `lon` is the longitude each picture is centred on (found by fitting it to the real map); the last repeats the first.
const SIDES = [
  { src: globeAmericas, lon: -63, cx: 0.5007, cy: 0.4927 },
  { src: globeEurasia, lon: 60.5, cx: 0.4984, cy: 0.4912 },
  { src: globePacific, lon: 182.5, cx: 0.5, cy: 0.4919 },
];
const LOOP_END_LON = SIDES[0].lon + 360;

function loadTexture(): Promise<{ data: Uint8ClampedArray; w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      if (!ctx) return reject(new Error("no canvas"));
      ctx.drawImage(img, 0, 0);
      try { resolve({ data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height }); } catch (e) { reject(e); }
    };
    img.onerror = reject;
    img.src = textureUrl;
  });
}

/** Sets up the sphere maths once; returns a function that paints the ball turned to a given longitude (degrees). */
function makeSphere(ctx: CanvasRenderingContext2D, tex: { data: Uint8ClampedArray; w: number; h: number }) {
  const { data: td, w: TW, h: TH } = tex;
  const D = OUT;
  const cosT = Math.cos(TILT), sinT = Math.sin(TILT);
  const at: number[] = [], lon0: number[] = [], vRow: number[] = [], shade: number[] = [], alpha: number[] = [], spec: number[] = [];
  for (let py = 0; py < D; py++) {
    for (let px = 0; px < D; px++) {
      const x = ((px + 0.5) / D) * 2 - 1;
      const y = 1 - ((py + 0.5) / D) * 2;
      const r2 = x * x + y * y;
      if (r2 >= 1) continue;
      const z = Math.sqrt(1 - r2);
      const y2 = y * cosT + z * sinT;
      const z2 = -y * sinT + z * cosT;
      const lat = Math.asin(Math.max(-1, Math.min(1, y2)));
      at.push((py * D + px) * 4);
      lon0.push(Math.atan2(x, z2));
      vRow.push(Math.min(TH - 1.001, Math.max(0, ((Math.PI / 2 - lat) / Math.PI) * (TH - 1))));
      shade.push(0.9 + 0.1 * z);
      spec.push(Math.pow(Math.max(0, (x * -0.45 + y * 0.55 + z * 0.7) / 0.97), 18) * 30);
      alpha.push(Math.max(0, Math.min(1, (1 - Math.sqrt(r2)) * (D / 2) / 1.6)));
    }
  }
  const n = at.length;
  const img = ctx.createImageData(D, D);
  const out = img.data;
  return (lonDeg: number) => {
    const theta = (lonDeg * Math.PI) / 180;
    for (let k = 0; k < n; k++) {
      // The surface slides right to left: the longitude under each pixel grows with the turn.
      const u = (((lon0[k] + theta) / (Math.PI * 2)) % 1 + 1) % 1 * TW;
      const x0 = Math.floor(u);
      const fx = u - x0;
      const x1 = x0 + 1 >= TW ? 0 : x0 + 1;
      const y0 = Math.floor(vRow[k]);
      const fy = vRow[k] - y0;
      const i00 = (y0 * TW + x0) * 4, i10 = (y0 * TW + x1) * 4, i01 = ((y0 + 1) * TW + x0) * 4, i11 = ((y0 + 1) * TW + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const s = shade[k], h = spec[k], o = at[k];
      out[o] = (td[i00] * w00 + td[i10] * w10 + td[i01] * w01 + td[i11] * w11) * s + h;
      out[o + 1] = (td[i00 + 1] * w00 + td[i10 + 1] * w10 + td[i01 + 1] * w01 + td[i11 + 1] * w11) * s + h;
      out[o + 2] = (td[i00 + 2] * w00 + td[i10 + 2] * w10 + td[i01 + 2] * w01 + td[i11 + 2] * w11) * s + h;
      out[o + 3] = alpha[k] * 255;
    }
    ctx.putImageData(img, 0, 0);
  };
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

export function DiscoGlobe({ spinning, className = "w-44 h-44", onFail }: { spinning: boolean; className?: string; onFail?: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const holdMs = useRef(HOLD_IDLE_MS);
  holdMs.current = spinning ? HOLD_BUSY_MS : HOLD_IDLE_MS;
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const [side, setSide] = useState(0);
  const [turning, setTurning] = useState(false); // true: the sphere is showing; false: a picture is showing
  const drawRef = useRef<((lon: number) => void) | null>(null);

  useEffect(() => {
    let alive = true;
    loadTexture().then((tex) => {
      const ctx = canvasRef.current?.getContext("2d");
      if (!alive || !ctx) return;
      drawRef.current = makeSphere(ctx, tex);
    }).catch(() => failRef.current?.());
    return () => { alive = false; };
  }, []);

  const turnTo = useCallback((from: number, done: () => void) => {
    const draw = drawRef.current;
    const lonA = SIDES[from].lon;
    const lonB = from === SIDES.length - 1 ? LOOP_END_LON : SIDES[from + 1].lon;
    if (!draw) { done(); return () => {}; }
    draw(lonA);
    setTurning(true); // picture dissolves into the ball
    let raf = 0;
    let startTimer: ReturnType<typeof setTimeout>;
    let alive = true;
    startTimer = setTimeout(() => {
      const t0 = performance.now();
      const step = (now: number) => {
        if (!alive) return;
        const p = Math.min(1, (now - t0) / TURN_MS);
        draw(lonA + (lonB - lonA) * ease(p));
        if (p < 1) raf = requestAnimationFrame(step);
        else { done(); }
      };
      raf = requestAnimationFrame(step);
    }, FADE_MS);
    return () => { alive = false; cancelAnimationFrame(raf); clearTimeout(startTimer); };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let cancelTurn: (() => void) | undefined;
    let alive = true;
    const rest = () => {
      timer = setTimeout(() => {
        if (!alive) return;
        cancelTurn = turnTo(side, () => {
          if (!alive) return;
          setSide((s) => (s + 1) % SIDES.length);
          setTurning(false); // the ball dissolves into the next picture
        });
      }, holdMs.current);
    };
    rest();
    return () => { alive = false; clearTimeout(timer); cancelTurn?.(); };
  }, [side, turnTo]);

  const size = 100 * (0.5 / DISC_RADIUS); // how much larger than the circle each picture is drawn, in %
  return (
    <div className={`${className} relative`} style={{ filter: "drop-shadow(0 25px 25px rgba(0,0,0,0.25))" }}>
      {SIDES.map((s, i) => (
        <img
          key={s.src}
          src={s.src}
          alt=""
          draggable={false}
          className="absolute max-w-none"
          style={{
            width: `${size}%`,
            left: `${50 - s.cx * size}%`,
            top: `${50 - s.cy * size}%`,
            clipPath: `circle(${DISC_RADIUS * 100}% at ${s.cx * 100}% ${s.cy * 100}%)`,
            opacity: i === side && !turning ? 1 : 0,
            transition: `opacity ${FADE_MS}ms ease`,
          }}
        />
      ))}
      <canvas
        ref={canvasRef}
        width={OUT}
        height={OUT}
        className="absolute inset-0 w-full h-full"
        style={{ opacity: turning ? 1 : 0, transition: `opacity ${FADE_MS}ms ease` }}
      />
    </div>
  );
}
