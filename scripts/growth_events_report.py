#!/usr/bin/env python3
"""Turns /tmp/shake_events.json (from growth_events.py) into one self-contained HTML page (same look as shake-path-to-1000.html).
Run:  python3 scripts/growth_events_report.py [out.html]
"""
import json, sys, os

d = json.load(open("/tmp/shake_events.json"))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/Desktop/shake-forecast-with-events.html")
P, O = d["lisfirst6"], d["organic"]
R, N = d["retreats"], d["nye"]
usd = lambda v: ("-" if v < 0 else "") + f"${abs(v):,.0f}"
pc = lambda v: f"{v:.0%}"
MONTHS = ["Dec 26", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov 27"]

# New Year's Eve: the ticket price that breaks even at 40 guests, and one that earns $2,000 (median costs).
def price_for(guests, net): return ((N["fixed_p50"] + net) / guests + N["cost_pp_p50"] + 0.30) / 0.971
nye_be40, nye_2k40 = price_for(40, 0), price_for(40, 2000)
nye_margin = N["price_p50"] * 0.971 - 0.30 - N["cost_pp_p50"]       # left per guest after the card fee and food/drinks/DJ
nye_fixed_be40 = 40 * nye_margin                                      # the fixed cost a full 40 guests can pay for
ret_guests = R["guests_by_retreat"][1]["p50"]


def tile(big, small, note=""):
    return f'<div class="tile"><div class="big">{big}</div><div class="small">{small}</div><div class="note">{note}</div></div>'


tiles = "".join([
    tile(usd(P["all_year"]["p50"]), "net for the year with events (median)", f"app alone: {usd(P['core_year']['p50'])}. Range {usd(P['all_year']['p10'])} to {usd(P['all_year']['p90'])}"),
    tile(usd(P["avg_monthly_all_p50"]), "average month with events", f"app alone: {usd(P['avg_monthly_core_p50'])} a month"),
    tile(pc(P["p_avg_1000_all"]), "chance the year averages $1,000+ a month", f"app alone: {pc(P['p_avg_1000_core'])}"),
    tile(pc(R["p_all5_run"]), "chance all 5 retreats reach 10 guests", f"3 or more run: {pc(R['p_at_least3'])}"),
    tile(usd(N["net_p50"]), "New Year's Eve, median result", f"{N['guests_p50']:.0f} guests; only {pc(N['p_profit'])} chance of a profit at these prices"),
])


# Chart: monthly revenue, app alone (p50) against with events (p10 to p90 band, p50 line).
W, H, L, B, T, Rm = 760, 300, 58, 30, 12, 10
core, tot = P["core_monthly"]["p50"], P["total_monthly"]
ymax = max(max(tot["p90"]), 1000) * 1.08
ymin = min(0, min(tot["p10"]) * 1.1)
x = lambda i: L + (W - L - Rm) * i / 11
y = lambda v: T + (H - T - B) * (1 - (v - ymin) / (ymax - ymin))
band = "M" + " L".join(f"{x(i):.1f},{y(v):.1f}" for i, v in enumerate(tot["p90"])) + " L" + " L".join(f"{x(i):.1f},{y(v):.1f}" for i, v in reversed(list(enumerate(tot["p10"])))) + " Z"
line = lambda arr: "M" + " L".join(f"{x(i):.1f},{y(v):.1f}" for i, v in enumerate(arr))
ticks = [v for v in (-5000, 0, 5000, 10000, 15000, 20000, 25000, 30000) if ymin <= v <= ymax]
grid = "".join(f'<line x1="{L}" x2="{W-Rm}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="var(--grid)"/><text class="ax" x="{L-8}" y="{y(v)+4:.1f}" text-anchor="end">{usd(v)}</text>' for v in ticks)
xl = "".join(f'<text class="ax" x="{x(i):.1f}" y="{H-8}" text-anchor="{"end" if i == 11 else "middle"}">{m}</text>' for i, m in enumerate(MONTHS))
goal = f'<line x1="{L}" x2="{W-Rm}" y1="{y(1000):.1f}" y2="{y(1000):.1f}" stroke="var(--s4)" stroke-dasharray="5 4"/><text class="ax" x="{W-Rm}" y="{y(1000)-5:.1f}" text-anchor="end" fill="var(--s4)">$1,000 goal</text>'
dots = "".join(f'<circle cx="{x(i):.1f}" cy="{y(tot["p50"][i]):.1f}" r="5" fill="var(--s2)"><title>{MONTHS[i]}: with events {usd(tot["p50"][i])} (range {usd(tot["p10"][i])} to {usd(tot["p90"][i])}); app alone {usd(core[i])}</title></circle>' for i in range(12))
chart = f'''<svg viewBox="0 0 {W} {H}" role="img" aria-label="Monthly revenue, app alone against with events">{grid}{goal}
<path d="{band}" fill="var(--s2)" opacity=".16"/><path d="{line(core)}" fill="none" stroke="var(--s1)" stroke-width="2.5"/>
<path d="{line(tot['p50'])}" fill="none" stroke="var(--s2)" stroke-width="2.5"/>{dots}{xl}</svg>'''

ret_rows = "".join(
    f"<tr><th>{b['place']} <span class='rng'>{MONTHS[b['month']]}</span></th><td>{b['p10']:.0f} to {b['p90']:.0f}<br><span class='rng'>median {b['p50']:.0f}</span></td><td>{pc(b['p_run'])}</td>"
    f"<td>{usd(b['net_p50'])}<br><span class='rng'>{usd(b['net_p10'])} to {usd(b['net_p90'])}</span></td></tr>" for b in R["guests_by_retreat"])
sens = sorted(R["sensitivity"].items(), key=lambda kv: -abs(kv[1]))
sens_rows = "".join(f"<tr><th>{k}</th><td>{v:+.2f}</td></tr>" for k, v in sens)
deposit = 0.3 * R["guests_by_retreat"][1]["p50"] * R["cost_pp_p50"]

html = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SHAKE forecast with events</title>
<style>
:root{{color-scheme:light;--surface:#fcfcfb;--card:#f4f3f0;--fg:#0b0b0b;--sec:#52514e;--mut:#6f6e69;--grid:#e6e5e1;--s1:#2a73cf;--s2:#c8501c;--s3:#14805a;--s4:#a86f00;--s5:#c0366a}}
@media (prefers-color-scheme:dark){{:root:where(:not([data-theme="light"])){{color-scheme:dark;--surface:#1a1a19;--card:#242422;--fg:#f0efec;--sec:#c3c2b7;--mut:#9c9b93;--grid:#33332f;--s1:#3987e5;--s2:#d95926;--s3:#199e70;--s4:#c98500;--s5:#d55181}}}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--surface);color:var(--fg);font:16px/1.5 -apple-system,system-ui,"Segoe UI",sans-serif}}
main{{max-width:820px;margin:0 auto;padding:24px 16px 60px}} h1{{font-size:26px;margin:0 0 4px}} h2{{font-size:19px;margin:30px 0 6px}} .sub{{color:var(--sec);margin:0 0 18px}}
.box{{background:var(--card);border-radius:14px;padding:14px 16px;margin:16px 0}} .tiles{{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:10px}}
.tile{{background:var(--card);border-radius:14px;padding:14px}} .big{{font-size:28px;font-weight:700;line-height:1.1}} .small{{font-size:13px;color:var(--sec);margin-top:2px}} .note{{font-size:12px;color:var(--mut);margin-top:6px}}
.legend{{display:flex;flex-wrap:wrap;gap:6px 16px;margin:10px 0 4px;font-size:13px;color:var(--sec)}} .legend i{{display:inline-block;width:18px;border-top:3px solid;vertical-align:middle;margin-right:6px;border-radius:2px}}
svg{{width:100%;height:auto;display:block}} .ax{{fill:var(--mut);font-size:11px}} .scroll{{overflow-x:auto}} table{{border-collapse:collapse;width:100%;min-width:560px;font-size:13px}}
th,td{{padding:8px;border-bottom:1px solid var(--grid);text-align:right;vertical-align:top}} th{{text-align:left;font-weight:600}} thead th{{text-align:right;font-size:12px;color:var(--sec)}} .rng{{color:var(--mut);font-size:11px;font-weight:400}}
ul{{padding-left:20px}} li{{margin:5px 0}} .tag{{display:inline-block;font-size:11px;border-radius:6px;padding:1px 7px;margin-right:6px;font-weight:600;color:#fff}} .g{{background:var(--s4)}} .m{{background:var(--s3)}}
</style></head><body><main>
<h1>SHAKE forecast: the app plus paid events</h1>
<p class="sub">Updated plan: the app as before ($10k marketing, Lisbon first then Medellín, $7 dinner and $4 brunch seats from month 3, Alerts at $2.99, no ads) plus a New Year's Eve party this December (ticket about $40) and 5 conscious retreats in 2027 ($1,400 for 5 nights, 10 to 20 guests each). 20,000 simulated years. Month 1 is December 2026.</p>
<div class="tiles">{tiles}</div>

<h2>Revenue by month, with and without the events</h2>
<div class="legend"><span><i style="border-color:var(--s1)"></i>App alone (median)</span><span><i style="border-color:var(--s2)"></i>With events (median)</span><span><i style="border-color:var(--s2);opacity:.3"></i>With events, 80% of outcomes</span><span><i style="border-color:var(--s4);border-top-style:dashed"></i>$1,000 goal</span></div>
{chart}
<p class="note" style="font-size:12px;color:var(--mut)">Revenue here is profit to SHAKE after the event's own costs, in the month the event happens. Hover a dot for the numbers.</p>

<h2>The retreats</h2>
<p class="sub">Median price {usd(R["price_p50"])} per guest, retreat-centre and facilitator cost {usd(R["cost_pp_p50"])} per guest, so about {usd(R["margin_pp_p50"])} left per guest before the {usd(R["fixed_p50"])} fixed cost of a retreat. That is why a retreat breaks even at about {R["breakeven_guests_p50"]:.0f} guests: the 10-guest minimum protects you; the risk is a retreat that does not reach 10 and is cancelled, and at $1,400 that is the exception ({pc(1 - R["p_all5_run"])} of years have at least one).</p>
<div class="scroll"><table><thead><tr><th></th><th>Guests (80%)</th><th>Chance it runs</th><th>Net to SHAKE</th></tr></thead><tbody>{ret_rows}</tbody></table></div>
<div class="box"><b>Year total from retreats:</b> {usd(P["retreat_year"]["p50"])} median ({usd(P["retreat_year"]["p10"])} to {usd(P["retreat_year"]["p90"])}). All 5 run in {pc(R["p_all5_run"])} of years; 3 or more in {pc(R["p_at_least3"])}; none in {pc(R["p_none"])}. The first retreat is the weakest ({pc(R["guests_by_retreat"][0]["p_run"])} chance it runs) because it has no photos or reviews yet.
Cash: retreat centres usually want about 30% up front, roughly {usd(deposit)} per retreat at {ret_guests:.0f} guests, before guests have paid in full.</div>

<h2>New Year's Eve</h2>
<div class="box">At a ticket of about {usd(N["price_p50"])}, with {usd(N["cost_pp_p50"])} a person for food, a drink and DJ and {usd(N["fixed_p50"])} fixed (venue, DJ, decor, promotion), each guest leaves about {usd(nye_margin)}. {"The party <b>loses money</b>" if N["net_p50"] < 0 else "The party makes money"}: {usd(N["net_p50"])} in the median year, and even a full 40 guests gives about {usd(N["net_at_40_median_prices"])}.
It would take about {N["breakeven_guests_p50"]:.0f} guests to break even at that price, more than the room holds.
<br><br><b>What would make it work, with 40 guests:</b> a ticket of about <b>{usd(nye_be40)}</b> breaks even, and about <b>{usd(nye_2k40)}</b> clears $2,000; or keep the $40 ticket and hold the fixed cost to about <b>{usd(nye_fixed_be40)}</b> (a free or sponsored venue and a friend on the decks); or earn on the bar and sponsors, which this model does not count.
Five weeks is short to sell 40 tickets: the model expects {N["guests_p10"]:.0f} to {N["guests_p90"]:.0f} guests, {pc(N["p_full_40"])} chance of a full 40. As a community night it may still be worth running; as a money-maker it is not.</div>

<h2>What moves the retreat result most</h2>
<p class="sub">Rank correlation with the year's retreat profit (+1 moves with it, -1 against it).</p>
<div class="scroll"><table style="min-width:360px"><tbody>{sens_rows}</tbody></table></div>
<p class="sub" style="margin-top:8px">At $1,400 most retreats fill, so what decides the year is the margin on each guest: the price you can hold and what the centre charges per person. The fixed cost of a retreat barely moves it.</p>

<h2>Without the app's marketing</h2>
<div class="box">If the $10k of marketing is not spent, the year with events is {usd(O["all_year"]["p50"])} net (80% range {usd(O["all_year"]["p10"])} to {usd(O["all_year"]["p90"])}); the chance the year averages $1,000 a month is {pc(O["p_avg_1000_all"])}, against {pc(P["p_avg_1000_all"])} with the marketing. The retreats fill better with a bigger community, so the marketing and the retreats help each other.</div>

<h2>What is measured and what is guessed</h2>
<ul>
<li><span class="tag m">measured</span>The app side: 461 profiles, 84 ever active, about 40 organic signups a month (20 Nov 2026).</li>
<li><span class="tag g">guess</span>Every number about the retreats and New Year's Eve: price, venue cost, fixed cost, how many guests, ramp-up, the lost deposit if cancelled. Nothing here has been quoted or sold yet.</li>
<li><span class="tag g">guess</span>SHAKE runs the events itself (buys the retreat package, sells tickets, keeps the difference). If a host runs them and SHAKE takes a fee, the numbers shrink a lot.</li>
</ul>

<h2>What to confirm first</h2>
<ul>
<li>A real quote from one retreat centre (price per person per night, minimum group, deposit, cancellation terms). It replaces the biggest guess.</li>
<li>The ticket price you want for the retreats, and for New Year's Eve (the table above shows what 40 guests need).</li>
<li>Who leads each retreat and what they are paid. That sets the fixed cost.</li>
<li>When guests must pay in full, and what happens below 10 guests (refund date). That decides how much cash you carry.</li>
</ul>
</main></body></html>'''
open(OUT, "w").write(html)
print("wrote", OUT)
