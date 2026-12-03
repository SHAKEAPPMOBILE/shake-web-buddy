#!/usr/bin/env python3
"""SHAKE business forecast, v5: the app plan (growth_montecarlo.py v4) plus two kinds of paid events SHAKE runs itself.

  * New Year's Eve 2026: one event, hoped to reach 40 people (month 1 = December 2026).
  * Conscious retreats in 2027: 5 of them, 10 to 20 guests each, in retreat centres (Costa Rica, Bali, Spain...).
    Under 10 guests the retreat is cancelled. Months: Feb, Apr, Jun, Aug, Oct 2027.

Everything about these two lines is an ASSUMPTION (no prices or costs exist yet); the ranges are wide on purpose and are marked
as guesses in the report. The app side (signups, dinners, brunches, Alerts) is the existing model and is unchanged.

Run:  python3 scripts/growth_events.py   -> prints results, writes /tmp/shake_events.json (then growth_events_report.py)
"""
import json, sys, os
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import growth_montecarlo as g

N, MONTHS = g.N, g.MONTHS
rng = np.random.default_rng(777)  # its own draws: adding events must not shift the app model's numbers
tri = lambda a, m, b: rng.triangular(a, m, b, N)
STRIPE_PCT, STRIPE_FIX = 0.029, 0.30

# ── New Year's Eve (month index 0 = December 2026) ─────────────────────────────
NYE_PRICE = tri(35, 40, 50)          # ASSUMPTION ticket, $ (the user's number: around $40 a person)
NYE_COST_PP = tri(15, 24, 32)        # ASSUMPTION food, a drink and DJ per person at that price, $
NYE_FIXED = tri(1000, 2000, 3500)    # ASSUMPTION venue minimum, DJ, decor, promotion, $
NYE_GUESTS = np.minimum(40, np.round(tri(18, 34, 48)))  # ASSUMPTION: five weeks to sell, an easier price; hoped 40, capped 40
nye_net = NYE_GUESTS * (NYE_PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - NYE_COST_PP) - NYE_FIXED

# ── Retreats ───────────────────────────────────────────────────────────────────
RETREAT_MONTHS = [2, 4, 6, 8, 10]    # Feb, Apr, Jun, Aug, Oct 2027
RETREAT_PLACE = ["Costa Rica", "Bali", "Spain", "Bali", "Spain"]
MIN_G, MAX_G = 10, 20
PRICE_LIST = tri(1100, 1400, 1900)        # the user's number: $1,400 per guest for 5 nights (range = what the market might bear)
PRICE = PRICE_LIST * 0.93                 # ASSUMPTION: 7% early-bird discount on average
COST_PP = tri(550, 800, 1100)             # ASSUMPTION 5 nights at the centre (room, food), activities, facilitator share, per guest, $
FIXED = [tri(1500, 3000, 6000) for _ in RETREAT_MONTHS]   # ASSUMPTION lead host fee, travel, insurance, promotion per retreat, $
CANCEL_COST = tri(300, 700, 1500)         # ASSUMPTION deposit lost if a retreat is cancelled, $
DEMAND_AT_2236 = tri(7, 12, 17)           # ASSUMPTION guests a retreat attracts at full momentum when priced at $2,236 (the earlier guess)
DEMAND = DEMAND_AT_2236 * (PRICE_LIST / 2236.0) ** -0.8   # a lower price fills more (elasticity 0.8), so $1,400 draws ~1.45x as many
RAMP = [0.80, 0.90, 1.00, 1.05, 1.10]     # ASSUMPTION first one is hardest (no photos or reviews yet)


def retreats(active):
    """active: (MONTHS, N) active people in the app. Returns net per month (MONTHS, N), guests per retreat (5, N), ran (5, N)."""
    net = np.zeros((MONTHS, N)); guests = []; ran = []
    for i, m in enumerate(RETREAT_MONTHS):
        community = np.clip((active[m] / 150.0) ** 0.25, 0.7, 1.3)     # a bigger community fills retreats a little better
        mean = DEMAND * RAMP[i] * community
        b = np.minimum(MAX_G, rng.poisson(mean)).astype(float)
        ok = b >= MIN_G
        per = b * (PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP) - FIXED[i]
        net[m] += np.where(ok, per, -CANCEL_COST)
        guests.append(b); ran.append(ok)
    return net, np.array(guests), np.array(ran)


