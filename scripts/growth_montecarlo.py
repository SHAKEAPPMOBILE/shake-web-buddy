#!/usr/bin/env python3
"""SHAKE: 12-month growth and revenue Monte Carlo, v4.

Question it answers: with $10k of marketing in Lisbon, Medellín, the US and other European cities, and fees of $7 per dinner
seat and $4 per brunch seat, how likely is SHAKE to reach $1,000 a month of revenue before month 12?

What is in it
  * Marketing money by market: signups = spend / cost per signup, each market with its own cost, diminishing returns as spend rises.
  * Paid signups activate and stay less than organic ones.
  * Events: dinner and brunch fees (from month 4) depend on how many active people live where events happen (Lisbon, Medellín,
    organic users) versus places with no events yet (US, other Europe).
  * SHAKE Alerts at $2.99 (Apple takes 15%; fewer people subscribe at the higher price) and the existing 15% fee on paid plans (nobody has paid yet).
  * No ads: SHAKE shows none; ads are only a traction threshold in the report.

Two kinds of numbers, kept apart on purpose:
  MEASURED    from Supabase on 2026-11-20 (profiles, activity, signups, events, attendance)
  ASSUMPTION  a guess with a range; tighten these first as real data arrives

Every scenario runs on the SAME random draws, so the difference between scenarios is the effect of the choice, not noise.

Run:  python3 scripts/growth_montecarlo.py   -> prints results, writes /tmp/shake_mc4.json
"""
import json
import numpy as np

RNG = np.random.default_rng(2026)
N = 20_000
MONTHS = 12

# ── MEASURED (Supabase, 2026-11-20) ─────────────────────────────────────────
PROFILES = 461
EVER_ACTIVE = 84                 # ever created a plan, joined one or sent a chat message
ACTIVE_30D = 17
ORGANIC_SIGNUPS_PER_MONTH = 40   # last 30 days: 40; Apr-Nov 2026 ranged 26-66, no trend; all organic, "marketing is dead" so far
ALERT_SUBS_NOW = 2               # includes at least one test account
ALERTS_PRICE = 2.99               # the new price (was $1.99); first month free
OLD_ALERTS_PRICE = 1.99
NET_ALERTS = ALERTS_PRICE * 0.85  # after Apple's 15%
BUDGET = 10_000
DINNER_FEE, BRUNCH_FEE = 7.00, 4.00
stripe = lambda fee: fee - (0.30 + 0.029 * fee)
DINNER_NET, BRUNCH_NET = stripe(DINNER_FEE), stripe(BRUNCH_FEE)
DINNER_SHARE = 0.64              # MEASURED: 56 of 88 events so far are dinners
EVENT_FEE_START = 3              # the app is free for the first 2 months; seat fees start in month 3

# ── Markets for the $10k ───────────────────────────────────────────────────
MARKETS = ["Medellín", "Lisbon", "US", "Other Europe"]
CPS_MEDIAN = [1.5, 3.0, 5.0, 3.5]      # ASSUMPTION: marketing cost per SIGNUP in each market, $ (lognormal, sigma 0.5)
EVENT_AVAIL = [1.0, 1.0, 0.3, 0.4]     # ASSUMPTION: how much an active person there can use events (dinners run in Medellín and Lisbon; few elsewhere)
SHARES = {"spread": [0.30, 0.30, 0.20, 0.20], "focus": [0.5, 0.5, 0.0, 0.0], "medellin": [1.0, 0.0, 0.0, 0.0], "lisbon": [0.0, 1.0, 0.0, 0.0],
          "staged": lambda t: [0.0, 1.0, 0.0, 0.0] if t < 3 else [1.0, 0.0, 0.0, 0.0]}   # Lisbon for the first 3 months, then Medellín

