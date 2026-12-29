"""Validation for the postseason refit (Neon section 7), run against the archived seasons.

Four parts:
  A. Matchup level: leave-one-season-out log loss for the one-week playoff and playout slopes
     over the historical game pools (winners semis and one-week finals; Loser's Bracket games
     reconstructed by virtually scoring the custom pairings from archived weekly totals).
  B. The two-week final: pinned gamma = 1.15 checked against gamma = 1.0 on the historical
     two-week matchups (it is a prior, not a fit; the check is that it does not degrade).
  C. The halftime term: alpha grid on those same matchups, scored on week 2 given week 1.
  D. End to end: at two checkpoints (four weeks out, and the eve of the playoffs) the full
     coupled simulation's title and last-place odds are scored against the actual champions
     and the reconstructed last-place finishers, benchmarked against (a) the pre-refit model
     (regular season only: title = P(1 seed), last = P(worst record)) and (b) the same
     regular-season simulation with coin-flip postseason games.

Last place is NEVER scored against ESPN's final_rank: ESPN's consolation ladder is a
different competition from this league's Loser's Bracket (they agreed in only 2 of the 6
reconstructable seasons). Seasons that cannot enter a pool are named, with the reason:
2019 and 2020 had 8 teams (no 6-team Loser's Bracket), 2024 had a 5-team playoff.

Run: python pipeline/validate_refit.py   (from the repo root; reads data/raw only)
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from features import race, standings  # noqa: E402
import matchups  # noqa: E402

RAW = Path(__file__).resolve().parent.parent / "data" / "raw"
SEASONS = list(range(2018, 2027))
SHRINKS = (1.0, 0.85, 0.70, 0.55, 0.40, 0.30, 0.20)
EPS = 1e-4


def logloss(p, y):
    p = min(max(p, EPS), 1 - EPS)
    return -(y * np.log(p) + (1 - y) * np.log(1 - p))


def season_pack(season):
    league = json.loads((RAW / str(season) / "league.json").read_text(encoding="utf-8"))
    data, rows, teams = standings.build_season(season, league, {})
    return league, data, rows, teams


def strengths_at(season, rows, teams, prior_by_owner, upto):
    """Point-in-time category-win shares, the same estimator the race sim uses."""
    tids = sorted(teams)
    idx = {t: i for i, t in enumerate(tids)}
    cw, cn = np.zeros(len(tids)), np.zeros(len(tids))
    for r in rows:
        if not r["regular"] or r["mp"] > upto or r["hw"] is None:
            continue
        for t, w, l in ((r["home"], r["hw"], r["aw"]), (r["away"], r["aw"], r["hw"])):
            cw[idx[t]] += w + 0.5 * r["t"]
            cn[idx[t]] += w + l + r["t"]
    pri = np.array([0.25 + 0.5 * prior_by_owner.get(teams[t]["owner"], 0.5) for t in tids])
    s = (cw + race.PRIOR_CATS * pri) / (cn + race.PRIOR_CATS)
    return tids, idx, s, cn


# ---------------------------------------------------------------- pools (parts A-C)
def build_pools():
    playoff, playout, twoweek = [], [], []  # (season, ds, outcome_for_first_team, tag)
    for season in SEASONS:
        league, data, rows, teams = season_pack(season)
        st = race.playoff_structure(league)
        if st is None:
            continue
        tids = sorted(teams)
        prior = {}
        if (RAW / str(season - 1) / "league.json").exists():
            _, pdata, _, pteams = season_pack(season - 1)
            prior = {s_["owner"]: s_["cat_pct"] for s_ in pdata["standings"]}
        _, idx, s, _ = strengths_at(season, rows, teams, prior, st["reg"])
        days = race.load_days(RAW, season)
        cids = [c["id"] for c in data["cats"]]
        res = race.resolve_actual_postseason(season, league, rows, days)
        # winners semis + one-week finals from the real bracket rows (two-week finals are
        # handled by the halftime block below, which covers every matchup at that period)
        for r in rows:
            if r["tier"] != "WINNERS_BRACKET" or r["hw"] is None:
                continue
            if r["mp"] == st["final_mp"] and st["final_weeks"] == 2:
                continue
            ds = s[idx[r["home"]]] - s[idx[r["away"]]]
            playoff.append((season, ds, 1.0 if r["hw"] > r["aw"] else 0.0, "winners"))
        if res["ok"]:
            seeds = res["seeds"]
            weeks = race._playoff_weeks(season, rows, st)
            inv = {t: sd for sd, t in seeds.items()}
            games = [(seeds[5], seeds[8]), (seeds[6], seeds[7]),
                     (seeds[9], res["lb"]["lb_l1"]), (seeds[10], res["lb"]["lb_l2"]),
                     (res["lb"]["lb_l3"], res["lb"]["lb_l4"])]
            for gi, (a, b) in enumerate(games):
                tot, ok = race.week_totals_from_days(days, weeks[gi // 2][0], weeks[gi // 2][1], tids)
                if not ok:
                    continue
                w, _, _ = race.virtual_winner(tot[a], tot[b], inv[a], inv[b], cids)
                playout.append((season, s[idx[a]] - s[idx[b]], 1.0 if w == a else 0.0, "losers"))
        # two-week pool: every matchup played at the final mp of a 2-week-final season
        if st["final_weeks"] == 2:
            weeks = race._playoff_weeks(season, rows, st)
            w1, ok1 = race.week_totals_from_days(days, weeks[1][0], weeks[1][1], tids)
            w2, ok2 = race.week_totals_from_days(days, weeks[2][0], weeks[2][1], tids)
            seen = set()
            seed_of = {s_["id"]: s_["seed"] for s_ in data["standings"]}
            for r in rows:
                if r["mp"] != st["final_mp"] or r["hw"] is None:
                    continue
                key = tuple(sorted((r["home"], r["away"])))
                if key in seen:
                    continue
                seen.add(key)
                if ok1 and ok2:
                    a, b = r["home"], r["away"]
                    _, ca, cb = race.virtual_winner(w1[a], w1[b], seed_of[a], seed_of[b], cids)
                    twoweek.append((season, s[idx[a]] - s[idx[b]], 1.0 if r["hw"] > r["aw"] else 0.0,
                                    ("halftime", ca - cb)))
    return playoff, playout, twoweek


def loso(pool, slope_of):
    """Leave-one-season-out log loss: the slope is chosen on the other seasons' pooled curve."""
    seasons = sorted({g[0] for g in pool})
    total, per = 0.0, {}
    for held in seasons:
        train = [g for g in pool if g[0] != held]
        test = [g for g in pool if g[0] == held]
        best = min(SHRINKS, key=lambda sh: np.mean([logloss(1 / (1 + np.exp(-slope_of(sh) * g[1])), g[2]) for g in train]))
        ll = float(np.mean([logloss(1 / (1 + np.exp(-slope_of(best) * g[1])), g[2]) for g in test]))
        per[held] = (ll, len(test))
        total += ll * len(test)
    return total / max(1, len(pool)), per


