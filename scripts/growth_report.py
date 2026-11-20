#!/usr/bin/env python3
"""Turns /tmp/shake_mc.json (from growth_montecarlo.py) into one self-contained HTML page with the charts."""
import json, os
d = json.load(open("/tmp/shake_mc.json"))
COL = {"base": "#6b7280", "push": "#3b82f6", "engine": "#10b981"}
NAME = {"base": "Today's pace", "push": "Growth push (signups x2-4 from month 3)", "engine": "Push + fix retention and activation"}
W, H, PADL, PADB, PADT = 640, 300, 56, 30, 14

def chart(key, title, fmt):
    top = max(d[s][key]["p90"][-1] for s in COL) * 1.1 or 1
    x = lambda m: PADL + (W - PADL - 12) * m / 11
    y = lambda v: PADT + (H - PADT - PADB) * (1 - v / top)
    out = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="{title}">']
    for i in range(5):
        v = top * i / 4
        out.append(f'<line x1="{PADL}" x2="{W-12}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="var(--grid)"/><text x="{PADL-8}" y="{y(v)+4:.1f}" text-anchor="end" class="ax">{fmt(v)}</text>')
    for m in range(0, 12, 2):
        out.append(f'<text x="{x(m):.1f}" y="{H-8}" text-anchor="middle" class="ax">M{m+1}</text>')
    for s in COL:
        lo, mid, hi = d[s][key]["p10"], d[s][key]["p50"], d[s][key]["p90"]
        band = " ".join(f"{x(m):.1f},{y(hi[m]):.1f}" for m in range(12)) + " " + " ".join(f"{x(m):.1f},{y(lo[m]):.1f}" for m in range(11, -1, -1))
        out.append(f'<polygon points="{band}" fill="{COL[s]}" opacity="0.15"/>')
        out.append(f'<polyline points="{" ".join(f"{x(m):.1f},{y(mid[m]):.1f}" for m in range(12))}" fill="none" stroke="{COL[s]}" stroke-width="2.5"/>')
    out.append("</svg>")
    return f"<h3>{title}</h3>" + "".join(out)

def row(key, label, fmt):
    cells = "".join(f'<td>{fmt(d[s][key]["p50"][-1])}<br><span class="rng">{fmt(d[s][key]["p10"][-1])} to {fmt(d[s][key]["p90"][-1])}</span></td>' for s in COL)
    return f"<tr><th>{label}</th>{cells}</tr>"

n = lambda v: f"{v:,.0f}"
usd = lambda v: f"${v:,.0f}"
odds = lambda s, k: f'{d[s]["odds"][k]:.0%}'
legend = "".join(f'<span class="lg"><i style="background:{COL[s]}"></i>{NAME[s]}</span>' for s in COL)
html = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SHAKE 12-month simulation</title>
<style>
:root{{--bg:#fff;--fg:#111827;--mut:#6b7280;--grid:#e5e7eb;--card:#f9fafb}}
@media (prefers-color-scheme:dark){{:root{{--bg:#0b0f14;--fg:#e5e7eb;--mut:#9ca3af;--grid:#1f2937;--card:#111827}}}}
body{{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,system-ui,sans-serif}}
main{{max-width:760px;margin:0 auto;padding:24px 16px 64px}} h1{{font-size:26px;margin:0 0 4px}} h3{{margin:28px 0 6px;font-size:16px}}
.sub{{color:var(--mut);margin:0 0 16px}} svg{{width:100%;height:auto}} .ax{{fill:var(--mut);font-size:11px}}
.lg{{display:inline-flex;align-items:center;gap:6px;margin:0 14px 6px 0;font-size:13px}} .lg i{{width:12px;height:12px;border-radius:3px;display:inline-block}}
table{{width:100%;border-collapse:collapse;font-size:14px;margin-top:8px}} th,td{{padding:8px 6px;border-bottom:1px solid var(--grid);text-align:right;vertical-align:top}} th{{text-align:left;font-weight:600}} thead th{{text-align:right;font-size:12px;color:var(--mut)}}
.rng{{color:var(--mut);font-size:12px}} .card{{background:var(--card);border-radius:14px;padding:14px 16px;margin:16px 0}} li{{margin:4px 0}}
</style></head><body><main>
<h1>SHAKE: 12 months ahead</h1>
<p class="sub">20,000 simulated futures, calibrated on your real numbers from 15 Nov 2026. Solid line = typical outcome, shaded band = 80% of outcomes (10th to 90th percentile).</p>
<div class="card"><b>Bottom line.</b> At today's pace SHAKE ends the year with about {n(d['base']['active']['p50'][-1])} monthly active people and {usd(d['base']['mrr']['p50'][-1])} a month from SHAKE Alerts. More signups alone barely moves it. What moves it is keeping the people who join and getting more of them to become active. Reaching $500 a month from Alerts needs about 2,400 active people.</div>
<div>{legend}</div>
{chart("active", "Monthly active people", n)}
{chart("mrr", "Net monthly revenue from SHAKE Alerts (after Apple's 15%)", usd)}
<h3>Month 12, typical outcome (and 10th to 90th percentile)</h3>
<table><thead><tr><th></th><th>Today's pace</th><th>Growth push</th><th>Push + fix retention</th></tr></thead>
{row("registered","Registered people",n)}{row("active","Monthly active people",n)}{row("paid","Paid Alerts subscribers",n)}{row("mrr","Net monthly revenue",usd)}{row("revenue","Revenue over the 12 months",usd)}</table>
<h3>Odds of reaching a target by month 12</h3>
<table><thead><tr><th></th><th>Today's pace</th><th>Growth push</th><th>Push + fix retention</th></tr></thead>
<tr><th>100+ active people</th>{"".join(f"<td>{odds(s,'active_ge_100')}</td>" for s in COL)}</tr>
<tr><th>250+ active people</th>{"".join(f"<td>{odds(s,'active_ge_250')}</td>" for s in COL)}</tr>
<tr><th>$50+ a month from Alerts</th>{"".join(f"<td>{odds(s,'mrr_ge_50')}</td>" for s in COL)}</tr>
<tr><th>$100+ a month from Alerts</th>{"".join(f"<td>{odds(s,'mrr_ge_100')}</td>" for s in COL)}</tr></table>
<h3>What the model is built on</h3>
<div class="card"><b>Real data:</b>
<ul><li>455 profiles, about 40 signups a month (26 to 66 since May, no clear trend).</li><li>85 people ever active (19%), 28 active in 60 days, 18 in 30 days, 7 in 7 days.</li><li>1 paid SHAKE Alerts subscriber, no plan payments yet.</li></ul>
<b>Assumptions (guesses with a range, not data):</b>
<ul><li>About 55% of active people are still active next month (75% in the retention scenario).</li><li>About 5% of iPhone users start the free month each month, and half turn into paying.</li><li>About 12% of paying subscribers cancel each month; about 70% of users are on iPhone (Alerts billing is iPhone-only today).</li></ul>
<b>Left out:</b> paid events and ticket fees (no payments in the data yet), Android billing, and the premium plan.</div>
<p class="sub">The model reproduces today's 18 monthly active people from the signup rate, activation and retention, which is a good sign the structure is right. Re-run it as real retention and subscription numbers arrive: <code>python3 scripts/growth_montecarlo.py</code> then <code>python3 scripts/growth_report.py</code>.</p>
</main></body></html>"""
dest = os.path.expanduser("~/Desktop/shake-growth-simulation.html")
open(dest, "w").write(html); print("wrote", dest)
