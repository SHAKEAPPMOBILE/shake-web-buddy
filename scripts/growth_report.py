#!/usr/bin/env python3
"""Turns /tmp/shake_mc4.json (from growth_montecarlo.py) into one self-contained HTML page: stat tiles, two hover charts and the
tables behind them. Colors are the validated categorical slots 1-5 (light and dark both pass the validator).

Run:  python3 scripts/growth_report.py [out.html]
"""
import json, sys, os

d = json.load(open("/tmp/shake_mc4.json"))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/Desktop/shake-path-to-1000.html")
ORDER = ["organic", "lis6", "lisfirst6", "lm10", "med6"]
LABEL = {k: d[k]["label"] for k in ORDER}
n = lambda v: f"{v:,.0f}"
usd = lambda v: f"${v:,.0f}"
pc = lambda v: f"{v:.0%}"
cal, need, eco = d["calibration"], d["need"], d["economics"]
f6, f3, f10, s6, org = d["lisfirst6"], d["lis6"], d["lm10"], d["med6"], d["organic"]
lev = d["levers"]
lev_plan, lev_price, lev_att, lev_budget, lev_pa, lev_all = [l[1] for l in lev]
sens = sorted(d["sensitivity"].items(), key=lambda kv: -abs(kv[1]))
SENS_NAME = {"retention_after_fix": "How many active people stay active (after the fix)", "attendance_per_active": "Dinner and brunch attendances per active person",
             "paid_retention_vs_organic": "How well paid signups stay vs organic", "cost_per_signup_medellin": "Cost per signup in Medellín (lower is better)",
             "paid_activation_vs_organic": "How well paid signups activate vs organic", "drop_in_dinner_attendance": "Attendance lost when the $7 dinner fee starts",
             "cost_per_signup_lisbon": "Cost per signup in Lisbon (lower is better)", "organic_signups": "Organic signups a month",
             "activation_boost": "Activation boost from the fix", "drop_in_brunch_attendance": "Attendance lost when the $4 brunch fee starts"}

def tile(big, small, note):
    return f'<div class="tile"><div class="big">{big}</div><div class="small">{small}</div><div class="note">{note}</div></div>'
tiles = "".join([
    tile(pc(f6["p_goal_before12"]), "chance of touching $1,000 a month before month 12", "the plan as it is: Lisbon first, then Medellín, $10k over 6 months"),
    tile(pc(f6["p_goal_m12"]), "chance of still being there in month 12", f"typical month-12 revenue {usd(f6['total']['m12_p50'])}"),
    tile(pc(lev_all["p_goal_before12"]), "touching it, with all three levers", f"doubled seat prices, twice the attendance, $20k. Typical month 12: {usd(lev_all['m12_p50'])}"),
    tile(f"{n(need['eventful_needed_fix_rate'])}", "event-capable active people needed", f"for $1,000 a month from events. The plan reaches about {n(f6['eventful_m12_p50'])}"),
])