def pooled(pool, slope_of, shrink):
    return float(np.mean([logloss(1 / (1 + np.exp(-slope_of(shrink) * g[1])), g[2]) for g in pool]))


# ---------------------------------------------------------------- end to end (part D)
def reg_draws(season, rows, teams, prior_by_owner, upto, n, rng):
    """The production regular-season sim, point-in-time, without health or live inputs."""
    tids, idx, s, cn = strengths_at(season, rows, teams, prior_by_owner, upto)
    T = len(tids)
    wins = np.zeros(T)
    h2h0 = np.zeros((T, T))
    sched = []
    for r in rows:
        if not r["regular"]:
            continue
        h, a = idx[r["home"]], idx[r["away"]]
        sched.append((r["mp"], h, a))
        if r["mp"] <= upto and r["hw"] is not None:
            if r["hw"] > r["aw"]:
                wins[h] += 1; h2h0[h, a] += 1
            elif r["hw"] < r["aw"]:
                wins[a] += 1; h2h0[a, h] += 1
            else:
                wins[h] += 0.5; wins[a] += 0.5; h2h0[h, a] += 0.5; h2h0[a, h] += 0.5
    games_tot = np.zeros((T, T))
    for mp, h, a in sched:
        games_tot[h, a] += 1; games_tot[a, h] += 1
    true_s = race.STRENGTH_SD_MULT * np.sqrt(0.25 / (cn + race.PRIOR_CATS)) * rng.standard_normal((n, T))
    left = [(mp, h, a) for mp, h, a in sched if mp > upto]
    h2h = np.tile(h2h0, (n, 1, 1))
    sim_wins = np.tile(wins, (n, 1))
    if left:
        H = np.zeros((len(left), T)); A = np.zeros((len(left), T))
        ph = np.zeros((n, len(left)))
        for j, (mp, h, a) in enumerate(left):
            H[j, h] = 1; A[j, a] = 1
            ph[:, j] = 1 / (1 + np.exp(-race.K * (s[h] - s[a] + true_s[:, h] - true_s[:, a])))
        hw = rng.random((n, len(left))) < ph
        sim_wins = wins + hw @ H + (~hw) @ A
        hwf = hw.astype(float)
        for j, (mp, h, a) in enumerate(left):
            h2h[:, h, a] += hwf[:, j]
            h2h[:, a, h] += 1.0 - hwf[:, j]
    pos = race.rank_draws(sim_wins, h2h, games_tot, s, rng)
    return tids, idx, pos, np.argsort(pos, axis=1), s[None, :] + true_s


