import { useMemo } from "react";
import { createPortal } from "react-dom";

// The burst that plays when a round action button is pressed: a soft vintage fan of wide flat wedges in retro colours (like a 70s sunburst
// rug) that blooms in a halo around the pressed button and then fades away gently. It is only ever a background:
//  - on the home screen it is a full-screen layer that sits BELOW the screen that opens (a portal, z-index 30);
//  - `inside` renders the same fan as the opened screen's own background (z-index -1 in its stacking context), already part-way through its
//    animation (`elapsedMs`), so the new screen's elements always appear on top of it and the fan fades out gently behind them.
// x, y are the button's centre in screen pixels. Styles: .rainbow-screen / .rb-screen-fan in index.css.
const COLORS = ["#2A4FB5", "#6FB04A", "#F5EDE0", "#F58A2E", "#F2A0C4", "#7A2370", "#E3B92F", "#8FD3D8", "#E8452F", "#7D7B77"]; // cobalt, green, cream, orange, pink, plum, mustard, aqua, red, grey
const WIDTHS = [1.0, 1.7, 0.8, 1.4, 2.0, 0.9, 1.5, 1.1, 1.8, 0.7]; // uneven wedge widths, like the rug

export function RainbowBurst({ x, y, inside = false, elapsedMs = 0 }: { x: number; y: number; inside?: boolean; elapsedMs?: number }) {
  const gradient = useMemo(() => {
    const n = 20; // two turns of the palette
    const raw = Array.from({ length: n }, (_, i) => WIDTHS[(i * 3) % WIDTHS.length]);
    const total = raw.reduce((a, b) => a + b, 0);
    let at = 0;
    const stops: string[] = [];
    raw.forEach((w, i) => {
      const from = at;
      at += (w / total) * 360;
      stops.push(`${COLORS[(i * 3) % COLORS.length]} ${from.toFixed(1)}deg ${(at - 0.5).toFixed(1)}deg`);
      stops.push(`rgba(45, 30, 30, 0.5) ${(at - 0.5).toFixed(1)}deg ${at.toFixed(1)}deg`); // the thin dark line between wedges, as on the rug
    });
    return `conic-gradient(from 0deg, ${stops.join(", ")})`;
  }, []);
  if (typeof document === "undefined") return null;
  const size = 310; // the halo's diameter: wedges reach about 90px beyond the button's edge, fading as they go
  const delay = elapsedMs > 0 ? { animationDelay: `-${Math.round(elapsedMs)}ms` } : undefined; // continue from where the home-screen fan had got to
  const layer = (
    <div className={inside ? "rainbow-screen rb-inside" : "rainbow-screen"} style={delay} aria-hidden="true">
      <i className="rb-screen-fan" style={{ left: x - size / 2, top: y - size / 2, width: size, height: size, background: gradient, ...delay }} />
    </div>
  );
  return inside ? layer : createPortal(layer, document.body);
}