# ── Draws shared by every scenario (common random numbers) ─────────────────
base = RNG.lognormal(np.log(ORGANIC_SIGNUPS_PER_MONTH), 0.20, N)
drift = np.clip(RNG.normal(1.00, 0.04, N), 0.90, 1.15)
activation = RNG.beta(EVER_ACTIVE, PROFILES - EVER_ACTIVE, N)       # MEASURED: ~18% of signups ever become active
ret_now = RNG.beta(11, 9, N)                                        # ~55% of active people stay active a month (derived from 7 new active a month and 17 active)
ret_fix = RNG.beta(15, 5, N)                                        # ASSUMPTION: ~75% after the fix
act_fix = RNG.uniform(1.6, 2.0, N)                                  # ASSUMPTION: activation x1.6-2.0 after the fix
cps = np.stack([RNG.lognormal(np.log(m), 0.5, N) for m in CPS_MEDIAN])           # (4, N)
paid_act_mult = RNG.uniform(0.35, 0.80, N)                          # ASSUMPTION: paid signups activate at 35-80% of the organic rate
paid_ret_mult = RNG.uniform(0.80, 1.00, N)                          # ASSUMPTION: ... and stay 80-100% as long
ios_share = RNG.beta(7, 3, N)
trial_rate = RNG.beta(1.5, 30, N)
trial_to_paid = RNG.beta(5, 5, N)
sub_churn = RNG.beta(3, 22, N)
attend_rate = RNG.lognormal(np.log(0.15), 0.5, N)                   # MEASURED-ish: dinner/brunch attendances per active person per month (10 in ~4 months, 17 active)
attend_boost = RNG.uniform(2.0, 5.0, N)                             # ASSUMPTION: x2-5 once events are made to fill (part of "fix")
drop_dinner = RNG.uniform(0.15, 0.55, N)                            # ASSUMPTION: attendance lost when a $7 dinner fee starts
drop_brunch = RNG.uniform(0.10, 0.50, N)                            # ... and a $4 brunch fee
paid_plan_rate = RNG.lognormal(np.log(0.02), 0.7, N)                # ASSUMPTION: paying joins per active person per month on paid plans (measured: 0)
ticket = RNG.lognormal(np.log(12.0), 0.5, N)
noise_org = RNG.gamma(10, 0.1, (MONTHS, N))
noise_paid = RNG.gamma(10, 0.1, (MONTHS, 4, N))
u_org = RNG.random((MONTHS, N)); u_paid = RNG.random((MONTHS, 4, N))
elasticity = RNG.lognormal(np.log(1.1), 0.35, N)                    # ASSUMPTION: price sensitivity of Alerts conversion (1.0: a doubled price halves the people who pay)


def _erfinv(y):
    a = 0.147
    ln = np.log(1 - y * y)
    t = 2 / (np.pi * a) + ln / 2
    return np.sign(y) * np.sqrt(np.sqrt(t * t - ln / a) - t)


def poisson(lam, u):
    """Poisson from a shared uniform (normal approximation, fine at these sizes) so scenarios stay comparable."""
    z = np.sqrt(2) * _erfinv(2 * np.clip(u, 1e-9, 1 - 1e-9) - 1)
    return np.maximum(0, np.round(lam + np.sqrt(np.maximum(lam, 1e-9)) * z))


def simulate(spend_months, shares, fix, budget=BUDGET):
    """spend_months: spread BUDGET over the first N months (0 = none). shares: split of the budget over MARKETS. fix: retention, activation and attendance improvements."""
    retention = ret_fix if fix else ret_now
    act_org = np.clip(activation * (act_fix if fix else 1.0), 0, 0.6)
    act_paid = np.clip(act_org * paid_act_mult, 0, 0.6)
    ret_paid = retention * paid_ret_mult
    avail = np.array(EVENT_AVAIL)[:, None]

    registered = np.full(N, float(PROFILES))
    active_org = np.full(N, float(ACTIVE_30D))
    active_paid = np.zeros((4, N))
    paid_signups_by_market = np.zeros((4, N))
    out = {k: [] for k in ("registered", "active", "eventful")}

    for t in range(MONTHS):
        org_signups = poisson(base * drift ** (t + 1) * noise_org[t], u_org[t])
        new_org = np.round(org_signups * act_org)
        paid_new = np.zeros((4, N)); paid_signups = np.zeros((4, N))
        if spend_months and t < spend_months:
            for m in range(4):
                spend_m = budget / spend_months * (shares(t) if callable(shares) else shares)[m]
                if spend_m <= 0:
                    continue
                eff = cps[m] * (spend_m / 1000.0) ** 0.2          # diminishing returns: more spend in a market = dearer signups
                paid_signups[m] = poisson(spend_m / eff * noise_paid[t, m], u_paid[t, m])
                paid_new[m] = np.round(paid_signups[m] * act_paid)
        paid_signups_by_market += paid_signups
        registered = registered + org_signups + paid_signups.sum(axis=0)
        active_org = active_org * retention + new_org
        active_paid = active_paid * ret_paid + paid_new
        out["registered"].append(registered)
        out["active"].append(active_org + active_paid.sum(axis=0))
        out["eventful"].append(active_org + (active_paid * avail).sum(axis=0))   # active people who can actually use events
    res = {k: np.array(v) for k, v in out.items()}
    res["paid_signups_by_market"] = paid_signups_by_market
    res["fix"] = fix
    return res