def winners_only_title(seed_teams, s_draw, rng, coin=False):
    """Title odds for seasons whose bracket is not the modern 10-team shape (winners only)."""
    n, T = seed_teams.shape
    s = np.zeros_like(s_draw) if coin else s_draw
    k = 0.0 if coin else race.K_PLAYOFF
    def winp(a, b, arr):
        rows = np.arange(arr.shape[0])
        return 1 / (1 + np.exp(-k * (arr[rows, a] - arr[rows, b])))
    sf1 = rng.random(n) < winp(seed_teams[:, 0], seed_teams[:, 3], s)
    sf2 = rng.random(n) < winp(seed_teams[:, 1], seed_teams[:, 2], s)
    f1 = np.where(sf1, seed_teams[:, 0], seed_teams[:, 3])
    f2 = np.where(sf2, seed_teams[:, 1], seed_teams[:, 2])
    fw = rng.random(n) < winp(f1, f2, s)
    champ = np.where(fw, f1, f2)
    return np.array([(champ == i).mean() for i in range(T)])


def end_to_end():
    n = 6000
    title_rows, last_rows = [], []  # (season, checkpoint, model, ll, brier) for the actual finisher
    for season in SEASONS:
        league, data, rows, teams = season_pack(season)
        st = race.playoff_structure(league)
        if st is None:
            print(f"  {season}: excluded (playoff structure is not the modern 4-team shape)")
            continue
        prior = {}
        if (RAW / str(season - 1) / "league.json").exists():
            _, pdata, _, _ = season_pack(season - 1)
            prior = {s_["owner"]: s_["cat_pct"] for s_ in pdata["standings"]}
        days = race.load_days(RAW, season)
        res = race.resolve_actual_postseason(season, league, rows, days)
        champ = res["champion"] if res["ok"] else None
        if champ is None:  # 8-team seasons: champion from the winners final row
            fin = [r for r in rows if r["tier"] == "WINNERS_BRACKET" and r["mp"] == st["final_mp"]]
            champ = fin[0]["home"] if fin and fin[0]["hw"] > fin[0]["aw"] else (fin[0]["away"] if fin else None)
        last = res["last"] if res["ok"] else None
        T = len(teams)
        for label, upto in (("4 weeks out", st["reg"] - 4), ("playoff eve", st["reg"])):
            rng = np.random.default_rng(race._seed(season, "validate", upto, race.MODEL_VERSION))
            tids, idx, pos, seed_teams, s_draw = reg_draws(season, rows, teams, prior, upto, n, rng)
            rng2 = np.random.default_rng(race._seed(season, "validate-post", upto, race.MODEL_VERSION))
            if T == 10:
                fr = race.postseason_draws(rng2, seed_teams, s_draw, s_draw, s_draw, s_draw)
                fr_coin = race.postseason_draws(np.random.default_rng(1), seed_teams,
                                                np.zeros_like(s_draw), np.zeros_like(s_draw),
                                                np.zeros_like(s_draw), np.zeros_like(s_draw))
                p_title = (fr == 1).mean(axis=0); p_last = (fr == 10).mean(axis=0)
                p_title_coin = (fr_coin == 1).mean(axis=0); p_last_coin = (fr_coin == 10).mean(axis=0)
            else:
                p_title = winners_only_title(seed_teams, s_draw, rng2)
                p_title_coin = winners_only_title(seed_teams, s_draw, np.random.default_rng(1), coin=True)
                p_last = p_last_coin = None
            p_title_old = (pos == 0).mean(axis=0)
            p_last_old = (pos == T - 1).mean(axis=0)
            if champ is not None:
                ci = idx[champ]
                for model, p in (("refit", p_title), ("current", p_title_old), ("coinflip", p_title_coin)):
                    ll = -np.log(max(float(p[ci]), EPS))
                    brier = float(((p - np.eye(T)[ci]) ** 2).sum())
                    title_rows.append((season, label, model, ll, brier))
            if last is not None and p_last is not None:
                li = idx[last]
                for model, p in (("refit", p_last), ("current", p_last_old), ("coinflip", p_last_coin)):
                    ll = -np.log(max(float(p[li]), EPS))
                    brier = float(((p - np.eye(T)[li]) ** 2).sum())
                    last_rows.append((season, label, model, ll, brier))
        print(f"  {season}: champion team {champ}, reconstructed last team {last} "
              f"({'verified' if res['ok'] else 'last not reconstructable'})")
    return title_rows, last_rows