def pct(a, p): return float(np.percentile(a, p))


def band(arr): return {f"p{q}": [pct(arr[m], q) for m in range(MONTHS)] for q in (10, 50, 90)}


def spearman(x, y):
    rx = x.argsort().argsort().astype(float); ry = y.argsort().argsort().astype(float)
    return float(np.corrcoef(rx, ry)[0, 1])


if __name__ == "__main__":
    out = {"retreat_months": RETREAT_MONTHS, "retreat_place": RETREAT_PLACE, "min": MIN_G, "max": MAX_G}
    for key in ("organic", "lisfirst6"):
        sc = g.SCENARIOS[key]
        res = g.simulate(sc["spend_months"], g.SHARES[sc["shares"]], sc["fix"])
        core_lines = g.streams(res)
        core = sum(core_lines.values())
        ret, guests, ran = retreats(res["active"])
        nye = np.zeros((MONTHS, N)); nye[0] = nye_net
        total = core + ret + nye
        spent = g.BUDGET if sc["spend_months"] else 0
        cum_core, cum_all = core.cumsum(axis=0) - spent, total.cumsum(axis=0) - spent
        out[key] = {
            "label": sc["label"], "spend": spent,
            "core_monthly": band(core), "total_monthly": band(total),
            "core_cum": {f"p{q}": [pct(cum_core[m], q) for m in range(MONTHS)] for q in (10, 50, 90)},
            "all_cum": {f"p{q}": [pct(cum_all[m], q) for m in range(MONTHS)] for q in (10, 50, 90)},
            "core_year": {f"p{q}": pct(core.sum(axis=0) - spent, q) for q in (10, 50, 90)},
            "all_year": {f"p{q}": pct(total.sum(axis=0) - spent, q) for q in (10, 50, 90)},
            "nye_p": {f"p{q}": pct(nye_net, q) for q in (10, 50, 90)},
            "retreat_year": {f"p{q}": pct(ret.sum(axis=0), q) for q in (10, 50, 90)},
            "months_ge_1000_core": pct((core >= 1000).sum(axis=0), 50), "months_ge_1000_all": pct((total >= 1000).sum(axis=0), 50),
            "p_goal_before12_core": float((core[:11].max(axis=0) >= 1000).mean()), "p_goal_before12_all": float((total[:11].max(axis=0) >= 1000).mean()),
            "p_goal_m12_core": float((core[-1] >= 1000).mean()),
            "p_year_positive_all": float((total.sum(axis=0) - spent > 0).mean()), "p_year_positive_core": float((core.sum(axis=0) - spent > 0).mean()),
            "avg_monthly_all_p50": pct(total.sum(axis=0) / 12, 50), "avg_monthly_core_p50": pct(core.sum(axis=0) / 12, 50),
            "p_avg_1000_all": float((total.sum(axis=0) / 12 >= 1000).mean()), "p_avg_1000_core": float((core.sum(axis=0) / 12 >= 1000).mean()),
        }
        if key == "lisfirst6":
            retreat_total = ret.sum(axis=0)
            out["retreats"] = {
                "runs_p50": pct(ran.sum(axis=0), 50), "p_all5_run": float((ran.sum(axis=0) == 5).mean()), "p_at_least3": float((ran.sum(axis=0) >= 3).mean()),
                "p_none": float((ran.sum(axis=0) == 0).mean()),
                "guests_by_retreat": [{"place": RETREAT_PLACE[i], "month": RETREAT_MONTHS[i], "p10": pct(guests[i], 10), "p50": pct(guests[i], 50), "p90": pct(guests[i], 90),
                                       "p_run": float(ran[i].mean()), "net_p10": pct(np.where(ran[i], guests[i] * (PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP) - FIXED[i], -CANCEL_COST), 10),
                                       "net_p50": pct(np.where(ran[i], guests[i] * (PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP) - FIXED[i], -CANCEL_COST), 50),
                                       "net_p90": pct(np.where(ran[i], guests[i] * (PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP) - FIXED[i], -CANCEL_COST), 90)} for i in range(5)],
                "price_p50": pct(PRICE, 50), "cost_pp_p50": pct(COST_PP, 50), "margin_pp_p50": pct(PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP, 50),
                "fixed_p50": pct(FIXED[0], 50),
                "breakeven_guests_p50": pct(FIXED[0] / np.maximum(PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP, 1), 50),
                "p_breakeven_above_min": float((FIXED[0] / np.maximum(PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - COST_PP, 1) > MIN_G).mean()),
                "gross_bookings_year_p50": pct((guests * (ran) * PRICE[None, :]).sum(axis=0), 50),
                "sensitivity": {k: spearman(v, retreat_total) for k, v in {
                    "Price per guest": PRICE, "Cost per guest": COST_PP, "Fixed cost per retreat": FIXED[0], "Demand per retreat": DEMAND, "Deposit lost if cancelled": CANCEL_COST}.items()},
            }
            out["nye"] = {"guests_p10": pct(NYE_GUESTS, 10), "guests_p50": pct(NYE_GUESTS, 50), "guests_p90": pct(NYE_GUESTS, 90), "p_full_40": float((NYE_GUESTS >= 40).mean()),
                          "price_p50": pct(NYE_PRICE, 50), "cost_pp_p50": pct(NYE_COST_PP, 50), "fixed_p50": pct(NYE_FIXED, 50),
                          "net_p10": pct(nye_net, 10), "net_p50": pct(nye_net, 50), "net_p90": pct(nye_net, 90), "p_profit": float((nye_net > 0).mean()),
                          "net_at_40_median_prices": 40 * (pct(NYE_PRICE, 50) * (1 - STRIPE_PCT) - STRIPE_FIX - pct(NYE_COST_PP, 50)) - pct(NYE_FIXED, 50),
                          "breakeven_guests_p50": pct(NYE_FIXED / np.maximum(NYE_PRICE * (1 - STRIPE_PCT) - STRIPE_FIX - NYE_COST_PP, 1), 50)}
    json.dump(out, open("/tmp/shake_events.json", "w"))
    r, n_, p = out["retreats"], out["nye"], out["lisfirst6"]
    print(f"NYE: guests {n_['guests_p10']:.0f}-{n_['guests_p90']:.0f} (median {n_['guests_p50']:.0f}), net ${n_['net_p10']:.0f} / ${n_['net_p50']:.0f} / ${n_['net_p90']:.0f}; profit chance {n_['p_profit']:.0%}; at 40 guests and median prices ${n_['net_at_40_median_prices']:.0f}; breakeven ~{n_['breakeven_guests_p50']:.0f} guests")
    print(f"Retreats: margin/guest ${r['margin_pp_p50']:.0f}, breakeven ~{r['breakeven_guests_p50']:.0f} guests (min is {MIN_G}); all 5 run {r['p_all5_run']:.0%}, 3+ run {r['p_at_least3']:.0%}, none {r['p_none']:.0%}; year net ${p['retreat_year']['p10']:.0f} / ${p['retreat_year']['p50']:.0f} / ${p['retreat_year']['p90']:.0f}")
    for b in r["guests_by_retreat"]:
        print(f"  {b['place']:10s} m{b['month']:2d}: guests {b['p10']:.0f}-{b['p90']:.0f} (median {b['p50']:.0f}), runs {b['p_run']:.0%}, net ${b['net_p10']:.0f} / ${b['net_p50']:.0f} / ${b['net_p90']:.0f}")
    for k in ("organic", "lisfirst6"):
        o = out[k]
        print(f"\n{o['label']}: year net core ${o['core_year']['p50']:.0f} -> with events ${o['all_year']['p50']:.0f} (p10 ${o['all_year']['p10']:.0f}, p90 ${o['all_year']['p90']:.0f}); average month ${o['avg_monthly_core_p50']:.0f} -> ${o['avg_monthly_all_p50']:.0f}; chance avg >= $1,000/mo {o['p_avg_1000_core']:.0%} -> {o['p_avg_1000_all']:.0%}; year positive {o['p_year_positive_core']:.0%} -> {o['p_year_positive_all']:.0%}")
    print("retreat sensitivity:", {k: round(v, 2) for k, v in sorted(r["sensitivity"].items(), key=lambda kv: -abs(kv[1]))})