def alerts_revenue(active, price=ALERTS_PRICE):
    """SHAKE Alerts net monthly revenue (after Apple's 15%) at a price; paying conversion falls as (price / 1.99) ** -elasticity."""
    conv = np.clip((price / OLD_ALERTS_PRICE) ** (-elasticity), 0, 1.2)
    paid = np.full(N, float(ALERT_SUBS_NOW)); trials_prev = np.zeros(N); out = []
    for t in range(MONTHS):
        converted = np.round(trials_prev * np.clip(trial_to_paid * conv, 0, 1))
        paid = paid * (1 - sub_churn) + converted
        trials_prev = np.round(active[t] * ios_share * trial_rate)
        out.append(paid * price * 0.85)
    return np.array(out)


def streams(res, dinner_fee=DINNER_FEE, brunch_fee=BRUNCH_FEE, att_mult=1.0):
    """Monthly net revenue per line, shape (MONTHS, N) each. dinner_fee / brunch_fee: seat prices; a higher price than the base
    costs extra attendance (elasticity 0.8). att_mult: attendance per active person multiplied (more and fuller events)."""
    months = np.arange(MONTHS)[:, None]
    rate = attend_rate * (attend_boost if res["fix"] else 1.0) * att_mult
    att = res["eventful"] * rate
    live = months >= EVENT_FEE_START - 1
    keep_d = (1 - drop_dinner) * (dinner_fee / DINNER_FEE) ** -0.8
    keep_b = (1 - drop_brunch) * (brunch_fee / BRUNCH_FEE) ** -0.8
    dinners = np.where(live, att * DINNER_SHARE * keep_d * stripe(dinner_fee), 0.0)
    brunches = np.where(live, att * (1 - DINNER_SHARE) * keep_b * stripe(brunch_fee), 0.0)
    take = 0.15 * ticket - (0.029 * ticket + 0.30)
    marketplace = res["active"] * paid_plan_rate * take
    return {"alerts": alerts_revenue(res["active"]), "dinners": dinners, "brunches": brunches, "marketplace": marketplace}


SCENARIOS = {
    "organic": dict(label="Marketing stays off (today)", spend_months=0, shares="spread", fix=False),
    "lis6": dict(label="Lisbon only, $10k over 6 months", spend_months=6, shares="lisbon", fix=True),
    "lisfirst6": dict(label="Lisbon first, then Medellín, $10k over 6 months", spend_months=6, shares="staged", fix=True),
    "lm10": dict(label="Lisbon + Medellín together, $10k over 10 months", spend_months=10, shares="focus", fix=True),
    "med6": dict(label="Reference: Medellín only, $10k over 6 months", spend_months=6, shares="medellin", fix=True),
}


def pct(a, p):
    return float(np.percentile(a, p))


def band(arr, qs=(10, 50, 90)):
    return {f"p{q}": [pct(arr[m], q) for m in range(MONTHS)] for q in qs}