def summarize(rows, name):
    print(f"  {name}: pooled over {len(set((r[0], r[1]) for r in rows))} season-checkpoints")
    for model in ("refit", "current", "coinflip"):
        sel = [r for r in rows if r[2] == model]
        if sel:
            print(f"    {model:9} log loss {np.mean([r[3] for r in sel]):.3f}   Brier {np.mean([r[4] for r in sel]):.3f}")
    for label in ("4 weeks out", "playoff eve"):
        line = []
        for model in ("refit", "coinflip"):
            sel = [r for r in rows if r[2] == model and r[1] == label]
            if sel:
                line.append(f"{model} {np.mean([r[3] for r in sel]):.3f}")
        if line:
            print(f"    at {label}: log loss " + " vs ".join(line))
    ref = np.mean([r[3] for r in rows if r[2] == "refit"]) if rows else None
    cur = np.mean([r[3] for r in rows if r[2] == "current"]) if rows else None
    coin = np.mean([r[3] for r in rows if r[2] == "coinflip"]) if rows else None
    return ref, cur, coin


def main():
    print("Part A: one-week slope shrinkage, leave-one-season-out log loss (coin flip = 0.693)")
    playoff, playout, twoweek = build_pools()
    for name, pool in (("playoff", playoff), ("playout", playout)):
        ll, per = loso(pool, lambda sh: race.K * sh)
        print(f"  {name}: n={len(pool)} games, LOSO log loss {ll:.4f}; per season: "
              + ", ".join(f"{y} {v[0]:.3f} (n={v[1]})" for y, v in sorted(per.items())))
        for sh in (race.PLAYOFF_SHRINK, race.PLAYOUT_SHRINK):
            print(f"    pooled at shrink {sh}: {pooled(pool, lambda x: race.K * x, sh):.4f}")
    print(f"  chosen: PLAYOFF_SHRINK={race.PLAYOFF_SHRINK}, PLAYOUT_SHRINK={race.PLAYOUT_SHRINK} "
          f"(flat minima; the conservative end of each flat region)")
    print("Part B: two-week final gamma check (log loss, lower is better)")
    ht = [(g[0], g[1], g[2], g[3][1]) for g in twoweek if isinstance(g[3], tuple)]
    for gamma in (1.0, race.GAMMA):
        ll = float(np.mean([logloss(1 / (1 + np.exp(-race.K_PLAYOFF * gamma * g[1])), g[2]) for g in ht]))
        print(f"  gamma {gamma}: {ll:.4f} on n={len(ht)}")
    print("Part C: halftime alpha on the two-week matchups (the final's outcome given the week-1 lead)")
    for alpha in (0.0, 0.3, 0.5, 0.7):
        ll = float(np.mean([logloss(1 / (1 + np.exp(-(race.K_PLAYOFF * g[1] + alpha * g[3]))), g[2]) for g in ht]))
        print(f"  alpha {alpha}: {ll:.4f} on n={len(ht)}")
    print(f"  chosen: ALPHA_HALFTIME={race.ALPHA_HALFTIME} (inside the improving range, not at its edge)")
    print("Part D: end-to-end title and last-place odds vs the two baselines")
    title_rows, last_rows = end_to_end()
    rt, ct, ft = summarize(title_rows, "p_title")
    rl, cl, fl = summarize(last_rows, "p_last")
    print("Rejection criteria (Neon section 7):")
    print(f"  1. refit title log loss worse than the current model: "
          f"{'TRIGGERED' if rt is not None and ct is not None and rt > ct else 'not triggered'}")
    print(f"  2. refit last-place log loss worse than coin-flip playoffs: "
          f"{'TRIGGERED' if rl is not None and fl is not None and rl > fl else 'not triggered'}")
    a_ok = pooled(playoff, lambda x: race.K * x, race.PLAYOFF_SHRINK) < 0.6931 and \
        pooled(playout, lambda x: race.K * x, race.PLAYOUT_SHRINK) < 0.6931
    print(f"  3. fitted postseason slopes fail to beat 50/50 at matchup level: "
          f"{'TRIGGERED' if not a_ok else 'not triggered'}")


if __name__ == "__main__":
    main()