hdr = "<tr><th></th>" + "".join(f"<th>{LABEL[k]}</th>" for k in ORDER) + "</tr>"
def row(label, fn): return f"<tr><th>{label}</th>" + "".join(f"<td>{fn(k)}</td>" for k in ORDER) + "</tr>"
def rng(k, a, b, c, f=usd): return f'{f(d[k]["total"][a])}<br><span class="rng">{f(d[k]["total"][b])} to {f(d[k]["total"][c])}</span>'
t_scen = f"""<table><thead>{hdr}</thead><tbody>
{row("Paid signups from the $10k", lambda k: n(d[k]["paid_signups_p50"]) if d[k]["spend"] else "-")}
{row("Where they come from", lambda k: "<br>".join(f"{m} {n(v)}" for m, v in d[k]["paid_signups_by_market"].items() if v > 0) if d[k]["spend"] else "-")}
{row("Peak monthly active people", lambda k: n(d[k]["peak_active_p50"]))}
{row("Monthly active people, month 12", lambda k: n(d[k]["active_m12_p50"]))}
{row("Revenue in month 12, per month", lambda k: rng(k, "m12_p50", "m12_p10", "m12_p90"))}
{row("Revenue over the 12 months", lambda k: rng(k, "cum_p50", "cum_p10", "cum_p90"))}
{row("<b>Chance of $1,000+ a month at any point before month 12</b>", lambda k: pc(d[k]["p_goal_before12"]))}
{row("<b>Chance of $1,000+ in month 12</b>", lambda k: pc(d[k]["p_goal_m12"]))}
{row("Chance of $1,000+ in at least 3 months", lambda k: pc(d[k]["p_hold3"]))}
{row("Chance revenue covers the $10k in 12 months", lambda k: pc(d[k]["p_recoup_12m"]) if d[k]["spend"] else "-")}
</tbody></table>"""
t_lines = f"""<table><thead>{hdr}</thead><tbody>
{row("$7 dinner seats, per month 12", lambda k: usd(d[k]["lines"]["dinners"]["m12_p50"]))}
{row("$4 brunch seats, per month 12", lambda k: usd(d[k]["lines"]["brunches"]["m12_p50"]))}
{row("SHAKE Alerts at $2.99", lambda k: usd(d[k]["lines"]["alerts"]["m12_p50"]))}
{row("(for comparison: Alerts at $1.99)", lambda k: usd(d[k]["alerts_at_old_price"]["m12_p50"]))}
{row("15% fee on paid plans", lambda k: usd(d[k]["lines"]["marketplace"]["m12_p50"]))}
</tbody></table>"""
t_lev = "<table><thead><tr><th>Lisbon first, then Medellín, $10k over 6 months</th><th>Typical month 12</th><th>$1,000+ before month 12</th><th>$1,000+ in month 12</th><th>$1,000+ in 3+ months</th></tr></thead><tbody>" + "".join(
    f'<tr><th>{name}</th><td>{usd(L["m12_p50"])}<br><span class="rng">{usd(L["m12_p10"])} to {usd(L["m12_p90"])}</span></td><td>{pc(L["p_goal_before12"])}</td><td>{pc(L["p_goal_m12"])}</td><td>{pc(L["p_hold3"])}</td></tr>' for name, L in lev) + "</tbody></table>"
t_need = f"""<table style="min-width:0"><tbody>
<tr><th>Net per dinner seat after Stripe</th><td>${need['dinner_net']:.2f}</td></tr>
<tr><th>Net per brunch seat after Stripe</th><td>${need['brunch_net']:.2f}</td></tr>
<tr><th>Paid seats a month for $1,000 (64% dinners, 36% brunches)</th><td>{n(need['paid_attendances'])}</td></tr>
<tr><th>That is full events of 12 people</th><td>{need['events_of_12']:.0f} a month, about {need['events_per_week']:.1f} a week</td></tr>
<tr><th>If it were dinners only / brunches only</th><td>{n(need['dinners_only_seats'])} / {n(need['brunches_only_seats'])} seats</td></tr>
<tr><th>Event-capable active people needed at today's attendance ({need['attend_rate_p50']:.2f} a month each)</th><td>{n(need['eventful_needed_today_rate'])}</td></tr>
<tr><th>... after the fix (attendance x2 to 5)</th><td>{n(need['eventful_needed_fix_rate'])}</td></tr>
</tbody></table>"""
t_cps = "<table style='min-width:0'><thead><tr><th>Market</th><th>Cost per signup (likely range)</th><th>Share of the $10k: Lisbon first, then Medellín</th><th>Events there</th></tr></thead><tbody>" + "".join(
    f"<tr><th>{m}</th><td>${v[1]:.1f} (${v[0]:.1f} to ${v[2]:.1f})</td><td>Lisbon {a}; Medellín {b}</td><td>{e}</td></tr>" for m, v, a, b, e in zip(
        eco["cps_by_market"].keys(), eco["cps_by_market"].values(), ["0%", "100% (first 3 months)", "0%", "0%"], ["100% (last 3 months)", "0%", "0%", "0%"],
        ["dinners and brunches run here", "dinners and brunches run here", "few (counts 30%)", "few (counts 40%)"])) + "</tbody></table>"