if __name__ == "__main__":
    sims = {k: simulate(v["spend_months"], SHARES[v["shares"]], v["fix"]) for k, v in SCENARIOS.items()}
    report = {}
    for k, v in SCENARIOS.items():
        res, st = sims[k], streams(sims[k])
        spent = BUDGET if v["spend_months"] else 0
        total = sum(st.values())
        cum = total.cumsum(axis=0)
        peak = res["active"].max(axis=0)
        mk = {MARKETS[m]: pct(res["paid_signups_by_market"][m], 50) for m in range(4)}
        report[k] = {
            "label": v["label"], "spend": spent,
            "registered": band(res["registered"]), "active": band(res["active"]), "eventful": band(res["eventful"]),
            "monthly": band(total), "net": {f"p{q}": [pct(cum[m] - spent, q) for m in range(MONTHS)] for q in (10, 50, 90)},
            "alerts_at_old_price": {"cum_p50": pct(alerts_revenue(res["active"], OLD_ALERTS_PRICE).sum(axis=0), 50), "m12_p50": pct(alerts_revenue(res["active"], OLD_ALERTS_PRICE)[-1], 50)},
            "lines": {n_: {"cum_p50": pct(a.sum(axis=0), 50), "m12_p50": pct(a[-1], 50), "m12_p10": pct(a[-1], 10), "m12_p90": pct(a[-1], 90)} for n_, a in st.items()},
            "total": {"cum_p10": pct(cum[-1], 10), "cum_p50": pct(cum[-1], 50), "cum_p90": pct(cum[-1], 90),
                      "m12_p10": pct(total[-1], 10), "m12_p50": pct(total[-1], 50), "m12_p90": pct(total[-1], 90)},
            "paid_signups_p50": pct(res["paid_signups_by_market"].sum(axis=0), 50), "paid_signups_by_market": mk,
            "peak_active_p50": pct(peak, 50), "active_m12_p50": pct(res["active"][-1], 50), "eventful_m12_p50": pct(res["eventful"][-1], 50),
            "active_ge_250": float((res["active"][-1] >= 250).mean()), "active_ge_500": float((res["active"][-1] >= 500).mean()), "active_ge_1000": float((res["active"][-1] >= 1000).mean()),
            # the $1,000 a month goal
            "p_goal_m12": float((total[-1] >= 1000).mean()),
            "p_goal_before12": float((total[:11].max(axis=0) >= 1000).mean()),
            "p_500_m12": float((total[-1] >= 500).mean()), "p_hold3": float(((total >= 1000).sum(axis=0) >= 3).mean()),
            "p_goal_by_month": [float((total[m] >= 1000).mean()) for m in range(MONTHS)],
            "p_recoup_12m": float((cum[-1] >= spent).mean()) if spent else 0.0,
        }
    # What moves month-12 revenue most (focus + fix scenario).
    def spearman(x, y):
        rx = x.argsort().argsort().astype(float); ry = y.argsort().argsort().astype(float)
        return float(np.corrcoef(rx, ry)[0, 1])
    tot_focusfix = sum(streams(sims["lisfirst6"]).values())[-1]
    inputs = dict(attendance_per_active=attend_rate * attend_boost, retention_after_fix=ret_fix, drop_in_dinner_attendance=drop_dinner,
                  cost_per_signup_lisbon=cps[1], cost_per_signup_medellin=cps[0], paid_activation_vs_organic=paid_act_mult,
                  organic_signups=base, activation_boost=act_fix, paid_retention_vs_organic=paid_ret_mult, drop_in_brunch_attendance=drop_brunch)
    report["sensitivity"] = {k: spearman(v, tot_focusfix) for k, v in inputs.items()}
    # Levers that could close the gap, each on the "Lisbon first, then Medellín, $10k over 6 months" plan (with the fix).
    def lever(budget=BUDGET, dinner=DINNER_FEE, brunch=BRUNCH_FEE, att=1.0, months=6):
        res = simulate(months, SHARES["staged"], True, budget)
        tot = sum(streams(res, dinner, brunch, att).values())
        return dict(m12_p50=pct(tot[-1], 50), m12_p10=pct(tot[-1], 10), m12_p90=pct(tot[-1], 90), p_goal_m12=float((tot[-1] >= 1000).mean()),
                    p_goal_before12=float((tot[:11].max(axis=0) >= 1000).mean()), p_hold3=float(((tot >= 1000).sum(axis=0) >= 3).mean()))
    report["levers"] = [
        ("The plan as it is ($7 dinner, $4 brunch, $10k over 6 months)", lever()),
        ("Seat prices doubled ($14 dinner, $8 brunch)", lever(dinner=14, brunch=8)),
        ("Twice the attendance per active person (more and fuller events)", lever(att=2.0)),
        ("Budget $20k instead of $10k", lever(budget=20_000)),
        ("Seat prices doubled and twice the attendance", lever(dinner=14, brunch=8, att=2.0)),
        ("All three: doubled prices, twice the attendance, $20k", lever(budget=20_000, dinner=14, brunch=8, att=2.0)),
    ]
    # What would have to be true for $1,000 a month from events alone.
    blended_net = DINNER_SHARE * DINNER_NET + (1 - DINNER_SHARE) * BRUNCH_NET
    avg_keep = 1 - (DINNER_SHARE * np.median(drop_dinner) + (1 - DINNER_SHARE) * np.median(drop_brunch))
    need_att = 1000 / blended_net
    report["need"] = dict(dinner_net=DINNER_NET, brunch_net=BRUNCH_NET, blended_net=blended_net, paid_attendances=need_att,
                          events_of_12=need_att / 12, events_per_week=need_att / 12 / 4.33,
                          dinners_only_seats=1000 / DINNER_NET, brunches_only_seats=1000 / BRUNCH_NET,
                          eventful_needed_today_rate=need_att / (np.median(attend_rate) * avg_keep),
                          eventful_needed_fix_rate=need_att / (np.median(attend_rate * attend_boost) * avg_keep),
                          attend_rate_p50=float(np.median(attend_rate)), keep=float(avg_keep))
    ec_share = (np.median(trial_rate) * np.median(ios_share) * np.median(trial_to_paid)) / np.median(sub_churn)
    report["economics"] = dict(alerts_per_active_month=float(ec_share * NET_ALERTS * np.median(np.clip((ALERTS_PRICE / OLD_ALERTS_PRICE) ** (-elasticity), 0, 1.2))), cps_by_market={MARKETS[m]: [pct(cps[m], 10), pct(cps[m], 50), pct(cps[m], 90)] for m in range(4)})
    report["calibration"] = dict(profiles=PROFILES, ever_active=EVER_ACTIVE, active_30d=ACTIVE_30D, organic_signups=ORGANIC_SIGNUPS_PER_MONTH,
                                 alert_subs=ALERT_SUBS_NOW, alerts_price=ALERTS_PRICE, old_alerts_price=OLD_ALERTS_PRICE, elasticity_p10=pct(elasticity, 10), elasticity_p50=pct(elasticity, 50), elasticity_p90=pct(elasticity, 90), budget=BUDGET, dinner_fee=DINNER_FEE, brunch_fee=BRUNCH_FEE, fee_start=EVENT_FEE_START, runs=N)
    json.dump(report, open("/tmp/shake_mc4.json", "w"))

    for k in SCENARIOS:
        r = report[k]; L = r["lines"]; T = r["total"]
        print(f"\n=== {r['label']} ===")
        print(f"active people month 12 {r['active_m12_p50']:.0f} (peak {r['peak_active_p50']:.0f}); event-capable {r['eventful_m12_p50']:.0f}; paid signups {r['paid_signups_p50']:.0f} {({a: round(b) for a, b in r['paid_signups_by_market'].items()})}")
        print(f"month-12 revenue ${T['m12_p50']:.0f} (${T['m12_p10']:.0f} to ${T['m12_p90']:.0f}) | 12-month total ${T['cum_p50']:.0f} | dinners ${L['dinners']['m12_p50']:.0f}/mo brunches ${L['brunches']['m12_p50']:.0f}/mo alerts ${L['alerts']['m12_p50']:.0f}/mo paid plans ${L['marketplace']['m12_p50']:.0f}/mo")
        print(f"chance of $1,000+ a month: by month 12 {r['p_goal_m12']:.0%}; at any point before month 12 {r['p_goal_before12']:.0%}; $500+ at month 12 {r['p_500_m12']:.0%}; recoup $10k {r['p_recoup_12m']:.0%}")
    print("\nLEVERS (Lisbon first then Medellín, over 6 months, with the fix): month-12 revenue median | chance $1,000+ at month 12 | any month before 12 | 3+ months")
    for name, L in report["levers"]:
        print(f"  {name:62s} ${L['m12_p50']:5.0f} | {L['p_goal_m12']:4.0%} | {L['p_goal_before12']:4.0%} | {L['p_hold3']:4.0%}")
    nd = report["need"]
    print(f"\nFor $1,000 a month from events: {nd['paid_attendances']:.0f} paid seats a month (~{nd['events_per_week']:.1f} full events of 12 a week); event-capable active people needed: {nd['eventful_needed_today_rate']:.0f} at today's attendance, {nd['eventful_needed_fix_rate']:.0f} after the fix")
    print("what moves month-12 revenue:", {k: round(v, 2) for k, v in sorted(report["sensitivity"].items(), key=lambda kv: -abs(kv[1]))})
