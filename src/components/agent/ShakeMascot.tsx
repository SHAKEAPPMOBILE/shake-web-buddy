import { useEffect, useRef, useState } from "react";

export type MascotMood = "idle" | "listening" | "thinking" | "talking" | "happy";

interface ShakeMascotProps {
  size?: number;
  mood?: MascotMood;
  /** Where the pupils glance, -1..1 on each axis (e.g. towards the user's finger). */
  look?: { x: number; y: number };
  className?: string;
}

/**
 * ONE: the SHAKE "S" logo with eyes and a smile, drawn as vector shapes so he is tiny, transparent over any screen,
 * and can change expression. Idle: eyes wander and blink. Listening: eyes wide. Thinking: eyes look up. Talking: mouth moves.
 */
export function ShakeMascot({ size = 64, mood = "idle", look, className }: ShakeMascotProps) {
  const [blink, setBlink] = useState(false);
  const [wander, setWander] = useState({ x: 0, y: 0 });
  const wanderTimer = useRef<number>();

  // blink every few seconds
  useEffect(() => {
    let t: number;
    const loop = () => {
      t = window.setTimeout(() => {
        setBlink(true);
        window.setTimeout(() => setBlink(false), 130);
        loop();
      }, 2600 + Math.random() * 3400);
    };
    loop();
    return () => window.clearTimeout(t);
  }, []);

  // idle glance around
  useEffect(() => {
    if (mood !== "idle" || look) return;
    const loop = () => {
      wanderTimer.current = window.setTimeout(() => {
        setWander({ x: (Math.random() * 2 - 1) * 0.9, y: (Math.random() * 2 - 1) * 0.6 });
        loop();
      }, 1400 + Math.random() * 2200);
    };
    loop();
    return () => window.clearTimeout(wanderTimer.current);
  }, [mood, look]);

  const gaze = mood === "thinking" ? { x: 0.35, y: -1 } : look ?? (mood === "idle" ? wander : { x: 0, y: 0 });
  const wide = mood === "listening" ? 1.14 : 1;
  const px = gaze.x * 7;
  const py = gaze.y * 6;

  return (
    <svg
      viewBox="90 70 300 345"
      width={size}
      height={(size * 345) / 300}
      className={className}
      role="img"
      aria-label="ONE"
      style={{ overflow: "visible", isolation: "isolate" }}
    >
      <style>{`
        .one-talk { transform-origin: 237px 243px; animation: oneTalk .28s ease-in-out infinite alternate; }
        @keyframes oneTalk { from { transform: scaleY(.55) } to { transform: scaleY(1.9) } }
      `}</style>
      <ellipse cx="240" cy="408" rx="120" ry="8" fill="rgba(60,40,120,.14)" />
      <g style={{ mixBlendMode: "multiply" }} opacity="0.96">
        <path d="M103 172 C103 120 150 85 200 85 C250 85 282 120 282 172 Z" fill="#FFA033" />
        <path d="M190 168 C200 110 240 80 290 80 L345 80 C362 80 372 92 370 108 C368 140 345 168 300 168 Z" fill="#7F78FF" />
        <path d="M103 197 L225 197 C225 250 190 290 160 290 C125 290 103 255 103 197 Z" fill="#B040E0" />
        <path d="M205 290 C195 240 230 197 280 197 C335 197 375 235 375 290 Z" fill="#F5D020" />
        <path d="M100 306 L278 306 C270 365 235 400 190 400 C140 400 100 390 100 362 C100 332 100 318 100 306 Z" fill="#F0406A" />
        <path d="M200 400 C210 340 245 306 290 306 L360 306 C372 306 380 312 378 325 C372 370 335 400 285 400 Z" fill="#14D585" />
      </g>
      {/* cheeks */}
      <ellipse cx="150" cy="228" rx="16" ry="10" fill="#FF6FA0" opacity=".35" />
      <ellipse cx="324" cy="226" rx="16" ry="10" fill="#FF6FA0" opacity=".35" />
      {/* eyes */}
      {[{ cx: 190, cy: 186 }, { cx: 285, cy: 181 }].map((e, i) => (
        <g key={i} transform={`translate(${e.cx} ${e.cy}) scale(${wide} ${blink ? 0.08 : wide})`} style={{ transition: "transform .12s" }}>
          <ellipse cx="0" cy="0" rx="33" ry="36" fill="#fff" />
          <g style={{ transform: `translate(${px}px, ${py}px)`, transition: "transform .35s cubic-bezier(.3,1.4,.5,1)" }}>
            <ellipse cx="0" cy="2" rx="21" ry="23" fill="#241A55" />
            <circle cx="-7" cy="-7" r="6.5" fill="#fff" />
            <circle cx="8" cy="9" r="3" fill="#fff" opacity=".8" />
          </g>
        </g>
      ))}
      {/* mouth */}
      {mood === "talking" ? (
        <ellipse className="one-talk" cx="237" cy="243" rx="15" ry="7" fill="#3a1030" />
      ) : mood === "happy" || mood === "listening" ? (
        <path d="M212 236 Q237 268 262 236 Q237 248 212 236 Z" fill="#3a1030" stroke="#3a1030" strokeWidth="5" strokeLinejoin="round" />
      ) : (
        <path d="M218 241 Q237 256 256 241" fill="none" stroke="#2a1a3a" strokeWidth="6" strokeLinecap="round" />
      )}
    </svg>
  );
}
