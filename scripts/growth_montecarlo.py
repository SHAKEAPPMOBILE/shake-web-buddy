#!/usr/bin/env python3
"""SHAKE: 12-month growth and revenue Monte Carlo.

Calibrated on the real Supabase numbers pulled on 2026-11-15 (see CALIBRATION). Anything marked ASSUMPTION is a guess with a
range, not data: tighten those first as real numbers arrive (retention and the Alerts conversion matter most).

Run:  python3 scripts/growth_montecarlo.py            -> prints the results and writes /tmp/shake_mc.json
"""
import json
import numpy as np

RNG = np.random.default_rng(2026)
N = 20_000          # simulated futures
MONTHS = 12

# ── CALIBRATION (real data, 2026-11-15) ─────────────────────────────────────
PROFILES = 455
EVER_ACTIVE = 85                # ever messaged, hosted or joined
ACTIVE_30D = 18                 # monthly active people today
SIGNUPS_PER_MONTH = 40          # Jun-Nov 2026 average (26 to 66 a month, no clear trend)
ALERT_SUBS_NOW = 1              # SHAKE Alerts paid subscribers today
NET_PRICE = 1.99 * 0.85         # after Apple's 15% (Small Business Program)


def beta(a, b):
    return RNG.beta(a, b, N)


def simulate(push=False, engine=False):
    # Inputs, one value per simulated future.
    base = RNG.lognormal(np.log(SIGNUPS_PER_MONTH), 0.20, N)      # signups a month today
    drift = np.clip(RNG.normal(1.02, 0.05, N), 0.90, 1.25)        # month-over-month change in signups
    activation = beta(EVER_ACTIVE, PROFILES - EVER_ACTIVE)        # share of signups who ever become active (19%)
    retention = beta(15, 5) if engine else beta(11, 9)            # ASSUMPTION: share of active people still active next month (~55%; engine fix ~75%)
    ios_share = beta(7, 3)                                        # ASSUMPTION: share of active people on iPhone (Alerts billing is iPhone-only)
    trial_rate = beta(1.5, 30)                                    # ASSUMPTION: share of iPhone actives starting the free month, per month (~5%)
    trial_to_paid = beta(5, 5)                                    # ASSUMPTION: free month turns into a paid month (~50%)
    sub_churn = beta(3, 22)                                       # ASSUMPTION: paid subscribers lost per month (~12%)
    push = push or engine
    if push:
        push_from = 3                                             # a growth push starting in month 3
        push_mult = RNG.uniform(2.0, 4.0, N)                      # signups x2 to x4 (campaigns, organizer imports, referrals)
        push_act = RNG.uniform(1.6, 2.0, N) if engine else RNG.uniform(1.0, 1.4, N)   # activation +0-40% (Join, matching); engine fix +60-100%

    registered = np.full(N, float(PROFILES))
    active = np.full(N, float(ACTIVE_30D))
    paid = np.full(N, float(ALERT_SUBS_NOW))
    trials_prev = np.zeros(N)
    out = {k: [] for k in ("registered", "active", "paid", "mrr", "revenue")}
    cum = np.zeros(N)

    for t in range(1, MONTHS + 1):
        rate = base * drift ** t
        act = activation.copy()
        if push and t >= push_from:
            rate = rate * push_mult
            act = np.clip(act * push_act, 0, 0.6)
        mix = RNG.gamma(10, 0.1, N)                               # month-to-month noise (campaign spikes, quiet weeks)
        signups = RNG.poisson(rate * mix)
        new_active = RNG.binomial(signups, act)
        registered = registered + signups
        active = active * retention + new_active
        converted = RNG.binomial(trials_prev.astype(int), trial_to_paid)
        paid = paid * (1 - sub_churn) + converted
        trials_prev = RNG.binomial(np.round(active * ios_share).astype(int), trial_rate).astype(float)
        mrr = paid * NET_PRICE
        cum += mrr
        for k, v in (("registered", registered), ("active", active), ("paid", paid), ("mrr", mrr), ("revenue", cum.copy())):
            out[k].append(v)
    inputs = dict(base=base, drift=drift, activation=activation, retention=retention, ios_share=ios_share,
                  trial_rate=trial_rate, trial_to_paid=trial_to_paid, sub_churn=sub_churn)
    return {k: np.array(v) for k, v in out.items()}, inputs


def pct(a, p):
    return float(np.percentile(a, p))


def spearman(x, y):
    rx = x.argsort().argsort().astype(float)
    ry = y.argsort().argsort().astype(float)
    return float(np.corrcoef(rx, ry)[0, 1])


def summarize(res, inputs):
    s = {}
    for k in ("registered", "active", "paid", "mrr", "revenue"):
        s[k] = {f"p{p}": [pct(res[k][m], p) for m in range(MONTHS)] for p in (10, 50, 90)}
    end_mrr, end_active = res["mrr"][-1], res["active"][-1]
    s["odds"] = {
        "mrr_ge_50": float((end_mrr >= 50).mean()), "mrr_ge_100": float((end_mrr >= 100).mean()), "mrr_ge_250": float((end_mrr >= 250).mean()),
        "active_ge_100": float((end_active >= 100).mean()), "active_ge_250": float((end_active >= 250).mean()), "active_ge_500": float((end_active >= 500).mean()),
    }
    s["sensitivity"] = {k: spearman(v, end_mrr) for k, v in inputs.items()}
    return s


if __name__ == "__main__":
    base_res, base_in = simulate(push=False)
    push_res, push_in = simulate(push=True)
    eng_res, eng_in = simulate(engine=True)
    report = {"base": summarize(base_res, base_in), "push": summarize(push_res, push_in), "engine": summarize(eng_res, eng_in),
              "calibration": dict(profiles=PROFILES, ever_active=EVER_ACTIVE, active_30d=ACTIVE_30D, signups_per_month=SIGNUPS_PER_MONTH, alert_subs_now=ALERT_SUBS_NOW, net_price=NET_PRICE, runs=N)}
    json.dump(report, open("/tmp/shake_mc.json", "w"))
    for name in ("base", "push", "engine"):
        r = report[name]
        print(f"\n=== {name.upper()} (month 12, P10 / median / P90) ===")
        for k, label in (("registered", "Registered people"), ("active", "Monthly active people"), ("paid", "Alerts subscribers (paid)"), ("mrr", "Net monthly revenue $"), ("revenue", "Revenue over the 12 months $")):
            print(f"{label:30s} {r[k]['p10'][-1]:9.0f} / {r[k]['p50'][-1]:9.0f} / {r[k]['p90'][-1]:9.0f}")
        print("odds:", {k: f"{v:.0%}" for k, v in r["odds"].items()})
        print("what moves month-12 revenue (rank correlation):", {k: round(v, 2) for k, v in sorted(r["sensitivity"].items(), key=lambda kv: -abs(kv[1]))})

    # What it would take: net monthly revenue of $500 needs this many paid Alerts subscribers, and so many active people.
    need_paid = 500 / NET_PRICE
    share = (np.median(push_in["trial_rate"]) * np.median(push_in["ios_share"]) * np.median(push_in["trial_to_paid"])) / np.median(push_in["sub_churn"])
    print(f"\n$500 a month needs about {need_paid:.0f} paid subscribers = about {need_paid / min(share, 1):.0f} monthly active people at the assumed conversion (paid share of active ~{share:.0%}).")