t_ads = "<table><thead><tr><th>Monthly active people</th>" + "".join(f"<th>{LABEL[k]}</th>" for k in ORDER[1:]) + "</tr></thead><tbody>" + "".join(
    f"<tr><th>{lab} or more at month 12</th>" + "".join(f'<td>{pc(d[k][key])}</td>' for k in ORDER[1:]) + "</tr>" for lab, key in (("250", "active_ge_250"), ("500", "active_ge_500"), ("1,000", "active_ge_1000"))) + "</tbody></table>"
sens_rows = "".join(f"<tr><th>{SENS_NAME.get(k, k)}</th><td>{v:+.2f}</td></tr>" for k, v in sens)

html = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SHAKE path to $1,000 a month</title>
<style>
:root{color-scheme:light;--surface:#fcfcfb;--card:#f4f3f0;--fg:#0b0b0b;--sec:#52514e;--mut:#6f6e69;--grid:#e6e5e1;
--s1:#2a78d6;--s2:#eb6834;--s3:#1baf7a;--s4:#eda100;--s5:#e87ba4}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])){color-scheme:dark;--surface:#1a1a19;--card:#242422;--fg:#f0efec;--sec:#c3c2b7;--mut:#9c9b93;--grid:#33332f;
--s1:#3987e5;--s2:#d95926;--s3:#199e70;--s4:#c98500;--s5:#d55181}}
:root[data-theme="dark"]{color-scheme:dark;--surface:#1a1a19;--card:#242422;--fg:#f0efec;--sec:#c3c2b7;--mut:#9c9b93;--grid:#33332f;--s1:#3987e5;--s2:#d95926;--s3:#199e70;--s4:#c98500;--s5:#d55181}
*{box-sizing:border-box} body{margin:0;background:var(--surface);color:var(--fg);font:16px/1.5 -apple-system,system-ui,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 72px} h1{font-size:26px;line-height:1.2;margin:0 0 6px} h2{font-size:18px;margin:36px 0 6px} p{margin:8px 0}
.sub{color:var(--sec);margin:0 0 18px} .box{background:var(--card);border-radius:14px;padding:14px 16px;margin:16px 0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:18px 0}
.tile{background:var(--card);border-radius:14px;padding:14px} .big{font-size:28px;font-weight:700;line-height:1.1} .small{font-size:13px;color:var(--sec);margin-top:2px} .note{font-size:12px;color:var(--mut);margin-top:6px}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin:10px 0 4px;font-size:13px;color:var(--sec)} .legend i{display:inline-block;width:18px;height:0;border-top:3px solid;vertical-align:middle;margin-right:6px;border-radius:2px}
.chart{position:relative} svg{width:100%;height:auto;display:block;touch-action:pan-y} .ax{fill:var(--mut);font-size:11px}
.tip{position:absolute;pointer-events:none;background:var(--card);border:1px solid var(--grid);border-radius:10px;padding:8px 10px;font-size:12px;box-shadow:0 4px 18px rgba(0,0,0,.18);min-width:210px;display:none;z-index:2}
.tip b{font-size:13px} .tip .r{display:flex;align-items:center;gap:6px;margin-top:3px} .tip .r i{display:inline-block;width:12px;border-top:3px solid;border-radius:2px}
.tip .r span.v{font-weight:700;margin-left:auto} .tip .r span.n{color:var(--sec)} .tip .m{color:var(--mut);margin-bottom:2px}
.scroll{overflow-x:auto} table{border-collapse:collapse;width:100%;min-width:700px;font-size:13px} th,td{padding:8px 8px;border-bottom:1px solid var(--grid);text-align:right;vertical-align:top} th{text-align:left;font-weight:600} thead th{text-align:right;font-size:12px;color:var(--sec)}
.rng{color:var(--mut);font-size:11px} ul{padding-left:20px} li{margin:5px 0} .tag{display:inline-block;font-size:11px;border-radius:6px;padding:1px 7px;margin-right:6px;font-weight:600}
.meas{background:color-mix(in srgb,var(--s3) 22%,transparent)} .assum{background:color-mix(in srgb,var(--s4) 26%,transparent)}
</style></head><body><main>
<h1>SHAKE: the path to $1,000 a month</h1>
<p class="sub">20,000 simulated years, the same random draws for every scenario. Real numbers from 20 Nov 2026: __PROFILES__ registered, __ACTIVE__ active in the last 30 days, ~__SIGNUPS__ signups a month, all organic because marketing has been off. The plan modeled here: $10k of marketing, free for the first 2 months, then a $7 dinner seat and $4 brunch seat from month 3, SHAKE Alerts at $2.99, no ads in the first year.</p>

<div class="box"><b>Bottom line.</b>
<p><b>Lisbon first, then Medellín, touches $1,000 a month at some point before month 12 in about __PGOAL__ of futures, and is still there in month 12 in __PM12__.</b> The typical month-12 revenue is __M12__. Marketing fills the app for a while, and then people drift away unless there is a reason to come back.</p>
<p><b>Lisbon costs more per signup than Medellín</b> (my guess: $3 against $1.50, which you can check with your first $500). The same $10k brings about __SIGLIS__ signups in Lisbon alone against about __SIGMED__ in Medellín alone. Lisbon-only gives a __PLIS_B12__ chance of touching $1,000 before month 12, against __PMED_B12__ for Medellín-only. So Lisbon-first only wins if Lisbon people attend more, stay longer or pay more per seat. That is exactly what the first weeks should measure.</p>
<p><b>Spread the spend if you want it to last.</b> Lisbon + Medellín together over 10 months leaves __M12_10__ a month in month 12 and __PM12_10__ of futures at $1,000 or more, against __PM12_LIS__ for Lisbon only over 6 months. A short burst peaks sooner but fades.</p>
<p><b>Lisbon has a head start in what SHAKE shows:</b> about 335 cultural venues and the city's own agenda (about 150 events a week), so there is always something to join even when dinners are empty. That helps people stay, but it is not in the numbers.</p>
<p><b>Dead marketing is a plausible reason the events are empty:</b> with 17 active people spread over many cities, there are too few people near any one dinner. Marketing alone is not enough, though. Without the fixes to retention and event attendance, earlier runs left only a few dozen dollars a month by month 12.</p>
<p><b>What could make $1,000 close to certain:</b> doubling attendance per active person lifts the chance of touching $1,000 to __PATT__; adding doubled seat prices and a $20k budget lifts it to __PALL__, and __PALL3__ for at least 3 months. Doubling seat prices alone adds little, because attendance falls when the price rises. Nothing in the model makes it certain.</p>
<p><b>Alerts at $2.99 earns about the same as $1.99 in this model</b> (__ALT299__ against __ALT199__ a month in month 12 for the plan), because fewer people subscribe at the higher price. My guess is that a price 50% higher costs about 35% of subscribers. It is a coin flip until you have enough free-trial starts to test it, and either way Alerts is a small line next to events.</p>
<p><b>The app is free for the first 2 months</b>, so months 1 and 2 earn nothing from events by design. That is when the marketing builds the base.</p>
<p><b>Ads</b> are not in the first year, as you said. They are a threshold: roughly 1,000 monthly active people. Only a small share of the simulated futures get there in 12 months (table below).</p></div>

<div class="tiles">__TILES__</div>

<h2>Chance that revenue is $1,000 a month or more, by month</h2>
<p class="sub">Out of 20,000 simulated futures. Hover or tap a month.</p>
<div id="leg1" class="legend"></div><div class="chart" id="c1"></div>
<h2>Typical monthly revenue against the $1,000 goal</h2>
<p class="sub">The middle outcome, not the best case. The dashed line is $1,000.</p>
<div id="leg2" class="legend"></div><div class="chart" id="c2"></div>

<h2>The scenarios side by side</h2>
<div class="scroll">__TSCEN__</div>
<h2>Where month-12 revenue comes from</h2>
<div class="scroll">__TLINES__</div>

<h2>What could close the gap</h2>
<p class="sub">Each row changes the plan "Lisbon first, then Medellín, $10k over 6 months" (with the fix). Doubled prices cost extra attendance (a price 2x higher keeps about 57% of the attendance).</p>
<div class="scroll">__TLEV__</div>

<h2>What $1,000 a month takes in events</h2>
<div class="scroll">__TNEED__</div>
<p class="sub">So the gap is about __GAPX__ times between the event-capable people the plan reaches and the people needed. Closing it is a question of how many people attend a dinner each month, how many dinners you run, and how long marketing keeps going.</p>

<h2>Where the $10k goes</h2>
<div class="scroll">__TCPS__</div>

<h2>What to measure from the first week of marketing</h2>
<ul>
<li><b>Cost per signup in each city</b>, from the first $500 spent there. It decides how the rest is split.</li>
<li><b>Activation at 30 days:</b> the share of those signups still active a month later. If it is under about 10%, stop and fix before spending more.</li>
<li><b>Attendances per active person per month</b>, split by dinners and brunches. Today 0.15. Target: 0.5 or more.</li>
<li><b>Dinners and brunches:</b> fill rate (events with 6 or more people), show-up rate at check-in, repeat attendance within 30 days, how fast events fill and a post-event rating. Run the price as a test at first: $0, then $7 and $4, for 3 weeks, and keep it if joins drop by less than about 25%.</li>
<li><b>Retention curve:</b> the share of each week's new active people who are still active 30 days later. It is the number that moves the result most.</li>
<li><b>SHAKE Alerts:</b> free-trial starts, trial to paid conversion, monthly cancellations.</li>
<li><b>Paid plans:</b> how many hosts set a price and how many joins pay. Today the answer is zero, so first find out why.</li>
</ul>

<h2>What moves the result most</h2>
<p class="sub">Rank correlation with month-12 revenue (Lisbon first, then Medellín, over 6 months, with the fix). Closer to +1 or -1 means more influence.</p>
<div class="scroll"><table style="min-width:0"><tbody>__SENS__</tbody></table></div>

<h2>Ads, after year one: how much traction they would need</h2>
<p class="sub">Not a forecast. Chance of reaching this many monthly active people by month 12:</p>
<div class="scroll">__TADS__</div>
<ul><li>Value per active person a month: ad network about $0.60 (guess $0.30 to $1.50); venue sponsorships about $0.75 (one paying venue per ~80 active people, $60 a month). That means roughly 1,300 to 1,700 active people for $1,000 a month from ads alone.</li>
<li>Gate for turning ads on: at least 1,000 monthly active people overall, and at least 150 in a city before selling that city's venues. Below that, ads cost product feel for a few dollars.</li></ul>

<h2>What is measured and what is guessed</h2>
<ul>
<li><span class="tag meas">Measured</span>Registered __PROFILES__; ever active __EVER__; active in the last 30 days __ACTIVE__; signups ~__SIGNUPS__ a month; Alerts subscribers __SUBS__; dinners and brunches: 88 events (56 dinners, 32 brunches), 10 attendances in total.</li>
<li><span class="tag meas">Derived</span>About 55% of active people stay active a month later: with ~7 new active people a month and __ACTIVE__ active, that is what adds up.</li>
<li><span class="tag assum">Guess</span>Cost per signup: Medellín $1.5, Lisbon $3, US $5, other Europe $3.5 (each could be 2x higher or lower). More spend in one place makes each signup dearer. Paid signups activate at 35 to 80% of the organic rate and stay 80 to 100% as long.</li>
<li><span class="tag assum">Guess</span>"The fix": 75% stay active a month (from 55%), activation x1.6 to 2.0, and attendance per active person x2 to 5. A hypothesis for what Join, chats, check-ins and fuller events could do; not a measurement.</li>
<li><span class="tag assum">Guess</span>Free for the first 2 months, then fees from month 3; the $7 dinner seat costs 15 to 55% of attendance, the $4 brunch seat 10 to 50%; Stripe takes 2.9% plus $0.30. Dinners are 64% of events.</li>
<li><span class="tag assum">Guess</span>Paid plans: 0.02 paying joins per active person a month at a $12 ticket, 15% minus Stripe (measured today: none). Alerts at $2.99: 70% on iPhone, ~5% start the free month each month, half become paying at $1.99 and fewer at $2.99 (price sensitivity __EL50__, likely __EL10__ to __EL90__; 1.0 means a doubled price halves the people who pay), 12% cancel monthly.</li>
<li>Not modeled: people inviting friends, any other revenue, seasonality, a viral moment, fixed costs, ads, marketing beyond $10k, anything after month 12.</li>
</ul>
</main>
<script>
const D=__DATA__;
const ORDER=__ORDER__, LAB=__LABELS__, COL={organic:"var(--s1)",lis6:"var(--s2)",lisfirst6:"var(--s3)",lm10:"var(--s4)",med6:"var(--s5)"};
const W=700,H=300,PL=56,PR=14,PT=14,PB=30;
const fmtU=v=>"$"+Math.round(v).toLocaleString("en-US"), fmtP=v=>Math.round(v*100)+"%";
function legend(el){const box=document.getElementById(el);ORDER.forEach(k=>{const s=document.createElement("span");const m=document.createElement("i");m.style.borderColor=COL[k];s.appendChild(m);s.appendChild(document.createTextNode(LAB[k]));box.appendChild(s);});}
function chart(id,get,fmt,opts){
  const host=document.getElementById(id);const NS="http://www.w3.org/2000/svg";
  let hi=Math.max(...ORDER.map(k=>Math.max(...get(k).p50,...(opts.band?get(k).p90:[0]))));if(opts.goal)hi=Math.max(hi,opts.goal*1.05);if(opts.max){hi=opts.max;}else{hi*=1.06;}const lo=0;
  const x=m=>PL+(W-PL-PR)*m/11, y=v=>PT+(H-PT-PB)*(1-(v-lo)/(hi-lo));
  const svg=document.createElementNS(NS,"svg");svg.setAttribute("viewBox",`0 0 ${W} ${H}`);svg.setAttribute("role","img");svg.setAttribute("aria-label",opts.aria);
  const add=(tag,attrs,txt)=>{const el=document.createElementNS(NS,tag);for(const a in attrs)el.setAttribute(a,attrs[a]);if(txt!=null)el.textContent=txt;svg.appendChild(el);return el;};
  for(let i=0;i<=4;i++){const v=lo+(hi-lo)*i/4;add("line",{x1:PL,x2:W-PR,y1:y(v),y2:y(v),stroke:"var(--grid)","stroke-width":1});add("text",{x:PL-8,y:y(v)+4,"text-anchor":"end",class:"ax"},fmt(v));}
  if(opts.goal){add("line",{x1:PL,x2:W-PR,y1:y(opts.goal),y2:y(opts.goal),stroke:"var(--fg)","stroke-width":1.5,"stroke-dasharray":"5 4"});add("text",{x:W-PR,y:y(opts.goal)-6,"text-anchor":"end",class:"ax"},"$1,000 goal");}
  for(let m=0;m<12;m++){if(m%2===0||m===11)add("text",{x:x(m),y:H-8,"text-anchor":"middle",class:"ax"},"M"+(m+1));}
  ORDER.forEach(k=>{add("polyline",{points:get(k).p50.map((v,m)=>`${x(m).toFixed(1)},${y(v).toFixed(1)}`).join(" "),fill:"none",stroke:COL[k],"stroke-width":2.5,"stroke-linejoin":"round","stroke-linecap":"round"});});
  const cross=add("line",{y1:PT,y2:H-PB,stroke:"var(--mut)","stroke-width":1,visibility:"hidden"});
  const dots=ORDER.map(k=>add("circle",{r:4.5,fill:COL[k],stroke:"var(--surface)","stroke-width":2,visibility:"hidden"}));
  host.appendChild(svg);const tip=document.createElement("div");tip.className="tip";host.appendChild(tip);
  function show(cx){
    const r=svg.getBoundingClientRect();const px=(cx-r.left)/r.width*W;const m=Math.max(0,Math.min(11,Math.round((px-PL)/(W-PL-PR)*11)));
    cross.setAttribute("x1",x(m));cross.setAttribute("x2",x(m));cross.setAttribute("visibility","visible");tip.replaceChildren();
    const h=document.createElement("b");h.textContent="Month "+(m+1);tip.appendChild(h);const sub=document.createElement("div");sub.className="m";sub.textContent=opts.sub;tip.appendChild(sub);
    ORDER.map((k,i)=>({k,i,v:get(k).p50[m]})).sort((a,b)=>b.v-a.v).forEach(({k,i,v})=>{
      dots[i].setAttribute("cx",x(m));dots[i].setAttribute("cy",y(v));dots[i].setAttribute("visibility","visible");
      const row=document.createElement("div");row.className="r";const key_=document.createElement("i");key_.style.borderColor=COL[k];
      const nm=document.createElement("span");nm.className="n";nm.textContent=LAB[k];const val=document.createElement("span");val.className="v";val.textContent=fmt(v)+(opts.band?" ("+fmt(get(k).p10[m])+" to "+fmt(get(k).p90[m])+")":"");
      row.append(key_,nm,val);tip.appendChild(row);});
    tip.style.display="block";const hr=host.getBoundingClientRect();let left=(x(m)/W)*r.width+12;if(left+tip.offsetWidth>hr.width)left=(x(m)/W)*r.width-tip.offsetWidth-12;tip.style.left=Math.max(0,left)+"px";tip.style.top="8px";
  }
  function hide(){cross.setAttribute("visibility","hidden");dots.forEach(d=>d.setAttribute("visibility","hidden"));tip.style.display="none";}
  svg.addEventListener("pointermove",e=>show(e.clientX));svg.addEventListener("pointerdown",e=>show(e.clientX));svg.addEventListener("pointerleave",hide);
}
legend("leg1");legend("leg2");
chart("c1",k=>({p50:D[k].pgoal,p10:D[k].pgoal,p90:D[k].pgoal}),fmtP,{max:1,aria:"Chance that monthly revenue is $1,000 or more, by month, for five scenarios",sub:"chance of $1,000+ that month"});
chart("c2",k=>D[k].monthly,fmtU,{goal:1000,band:true,aria:"Typical monthly revenue by month for five scenarios against the $1,000 goal",sub:"typical, with likely range"});
</script></body></html>"""

rep = {
    "__PROFILES__": n(cal["profiles"]), "__ACTIVE__": n(cal["active_30d"]), "__SIGNUPS__": n(cal["organic_signups"]), "__EVER__": n(cal["ever_active"]), "__SUBS__": n(cal["alert_subs"]),
    "__PLIS_B12__": pc(f3["p_goal_before12"]), "__PMED_B12__": pc(s6["p_goal_before12"]), "__PM12_LIS__": pc(f3["p_goal_m12"]), "__SIGLIS__": n(f3["paid_signups_p50"]), "__SIGMED__": n(s6["paid_signups_p50"]),
    "__ALT299__": usd(f6["lines"]["alerts"]["m12_p50"]), "__ALT199__": usd(f6["alerts_at_old_price"]["m12_p50"]), "__EL50__": f"{cal['elasticity_p50']:.1f}", "__EL10__": f"{cal['elasticity_p10']:.1f}", "__EL90__": f"{cal['elasticity_p90']:.1f}",
    "__PGOAL__": pc(f6["p_goal_before12"]), "__PM12__": pc(f6["p_goal_m12"]), "__M12__": usd(f6["total"]["m12_p50"]),
    "__M12_10__": usd(f10["total"]["m12_p50"]), "__PM12_10__": pc(f10["p_goal_m12"]), "__PM12_3__": pc(f3["p_goal_m12"]),
    "__PATT__": pc(lev_att["p_goal_before12"]), "__PALL__": pc(lev_all["p_goal_before12"]), "__PALL3__": pc(lev_all["p_hold3"]),
    "__GAPX__": f"{need['eventful_needed_fix_rate'] / max(f6['eventful_m12_p50'], 1):.0f}",
    "__TILES__": tiles, "__TSCEN__": t_scen, "__TLINES__": t_lines, "__TLEV__": t_lev, "__TNEED__": t_need, "__TCPS__": t_cps, "__TADS__": t_ads, "__SENS__": sens_rows,
    "__ORDER__": json.dumps(ORDER), "__LABELS__": json.dumps(LABEL),
    "__DATA__": json.dumps({k: {"monthly": d[k]["monthly"], "pgoal": d[k]["p_goal_by_month"]} for k in ORDER}),
}
for k, v in rep.items():
    html = html.replace(k, v)
open(OUT, "w").write(html)
print("wrote", OUT, f"({len(html) // 1024} KB)")
