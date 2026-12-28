"""Race for last: simulate the rest of the regular season to see who is on pace for the bottom.

Each team's strength is its share of categories won, shrunk toward a prior (half league average, half
the owner's category share last season). The chance that team A beats team B is a logistic curve on
the strength gap; K was fit on 666 weekly matchups from 2018 to 2026 and its predictions track the
actual win rates (43% predicted vs 42% actual, 59% vs 57%, 70% vs 72%). The matchup in progress uses
the live odds instead. Every remaining scheduled matchup is simulated, standings are re-ranked with
the league's tiebreak chain (win pct, head-to-head mini-table, category share), and then every draw
plays out the postseason: the top 4 seeds enter the winners bracket (one-week semifinals, a two-week
final) and seeds 5 to 10 enter the league's Loser's Bracket, where a team advances by losing and the
loser of its final finishes last (the "Puzzle Me" spot). Title odds are the share of simulations a
team wins the bracket; last-place odds are the share where it loses the Loser's Bracket final. The
old regular-season-only numbers survive under honest names (p_reg_1st, p_reg_last).

Postseason calibration (pipeline/validate_refit.py, 2018-2026, 2024 excluded for its 5-team bracket):
playoff and playout slopes are shrunk toward 50/50 relative to the regular-season K (log loss on 22
historical one-week playoff games and 30 reconstructed Loser's Bracket games), the two-week final's
slope multiplier is a theory prior checked not to degrade the 10 historical two-week matchups, and the
halftime term is fit on those same matchups (leaders after week 1 won 6 of 6). End to end at two
checkpoints per season, title log loss is 1.41 against 4.98 for the pre-refit numbers and 1.50 for
coin-flip playoffs; last place is 1.67 against 4.83 and 1.66, a tie with coin flips once the seeds
lock (the playout slope's edge shows at matchup level and at the earlier checkpoint).
"""
import hashlib
import json
from pathlib import Path

import numpy as np

from cats import RATIO, cat_ids
import injuries
from features.cheerios import ACTIVE_SLOTS, load_days
from features.live import player_means
from matchups import CURRENT, calendar_weeks, cat_result, pct_value

K = 5.73
PRIOR_CATS = 27  # about three weeks of categories
# Players who are out. Category results lag a long injury: a team that loses its stars keeps the strength it earned with them
# for weeks. Backtest (146 matchups, 2025-26, injury reports of the day): adding the share of a team's core (its 9 most
# valuable players, any slot, so a benched or IR star counts) that was listed Out for an injury at the start of the week
# improved matchup log loss in both seasons held out (.670 -> .655 overall; the healthier side won 64% where one side had 10%+
# more out, against 54% predicted from results alone). The fitted weight was 2.6 logit per unit; KAPPA applies about three
# quarters of it because the sample is small. The effect fades with the weeks ahead as players return (the carry-forward curve in
# injuries.CARRY_Q), HEALTH_PERSIST being week 1 = 1.
KAPPA = 0.35
# A team's strength is estimated from a few weeks of results, not known. Each simulated season draws every team's true strength
# around the estimate with sd = STRENGTH_SD_MULT * sqrt(.25 / (category results so far + prior)), shrinking as results accumulate.
# Replaying 9 finished seasons (2018-2026, 678 team-checkpoints, matchup scale fitted without the scored season) the projections
# had been overconfident (last-place odds of 70% came true half the time). Log loss over top-4 / last / top seed / bottom-3 fell
# .314 -> .301 chosen without each season in turn, better in 8 of 9 seasons.
STRENGTH_SD_MULT = 2.0
HEALTH_PERSIST = (1.0, 0.77, 0.66, 0.59, 0.54)
# Postseason refit constants (see the module docstring and pipeline/validate_refit.py for provenance).
MODEL_VERSION = "v2-postseason-1"  # trail cache keys and RNG seeds change with the model
GAMMA = 1.15  # slope multiplier for the two-week final: theory prior in [1.0, 1.20], not fitted (only ~9 historical finals)
PLAYOFF_SHRINK = 0.85  # winners-bracket slope as a share of K: 22 historical one-week playoff games, log loss .674 vs .673
PLAYOUT_SHRINK = 0.70  # losers'-bracket slope as a share of K: 30 reconstructed games, log loss .688, near the .688 best
K_PLAYOFF = K * PLAYOFF_SHRINK
K_PLAYOUT = K * PLAYOUT_SHRINK
ALPHA_HALFTIME = 0.5  # logit per net category of halftime lead in the two-week final (fit range on 10 matchups: still improving at 0.6)
TIE_EDGE = 0.012  # half the historical matchup tie rate (19/769 = 2.5%): playoff ties go to the higher seed
PLAYOFF_PERSIST = (1.0, 0.90, 0.85)  # health decay across playoff weeks W1..W3: slower than in the regular season, so a
# shut-down star is not assumed back for the finals just because the generic curve faded


def _seed(*parts):
    """Deterministic RNG seed per (season, checkpoint, model version): trail points never jitter between builds."""
    return int.from_bytes(hashlib.md5("|".join(str(p) for p in parts).encode()).digest()[:8], "little") % (2 ** 32)
# per-game mean and spread of PTS REB AST STL BLK 3PM TO over rotation players (20+ minutes), 2024-26 box scores
Z_STATS = ("0", "6", "3", "2", "1", "17", "11")
Z_MU = (14.8079, 5.3843, 3.3298, 0.9605, 0.5831, 1.6671, 1.6774)
Z_SD = (8.3953, 3.5147, 2.7922, 1.0484, 0.9199, 1.6316, 1.5099)


def core_out_shares(roster, doc, sched, season):
    """{team id: (share of core value listed Out for an injury, [their names])} from the newest official report."""
    if not roster or not doc or not doc.get("rows"):
        return {}
    players = [p for ps in roster.values() for p in ps]
    listed, _ = injuries.resolve(doc["rows"], players, sched["teams"])
    out_ids = set()
    for pid, by_day in listed.items():
        last = by_day[max(by_day)]  # his newest listing
        if last["status"] == "Out" and last["reason_cat"] in ("injury_illness", "injury_management"):
            out_ids.add(pid)
    res = {}
    for tid, ps in roster.items():
        vals = []
        for p in ps:
            m = player_means(p, season)
            v = sum(((m[k] - mu) / sd) * (-1 if k == "11" else 1) for k, mu, sd in zip(Z_STATS, Z_MU, Z_SD))
            vals.append((max(v, 0.0), p))
        core = sorted(vals, key=lambda x: -x[0])[:9]
        tot = sum(v for v, _ in core)
        gone = [(v, p) for v, p in core if p["id"] in out_ids]
        res[str(tid)] = (round(sum(v for v, _ in gone) / tot, 3) if tot else 0.0, [p["name"] for v, p in sorted(gone, key=lambda x: -x[0])])
    return res


# Win chance partway through a matchup week: logit p = ws * (K * strength gap) + wl * (category lead - 0.5), by day of the
# week. Fit on 146 matchups (2025-26, 876 matchup-days); scored on the season it was not fitted on it beat a 50/50 average
# of strength and lead by 0.559 vs 0.596 and 0.524 vs 0.590 log loss. Strength matters early, the lead takes over by midweek.
DAILY_W = {1: (0.64, 4.6), 2: (0.62, 5.0), 3: (0.32, 5.1), 4: (0.36, 5.7), 5: (0.31, 8.6), 6: (0.0, 11.3)}


def daily_win_prob(day, strength_logit, lead):
    """Home win chance after `day` scoring days of the week (1 = Monday), from the strength gap and the category lead
    (share of categories led, 0.5 = even)."""
    ws, wl = DAILY_W[min(max(day, 1), 6)]
    return float(1 / (1 + np.exp(-(ws * strength_logit + wl * (lead - 0.5)))))
SIMS = 10000
TRAIL_SIMS = 3000  # fewer runs for the weekly history points


def regular_schedule(league):
    """[(matchup period, home id, away id)] for every regular-season matchup, played or not."""
    return [(m["matchupPeriodId"], m["home"]["teamId"], m["away"]["teamId"]) for m in league["schedule"]
            if "away" in m and m.get("playoffTierType", "NONE") == "NONE"]


def places(pos):
    """Unique places for one checkpoint: teams ranked by their average finish, so the table is a real order.

    Rounding each team's own most likely place independently can give two teams the same place, which a
    final table never does. Ranking by average finish keeps every place used exactly once."""
    order = np.argsort(pos.mean(axis=0), kind="stable")
    out = np.empty(pos.shape[1], dtype=int)
    out[order] = np.arange(1, pos.shape[1] + 1)
    return [int(v) for v in out]


def rank_draws(sim_wins, h2h, games_tot, s, rng):
    """Per-draw final regular-season positions (0 = best) under the league tiebreak chain:
    win percentage, then the head-to-head mini-table among tied teams (actual plus simulated
    results), then category win share with a little noise, then a random draw. One composite
    key with well-separated scales, so a deeper tiebreak can never outweigh a shallower one."""
    n, T = sim_wins.shape
    games_per_team = games_tot.sum(axis=1)
    win_pct = sim_wins / np.maximum(games_per_team, 1.0)[None, :]
    tied = np.isclose(win_pct[:, :, None], win_pct[:, None, :], rtol=0.0, atol=1e-9)
    tied &= ~np.eye(T, dtype=bool)[None, :, :]
    mini_pct = (h2h * tied).sum(axis=2) / np.maximum((games_tot[None] * tied).sum(axis=2), 1.0)
    key = win_pct * 1e7 + mini_pct * 1e3 + s[None, :] + rng.normal(0.0, 0.01, (n, T)) + rng.random((n, T)) * 1e-5
    return np.argsort(np.argsort(-key, axis=1), axis=1)


def postseason_draws(rng, seed_teams, s_w1, s_w2, s_w3, s_fin, frozen=None, halftime=None):
    """Play out one postseason per draw and return final ranks (n, T), 1 = champion, 10 = last.

    seed_teams: (n, 10) team indices by seed. s_w1/s_w2/s_w3/s_fin: (n, T) effective strengths for
    week-1 games, week-2 games, week-3 games and the two-week final. Winners bracket: semifinals
    (1v4, 2v3) at K_PLAYOFF on week 1, the final and third-place game at GAMMA * K_PLAYOFF on the
    two-week strengths. Loser's Bracket (seeds 5-10, a team advances by LOSING; the winner of each
    game escapes): round 1 is 5v8 and 6v7 on week 1, round 2 is 9vL1 and 10vL2 on week 2, the final
    is L3vL4 on week 3, all at K_PLAYOUT; its loser finishes last. Ranks 5-6 go to the round-1
    escapees by seed, 7-8 to the round-2 escapees by seed, 9 to the losers'-final winner.
    frozen: actual results to lock in ({'semi_w', 'semi_l', 'lb_l1', 'lb_l2', 'lb_l3', 'lb_l4'} as
    team-index arrays). halftime: {'a', 'b', 'delta'} prices the final off its week-2 state
    (one-week slope plus ALPHA_HALFTIME per net category of a's lead) instead of a fresh draw."""
    seed_teams = np.asarray(seed_teams, dtype=int)[:, :10]
    n, T = s_w1.shape
    rows = np.arange(n)
    seed_of = np.empty((n, T), dtype=int)
    seed_of[rows[:, None], seed_teams] = np.arange(1, 11)[None, :]

    def _play(team_a, team_b, strength, slope):
        logit = slope * (strength[rows, team_a] - strength[rows, team_b])
        p_a = 1.0 / (1.0 + np.exp(-np.clip(logit, -40.0, 40.0)))
        p_a = np.clip(p_a + TIE_EDGE * np.sign(seed_of[rows, team_b] - seed_of[rows, team_a]), 0.001, 0.999)
        a_wins = rng.random(n) < p_a
        return np.where(a_wins, team_a, team_b), np.where(a_wins, team_b, team_a)

    s1, s2, s3, s4, s5, s6, s7, s8, s9, s10 = (seed_teams[:, k] for k in range(10))
    if frozen is not None and frozen.get("semi_w") is not None:
        semi_w = np.asarray(frozen["semi_w"], dtype=int)
        semi_wa, semi_wb = semi_w[:, 0], semi_w[:, 1]
        if frozen.get("semi_l") is not None:
            semi_l = np.asarray(frozen["semi_l"], dtype=int)
            semi_la, semi_lb = semi_l[:, 0], semi_l[:, 1]
        else:
            semi_la = np.where(semi_wa == s1, s4, s1)
            semi_lb = np.where(semi_wb == s2, s3, s2)
    else:
        semi_wa, semi_la = _play(s1, s4, s_w1, K_PLAYOFF)
        semi_wb, semi_lb = _play(s2, s3, s_w1, K_PLAYOFF)

    if halftime is not None:
        ht_a = np.asarray(halftime["a"], dtype=int)
        ht_b = np.asarray(halftime["b"], dtype=int)
        logit = K_PLAYOFF * (s_w3[rows, ht_a] - s_w3[rows, ht_b]) + ALPHA_HALFTIME * np.asarray(halftime["delta"], dtype=float)
        p_a = 1.0 / (1.0 + np.exp(-np.clip(logit, -40.0, 40.0)))
        p_a = np.clip(p_a + TIE_EDGE * np.sign(seed_of[rows, ht_b] - seed_of[rows, ht_a]), 0.001, 0.999)
        a_wins = rng.random(n) < p_a
        champ, runner_up = np.where(a_wins, ht_a, ht_b), np.where(a_wins, ht_b, ht_a)
    else:
        champ, runner_up = _play(semi_wa, semi_wb, s_fin, GAMMA * K_PLAYOFF)
    third, fourth = _play(semi_la, semi_lb, s_fin, GAMMA * K_PLAYOFF)

    if frozen is not None and frozen.get("lb_l1") is not None:
        lb_l1 = np.asarray(frozen["lb_l1"], dtype=int)
        esc1_a = np.where(lb_l1 == s5, s8, s5)
    else:
        esc1_a, lb_l1 = _play(s5, s8, s_w1, K_PLAYOUT)
    if frozen is not None and frozen.get("lb_l2") is not None:
        lb_l2 = np.asarray(frozen["lb_l2"], dtype=int)
        esc1_b = np.where(lb_l2 == s6, s7, s6)
    else:
        esc1_b, lb_l2 = _play(s6, s7, s_w1, K_PLAYOUT)
    if frozen is not None and frozen.get("lb_l3") is not None:
        lb_l3 = np.asarray(frozen["lb_l3"], dtype=int)
        esc2_a = np.where(lb_l3 == s9, lb_l1, s9)
    else:
        esc2_a, lb_l3 = _play(s9, lb_l1, s_w2, K_PLAYOUT)
    if frozen is not None and frozen.get("lb_l4") is not None:
        lb_l4 = np.asarray(frozen["lb_l4"], dtype=int)
        esc2_b = np.where(lb_l4 == s10, lb_l2, s10)
    else:
        esc2_b, lb_l4 = _play(s10, lb_l2, s_w2, K_PLAYOUT)
    rank9, rank10 = _play(lb_l3, lb_l4, s_w3, K_PLAYOUT)

    esc1_better = seed_of[rows, esc1_a] < seed_of[rows, esc1_b]
    rank5, rank6 = np.where(esc1_better, esc1_a, esc1_b), np.where(esc1_better, esc1_b, esc1_a)
    esc2_better = seed_of[rows, esc2_a] < seed_of[rows, esc2_b]
    rank7, rank8 = np.where(esc2_better, esc2_a, esc2_b), np.where(esc2_better, esc2_b, esc2_a)

    final_rank = np.empty((n, T), dtype=int)
    for rank, team in ((1, champ), (2, runner_up), (3, third), (4, fourth), (5, rank5), (6, rank6),
                       (7, rank7), (8, rank8), (9, rank9), (10, rank10)):
        final_rank[rows, team] = rank
    return final_rank


def week_totals_from_days(days, sp0, sp1, tids):
    """({team id: {stat id: total}}, ok) summing the days files over scoring periods sp0..sp1.

    Only players in active slots who played count, the same accounting the live build uses.
    ok is False only when data is absent (no days, a missing period, a missing team); a team
    that benched everyone legitimately totals zero and is not a failure."""
    if days is None:
        return {}, False
    totals = {t: {} for t in tids}
    for sp in range(sp0, sp1 + 1):
        day = days.get(sp)
        if day is None:
            return {}, False
        for t in tids:
            rows = day.get(str(t))
            if rows is None:
                return {}, False
            acc = totals[t]
            for row in rows:
                if row[3] not in ACTIVE_SLOTS or not row[4] or row[5] is None:
                    continue
                for stat_id, val in row[5].items():
                    sid = int(stat_id)
                    acc[sid] = acc.get(sid, 0) + val
    return totals, True


def virtual_winner(tot_a, tot_b, seed_a, seed_b, cids):
    """(a_won, cats_a, cats_b) for a virtual 9-cat matchup between two weekly totals dicts.
    More categories wins; a category tie goes to the higher seed (the league tiebreak)."""
    cats_a = cats_b = 0
    for c in cids:
        va = pct_value(tot_a, c) if c in RATIO else tot_a.get(c)
        vb = pct_value(tot_b, c) if c in RATIO else tot_b.get(c)
        res = cat_result(va, vb, c)
        if res > 0:
            cats_a += 1
        elif res < 0:
            cats_b += 1
    return (cats_a > cats_b if cats_a != cats_b else seed_a < seed_b), cats_a, cats_b


def playoff_structure(league):
    """The postseason shape the refit models, or None when the league's differs:
    4 playoff teams, semifinals in the matchup period after the regular season, the final in
    the next one (its round length comes from the league settings)."""
    ss = league["settings"]["scheduleSettings"]
    if ss.get("playoffTeamCount") != 4:
        return None
    reg = ss["matchupPeriodCount"]
    by_round = ss.get("playoffMatchupPeriodLengthByRound") or {}
    return {"reg": reg, "semi_mp": reg + 1, "final_mp": reg + 2,
            "final_weeks": int(by_round.get("2", 1))}


def _rows_totals(rows, mp, tids):
    """{team id: category totals} from the ESPN rows of one matchup period (any tier)."""
    tot = {}
    for r in rows:
        if r["mp"] == mp:
            tot[r["home"]] = {int(k): v for k, v in r["hs"].items()}
            tot[r["away"]] = {int(k): v for k, v in r["as"].items()}
    return tot if all(t in tot for t in tids) else {}


def _playoff_weeks(season, rows, structure):
    """(W1, W2, W3) scoring-period ranges: W1 is the semifinal week, W2 and W3 the two
    calendar weeks that follow it (the final's two halves when the final runs two weeks)."""
    semi = [r for r in rows if r["mp"] == structure["semi_mp"]]
    if not semi:
        return None
    span = (min(r["sp0"] for r in semi), max(r["sp1"] for r in semi))
    weeks = calendar_weeks(season)
    wi = next((i for i, w in enumerate(weeks) if w[0] <= span[0] <= w[1]), None)
    if wi is None or wi + 2 >= len(weeks):
        return None
    return weeks[wi], weeks[wi + 1], weeks[wi + 2]


def _losers_rounds(seeds, w1_tot, w2_tot, w3_tot, cids):
    """Resolve the Loser's Bracket from weekly totals. seeds: {seed: team id}. Each round's
    loser advances; returns the advancing losers and the final's loser (last place)."""
    def loser(a, b, tot):
        won, _, _ = virtual_winner(tot[a], tot[b], next(s for s, t in seeds.items() if t == a),
                                   next(s for s, t in seeds.items() if t == b), cids)
        return b if won else a
    out = {}
    if w1_tot:
        out["lb_l1"] = loser(seeds[5], seeds[8], w1_tot)
        out["lb_l2"] = loser(seeds[6], seeds[7], w1_tot)
    if w2_tot and "lb_l1" in out:
        out["lb_l3"] = loser(seeds[9], out["lb_l1"], w2_tot)
        out["lb_l4"] = loser(seeds[10], out["lb_l2"], w2_tot)
    if w3_tot and "lb_l3" in out:
        out["last"] = loser(out["lb_l3"], out["lb_l4"], w3_tot)
        out["lb_final_w"] = out["lb_l4"] if out["last"] == out["lb_l3"] else out["lb_l3"]
    return out


def resolve_actual_postseason(season, league, rows, days):
    """The deterministic postseason of a finished season, resolved from actual results:
    ESPN's winners bracket plus the Loser's Bracket virtually scored from weekly category
    totals (never ESPN's consolation ladder or its final ranks, a different competition).
    Returns {'ok': False, 'reason': ...} when the shape or the data cannot support it."""
    structure = playoff_structure(league)
    teams = league["teams"]
    if structure is None or len(teams) != 10:
        return {"ok": False, "reason": "structure"}
    seeds = {}
    for t in teams:
        if t.get("playoffSeed"):
            seeds[t["playoffSeed"]] = t["id"]
    if sorted(seeds) != list(range(1, 11)):
        return {"ok": False, "reason": "seeds"}
    cids = cat_ids(league["settings"])
    tids = [t["id"] for t in teams]
    wb = [r for r in rows if r["tier"] == "WINNERS_BRACKET"]
    semi = {r["home"]: r for r in wb if r["mp"] == structure["semi_mp"]}
    final = [r for r in wb if r["mp"] == structure["final_mp"]]
    if len(semi) != 2 or len(final) != 1 or final[0]["winner"] is None:
        return {"ok": False, "reason": "winners bracket incomplete"}
    semi_rows = [r for r in wb if r["mp"] == structure["semi_mp"]]
    semi_w, semi_l = [], []
    for a_seed, b_seed in ((1, 4), (2, 3)):
        row = next((r for r in semi_rows if {r["home"], r["away"]} == {seeds[a_seed], seeds[b_seed]}), None)
        if row is None or row["winner"] is None:
            return {"ok": False, "reason": "semifinal missing"}
        semi_w.append(row["winner"])
        semi_l.append(row["away"] if row["winner"] == row["home"] else row["home"])
    third_row = next((r for r in rows if r["tier"] == "WINNERS_CONSOLATION_LADDER" and r["mp"] == structure["final_mp"]), None)
    weeks = _playoff_weeks(season, rows, structure)
    if weeks is None:
        return {"ok": False, "reason": "weeks"}
    w1_tot = _rows_totals(rows, structure["semi_mp"], tids)
    w2_tot, ok2 = week_totals_from_days(days, weeks[1][0], weeks[1][1], tids)
    w3_tot, ok3 = week_totals_from_days(days, weeks[2][0], weeks[2][1], tids)
    if not w1_tot or not ok2 or not ok3:
        return {"ok": False, "reason": "weekly totals missing"}
    lb = _losers_rounds(seeds, w1_tot, w2_tot, w3_tot, cids)
    if "last" not in lb:
        return {"ok": False, "reason": "losers bracket incomplete"}
    champ = final[0]["winner"]
    runner = final[0]["away"] if champ == final[0]["home"] else final[0]["home"]
    ranks = {champ: 1, runner: 2, lb["last"]: 10, lb["lb_final_w"]: 9}
    if third_row is not None and third_row["winner"] is not None:
        ranks[third_row["winner"]] = 3
        ranks[third_row["away"] if third_row["winner"] == third_row["home"] else third_row["home"]] = 4
    else:  # no third-place game on record: the semifinal losers take 3 and 4 by seed
        for team, rank in zip(sorted(semi_l, key=lambda t: next(s for s, x in seeds.items() if x == t)), (3, 4)):
            ranks[team] = rank
    esc1 = sorted((t for t in (seeds[5], seeds[6], seeds[7], seeds[8]) if t not in (lb["lb_l1"], lb["lb_l2"])),
                  key=lambda t: next(s for s, x in seeds.items() if x == t))
    esc2 = sorted((t for t in (seeds[9], seeds[10], lb["lb_l1"], lb["lb_l2"]) if t not in (lb["lb_l3"], lb["lb_l4"])),
                  key=lambda t: next(s for s, x in seeds.items() if x == t))
    for team, rank in zip(esc1, (5, 6)):
        ranks[team] = rank
    for team, rank in zip(esc2, (7, 8)):
        ranks[team] = rank
    return {"ok": True, "seeds": seeds, "champion": champ, "last": lb["last"], "final_ranks": ranks,
            "semi_w": semi_w, "semi_l": semi_l, "lb": lb}


def playoff_progress(season, league, rows, days, data_complete):
    """Live postseason state for an unfinished season whose regular season is over: the two
    bracket state machines (winners: REG/SEMI_W1/FINAL_W2/FINAL_W3/DONE; losers: REG/R1_W1/
    R2_W2/FINAL_W3/DONE, advancing by calendar week), the actual seeds, the frozen results of
    finished rounds and the final's halftime state. None while the regular season runs."""
    structure = playoff_structure(league)
    if structure is None or data_complete:
        return None
    teams = league["teams"]
    if len(teams) != 10:
        return None
    reg_rows = [r for r in rows if r["regular"]]
    if len({r["mp"] for r in reg_rows}) < structure["reg"] or any(r["live"] for r in reg_rows):
        return None
    seeds = {}
    for t in teams:
        if t.get("playoffSeed"):
            seeds[t["playoffSeed"]] = t["id"]
    if sorted(seeds) != list(range(1, 11)):
        return None
    status = league.get("status", {})
    cur_mp = status.get("currentMatchupPeriod") or 0
    latest_sp = status.get("latestScoringPeriod") or 0
    weeks = _playoff_weeks(season, rows, structure)
    if weeks is None:
        return None
    cids = cat_ids(league["settings"])
    tids = [t["id"] for t in teams]
    semi_rows = [r for r in rows if r["tier"] == "WINNERS_BRACKET" and r["mp"] == structure["semi_mp"]]
    semis_done = len(semi_rows) == 2 and all(r["winner"] is not None for r in semi_rows) and cur_mp > structure["semi_mp"]
    w2_done = latest_sp > weeks[1][1]
    w3_done = latest_sp > weeks[2][1]
    final_rows = [r for r in rows if r["tier"] == "WINNERS_BRACKET" and r["mp"] == structure["final_mp"]]
    final_done = bool(final_rows) and final_rows[0]["winner"] is not None and cur_mp > structure["final_mp"]
    out = {"seeds": seeds, "stage": 0, "semi_w": None, "semi_l": None, "lb": {}, "halftime": None,
           "winners_state": "SEMI_W1", "losers_state": "R1_W1"}
    if semis_done:
        semi_w, semi_l = [], []
        for a_seed, b_seed in ((1, 4), (2, 3)):
            row = next(r for r in semi_rows if {r["home"], r["away"]} == {seeds[a_seed], seeds[b_seed]})
            semi_w.append(row["winner"])
            semi_l.append(row["away"] if row["winner"] == row["home"] else row["home"])
        out["semi_w"], out["semi_l"] = semi_w, semi_l
        out["stage"] = 1
        out["winners_state"] = "FINAL_W2"
        out["losers_state"] = "R2_W2"
        w1_tot = _rows_totals(rows, structure["semi_mp"], tids)
        if w1_tot:
            lb = _losers_rounds(seeds, w1_tot, None, None, cids)
            out["lb"] = {k: lb[k] for k in ("lb_l1", "lb_l2") if k in lb}
    if out["stage"] == 1 and w2_done:
        out["stage"] = 2
        out["winners_state"] = "FINAL_W3"
        out["losers_state"] = "FINAL_W3"
        w2_tot, ok2 = week_totals_from_days(days, weeks[1][0], weeks[1][1], tids)
        if ok2 and "lb_l1" in out["lb"]:
            # resolve round 2 directly from the frozen round-1 losers
            def loser(a, b, tot):
                won, _, _ = virtual_winner(tot[a], tot[b], next(s for s, t in seeds.items() if t == a),
                                           next(s for s, t in seeds.items() if t == b), cids)
                return b if won else a
            out["lb"]["lb_l3"] = loser(seeds[9], out["lb"]["lb_l1"], w2_tot)
            out["lb"]["lb_l4"] = loser(seeds[10], out["lb"]["lb_l2"], w2_tot)
            if out["semi_w"]:
                a, b = out["semi_w"]
                _, ca, cb = virtual_winner(w2_tot[a], w2_tot[b], next(s for s, t in seeds.items() if t == a),
                                           next(s for s, t in seeds.items() if t == b), cids)
                out["halftime"] = {"a": a, "b": b, "delta": ca - cb}
    if final_done and w3_done:
        out["stage"] = 3
        out["winners_state"] = "DONE"
        out["losers_state"] = "DONE"
    return out


def build_season(season, data, rows, teams, league, prior_by_owner, live, days=None, health=None, cache_path=None):
    sched = regular_schedule(league)
    tids = sorted(teams)
    idx = {t: i for i, t in enumerate(tids)}
    T = len(tids)
    live_mp = next((r["mp"] for r in rows if r["regular"] and r["live"]), None)
    live_p = None
    if live and live.get("active") and season == CURRENT and live_mp:
        live_p = {(live_mp, m["home"]): m["p_home_win"] + m["p_tie"] / 2 for m in live["matchups"] if not m.get("hidden")}  # hidden matchups fall back to the strength model
    live_rows = [r for r in rows if r["regular"] and r["live"]]
    live_done = bool(live_rows and (
        (live and live.get("active") and live.get("games_left") == 0) or
        (league.get("status", {}).get("latestScoringPeriod", 0) > max(r["sp1"] for r in live_rows))
    ))
    done = [r for r in rows if r["regular"] and (not r["live"] or live_done)]
    completed = sorted({r["mp"] for r in done})
    prior = {t: 0.5 * 0.5 + 0.5 * prior_by_owner.get(teams[t]["owner"], 0.5) for t in tids}
    games_tot = np.zeros((T, T))
    for mp, h, a in sched:  # every scheduled meeting, played or not: the tiebreak denominators
        games_tot[idx[h], idx[a]] += 1
        games_tot[idx[a], idx[h]] += 1

    out_share = np.array([(health or {}).get(str(t), (0.0, []))[0] for t in tids])

    def simulate(upto, live_p=None, n=SIMS, use_health=False, rng=None):
        rng = rng if rng is not None else np.random.default_rng(11)
        wins = np.zeros(T)
        ties = np.zeros(T)
        cw, cn = np.zeros(T), np.zeros(T)
        gp = np.zeros(T)
        h2h0 = np.zeros((T, T))  # actual head-to-head wins (0.5 each for a tie), the mini-table base
        for r in done:
            if r["mp"] > upto:
                continue
            h, a = idx[r["home"]], idx[r["away"]]
            gp[h] += 1; gp[a] += 1
            if r["hw"] > r["aw"]:
                wins[h] += 1; h2h0[h, a] += 1
            elif r["hw"] < r["aw"]:
                wins[a] += 1; h2h0[a, h] += 1
            else:
                wins[h] += 0.5; wins[a] += 0.5; ties[h] += 1; ties[a] += 1
                h2h0[h, a] += 0.5; h2h0[a, h] += 0.5
            for t, w, l in ((h, r["hw"], r["aw"]), (a, r["aw"], r["hw"])):
                cw[t] += w + 0.5 * r["t"]; cn[t] += w + l + r["t"]
        pri = np.array([prior[t] for t in tids])
        s = (cw + PRIOR_CATS * pri) / (cn + PRIOR_CATS)
        # strength is uncertain: every draw plays the rest of the season (and the postseason) with
        # true strengths drawn around the estimate, even when no regular-season games remain
        true_s = STRENGTH_SD_MULT * np.sqrt(0.25 / (cn + PRIOR_CATS)) * rng.standard_normal((n, T))
        left = [(mp, h, a) for mp, h, a in sched if mp > upto]
        left_n = np.zeros(T)
        h2h = np.tile(h2h0, (n, 1, 1))
        if left:
            H = np.zeros((len(left), T)); A = np.zeros((len(left), T)); ph = np.zeros((n, len(left)))
            for j, (mp, h, a) in enumerate(left):
                H[j, idx[h]] = 1; A[j, idx[a]] = 1
                se = s
                if use_health and out_share.any():  # teams missing core players are weaker than their results so far, fading by week
                    se = s - KAPPA * HEALTH_PERSIST[min(mp - upto, len(HEALTH_PERSIST)) - 1] * out_share
                ph[:, j] = 1 / (1 + np.exp(-K * (se[idx[h]] - se[idx[a]] + true_s[:, idx[h]] - true_s[:, idx[a]])))
                if live_p and (mp, h) in live_p:
                    ph[:, j] = live_p[(mp, h)]
            home_wins = rng.random((n, len(left))) < ph
            sim_wins = wins + home_wins @ H + (~home_wins) @ A
            left_n = H.sum(0) + A.sum(0)
            hw = home_wins.astype(float)
            for j, (mp, h, a) in enumerate(left):
                h2h[:, idx[h], idx[a]] += hw[:, j]
                h2h[:, idx[a], idx[h]] += 1.0 - hw[:, j]
        else:
            sim_wins = np.tile(wins, (n, 1))
        pos = rank_draws(sim_wins, h2h, games_tot, s, rng)  # 0 = best, league tiebreak chain
        return {"wins": wins, "ties": ties, "gp": gp, "s": s, "left": left_n, "sim_wins": sim_wins,
                "pos": pos, "seed_teams": np.argsort(pos, axis=1), "s_draw": s[None, :] + true_s}

    upto_now = max(completed) if completed else 0
    now = simulate(upto_now, live_p, use_health=season == CURRENT,
                   rng=np.random.default_rng(_seed(season, "now", upto_now, MODEL_VERSION)))
    # weekly trail: chances across prediction market models after the start and after each checkpoint
    trail = {t: [] for t in tids}  # odds of last (backward compat)
    trail_title = {t: [] for t in tids}  # title odds (postseason refit: winning the bracket)
    trail_playoffs = {t: [] for t in tids}  # top 4 playoff odds
    trail_bottom3 = {t: [] for t in tids}  # bottom 3 danger odds
    expect = {t: [] for t in tids}  # projected place after each checkpoint: a whole place, unique per team (1 = best)
    labels = []

    # ---- postseason stage for the headline numbers and the trail's later points
    structure = playoff_structure(league)
    post_ok = structure is not None and T == 10
    cids = [c["id"] for c in data["cats"]]

    def run_post(res, key, health_base=None, frozen=None, halftime=None, seed_teams=None):
        """Final-rank draws (n, T) for one checkpoint or live state: each draw's seeds and drawn
        strengths play out the postseason. health_base scales today's injury picture into the
        playoff weeks (its survival to the end of the regular season; None = no adjustment)."""
        sd = res["s_draw"]
        if health_base is not None and out_share.any():
            def adj(r):
                return sd - (KAPPA * health_base * PLAYOFF_PERSIST[r] * out_share)[None, :]
            s_w1, s_w2, s_w3 = adj(0), adj(1), adj(2)
            s_fin = sd - (KAPPA * health_base * 0.5 * (PLAYOFF_PERSIST[1] + PLAYOFF_PERSIST[2]) * out_share)[None, :]
        else:
            s_w1 = s_w2 = s_w3 = s_fin = sd
        return postseason_draws(np.random.default_rng(_seed(season, "post", key, MODEL_VERSION)),
                                seed_teams if seed_teams is not None else res["seed_teams"],
                                s_w1, s_w2, s_w3, s_fin, frozen=frozen, halftime=halftime)

    def point_values(pos, final_rank):
        """One trail point per team: [last, title, playoffs, bottom3, projected place]. Title and
        last come from the postseason draws of the same simulation, so a point never mixes models;
        without a postseason (unsupported shape) they fall back to the regular-season extremes."""
        exp = places(pos)
        vals = {}
        for t in tids:
            i = idx[t]
            title = float((final_rank[:, i] == 1).mean()) if final_rank is not None else float((pos[:, i] == 0).mean())
            last = float((final_rank[:, i] == 10).mean()) if final_rank is not None else float((pos[:, i] == T - 1).mean())
            vals[t] = [round(last, 4), round(title, 4), round(float((pos[:, i] < 4).mean()), 4),
                       round(float((pos[:, i] >= T - 3).mean()), 4), exp[i]]
        return vals

    def append_point(vals):
        for t in tids:
            last, title, po, b3, exp = vals[t]
            trail[t].append(last)
            trail_title[t].append(title)
            trail_playoffs[t].append(po)
            trail_bottom3[t].append(b3)
            expect[t].append(exp)

    reg_complete = post_ok and len({r["mp"] for r in rows if r["regular"]}) >= structure["reg"] \
        and not any(r["live"] for r in rows if r["regular"])
    resolved = resolve_actual_postseason(season, league, rows, days) if reg_complete else None
    if resolved is not None and not resolved["ok"]:
        resolved = None
    progress = playoff_progress(season, league, rows, days, data["complete"]) if post_ok and resolved is None else None

    def stage_final(stage, prog, key):
        """Final-rank draws with the actual seeds locked and every round up to `stage` frozen:
        stage 0 = pre-playoffs, 1 = week 1 played, 2 = week 2 played (halftime-priced final)."""
        n = now["s_draw"].shape[0]
        seed_arr = np.tile(np.array([[idx[prog["seeds"][s]] for s in range(1, 11)]]), (n, 1))
        frozen = halftime = None
        if stage >= 1:
            frozen = {"semi_w": np.tile(np.array([[idx[prog["semi_w"][0]], idx[prog["semi_w"][1]]]]), (n, 1)),
                      "semi_l": np.tile(np.array([[idx[prog["semi_l"][0]], idx[prog["semi_l"][1]]]]), (n, 1)),
                      "lb_l1": np.full(n, idx[prog["lb"]["lb_l1"]]), "lb_l2": np.full(n, idx[prog["lb"]["lb_l2"]])}
        if stage >= 2:
            frozen["lb_l3"] = np.full(n, idx[prog["lb"]["lb_l3"]])
            frozen["lb_l4"] = np.full(n, idx[prog["lb"]["lb_l4"]])
            if prog.get("halftime"):
                halftime = {"a": np.full(n, idx[prog["halftime"]["a"]]), "b": np.full(n, idx[prog["halftime"]["b"]]),
                            "delta": np.full(n, float(prog["halftime"]["delta"]))}
        return run_post(now, key, health_base=1.0 if season == CURRENT else None,
                        frozen=frozen, halftime=halftime, seed_teams=seed_arr)

    now_final = None  # (n, T) final-rank draws behind the headline numbers
    now_det = None  # deterministic final ranks {team id: rank} once the postseason is finished
    if post_ok:
        if resolved is not None:
            now_det = resolved["final_ranks"]
        elif progress is not None:
            now_final = stage_final(progress["stage"], progress, "now")
        else:
            reg_left = len({mp for mp, _, _ in sched if mp > upto_now})
            now_final = run_post(now, "now", health_base=HEALTH_PERSIST[min(reg_left + 1, len(HEALTH_PERSIST)) - 1])
    if now_final is not None:  # build invariants: exactly one champion and one last place per draw
        assert abs(float((now_final == 1).mean(axis=0).sum()) - 1) < 1e-6
        assert abs(float((now_final == 10).mean(axis=0).sum()) - 1) < 1e-6
        assert bool(((now_final >= 1) & (now_final <= 10)).all())
        if progress is not None and progress["stage"] >= 1:  # semifinal losers are out of the title
            for tid_ in progress["semi_l"]:
                assert float((now_final[:, idx[tid_]] == 1).mean()) == 0.0
        if progress is not None and progress["stage"] == 2:  # only the two losers' finalists can finish last
            p_last_arr = (now_final == 10).mean(axis=0)
            assert int((p_last_arr > 0).sum()) == 2 and abs(float(p_last_arr.sum()) - 1) < 1e-6

    # Completed weekly checkpoints are frozen history: cache them keyed by (season, week, model
    # version, hash of the point-in-time inputs) so the 5-minute builds only simulate the live
    # checkpoint. A checkpoint's sim already reads only data up to its own week; the hash makes a
    # retroactive data correction invalidate exactly the points it touches.
    cache = {"version": MODEL_VERSION, "points": {}}
    if cache_path is not None and Path(cache_path).exists():
        try:
            loaded = json.loads(Path(cache_path).read_text(encoding="utf-8"))
            if loaded.get("version") == MODEL_VERSION:
                cache = loaded
        except Exception:
            pass

    def checkpoint_hash(w):
        payload = {"model": MODEL_VERSION, "slopes": [K, K_PLAYOFF, K_PLAYOUT, GAMMA, ALPHA_HALFTIME],
                   "season": season, "w": w,
                   "rows": [[r["mp"], r["home"], r["away"], r["hw"], r["aw"], r["t"]] for r in done if r["mp"] <= w],
                   "sched": sched, "prior": [round(prior[t], 6) for t in tids]}
        return hashlib.md5(json.dumps(payload, sort_keys=True).encode()).hexdigest()

    cache_dirty = False
    for w in [0] + completed:
        hit = cache["points"].get(str(w)) if cache_path is not None else None
        if hit is not None and hit.get("hash") == checkpoint_hash(w):
            append_point({int(t): v for t, v in hit["vals"].items()})
        else:
            res = simulate(w, None, TRAIL_SIMS, rng=np.random.default_rng(_seed(season, "wk", w, MODEL_VERSION)))
            vals = point_values(res["pos"], run_post(res, f"wk{w}") if post_ok else None)
            append_point(vals)
            if cache_path is not None:
                cache["points"][str(w)] = {"hash": checkpoint_hash(w),
                                           "vals": {str(t): v for t, v in vals.items()}}
                cache_dirty = True
        labels.append(w)
    if cache_dirty and cache_path is not None:
        try:
            Path(cache_path).write_text(json.dumps(cache), encoding="utf-8")
        except Exception:
            pass
    daily_by_home = {}  # per live matchup: win chance on each day of the week (the Scoreboard's rolling chart)
    if live_mp is not None:  # live week exists; its odds may be empty while hidden, the strength model then stands in
        # one point per scoring day of the live week, then the live odds on the last day (matches the Scoreboard)
        live_rows = [r for r in rows if r["regular"] and r["live"]]
        STATS = [0, 1, 2, 3, 6, 11, 13, 14, 15, 16, 17]
        cids = [c["id"] for c in data["cats"]]
        cw, cn = {}, {}
        for r in done:
            if r["mp"] >= live_mp: continue
            for t, w, l in ((r["home"], r["hw"], r["aw"]), (r["away"], r["aw"], r["hw"])):
                cw[t] = cw.get(t, 0) + w + 0.5 * r["t"]; cn[t] = cn.get(t, 0) + w + l + r["t"]
        strength = {t: (cw.get(t, 0) + 13.5) / (cn.get(t, 0) + 27) for t in tids}
        def partial(t, sp0, d):
            tot = dict.fromkeys(STATS, 0.0)
            for sp in range(sp0, d + 1):
                for row in (days or {}).get(sp, {}).get(str(t), []):
                    if row[3] in ACTIVE_SLOTS and row[4] and row[5]:
                        for k in STATS: tot[k] += row[5][str(k)]
            return {k: tot[k] for k in STATS}
        if days and live_rows:
            daily_by_home = {r["home"]: [] for r in live_rows}
            sp0 = min(r["sp0"] for r in live_rows)
            last_day = min(max(days), max(r["sp1"] for r in live_rows))
            for d in range(sp0, last_day):
                probs = {}
                for r in live_rows:
                    h, a = r["home"], r["away"]
                    th, ta = partial(h, sp0, d), partial(a, sp0, d)
                    res_cats = [cat_result(pct_value(th, c) if c in RATIO else th[c], pct_value(ta, c) if c in RATIO else ta[c], c) for c in cids]
                    lead = (sum(1 for v in res_cats if v == 1) - sum(1 for v in res_cats if v == -1) + len(cids)) / (2 * len(cids))
                    probs[(r["mp"], h)] = daily_win_prob(d - sp0 + 1, K * (strength[h] - strength[a]), lead)
                for r in live_rows:
                    daily_by_home[r["home"]].append(round(probs[(r["mp"], r["home"])], 4))
                day_now = simulate(live_mp - 1, probs, TRAIL_SIMS,
                                   rng=np.random.default_rng(_seed(season, "day", d, MODEL_VERSION)))
                append_point(point_values(day_now["pos"], run_post(day_now, f"day{d}") if post_ok else None))
                labels.append(f"d{d}")
        append_point(point_values(now["pos"], now_final))
        labels.append(f"d{max(days)}" if days else "live")

    # postseason trail checkpoints, appended once the regular season ends: pre-playoffs (p0),
    # after playoff week 1 (p1), after week 2 (p2), and the resolved final (pf). The current
    # stage's point reuses the headline sim's stream, so the trail ends exactly on the headline.
    if post_ok and (progress is not None or resolved is not None):
        prog = progress
        if resolved is not None:
            prog = {"seeds": resolved["seeds"], "semi_w": resolved["semi_w"], "semi_l": resolved["semi_l"],
                    "lb": resolved["lb"], "stage": 3, "halftime": None}
            weeks = _playoff_weeks(season, rows, structure)
            if weeks:  # the finished final's halftime state, for the p2 point
                w2_tot, ok2 = week_totals_from_days(days, weeks[1][0], weeks[1][1], tids)
                if ok2:
                    a, b = resolved["semi_w"]
                    inv = {t: s for s, t in resolved["seeds"].items()}
                    _, ca, cb = virtual_winner(w2_tot[a], w2_tot[b], inv[a], inv[b], cids)
                    prog["halftime"] = {"a": a, "b": b, "delta": ca - cb}
        cur_stage = prog["stage"]
        inv_seeds = {t: s for s, t in prog["seeds"].items()}

        def stage_point(stage, key):
            fr = stage_final(stage, prog, key)
            return {t: [round(float((fr[:, idx[t]] == 10).mean()), 4), round(float((fr[:, idx[t]] == 1).mean()), 4),
                        1.0 if inv_seeds[t] <= 4 else 0.0, 1.0 if inv_seeds[t] >= T - 2 else 0.0, inv_seeds[t]]
                    for t in tids}

        for stg, lab in ((0, "p0"), (1, "p1"), (2, "p2")):
            if stg < cur_stage or (stg == cur_stage and resolved is None):
                append_point(stage_point(stg, "now" if stg == cur_stage else f"p{stg}"))
                labels.append(lab)
        if resolved is not None:
            det = resolved["final_ranks"]
            append_point({t: [1.0 if det[t] == 10 else 0.0, 1.0 if det[t] == 1 else 0.0,
                              1.0 if inv_seeds[t] <= 4 else 0.0, 1.0 if inv_seeds[t] >= T - 2 else 0.0,
                              inv_seeds[t]] for t in tids})
            labels.append("pf")

    seed_of = {s["id"]: s["seed"] for s in data["standings"]}
    out = []
    for t in tids:
        i = idx[t]
        reg_ranks = now["pos"][:, i] + 1  # regular-season finish draws
        if now_det is not None:
            fin_ranks = np.array([now_det[t]])
        elif now_final is not None:
            fin_ranks = now_final[:, i]
        else:
            fin_ranks = reg_ranks
        if data["complete"] and now_det is None and now_final is None:  # a finished season has a real order
            reg_ranks = np.full(1, seed_of[t])
            fin_ranks = reg_ranks
        gp = int(now["gp"][i])
        w, ti = int(round(now["wins"][i] - 0.5 * now["ties"][i])), int(round(now["ties"][i]))
        l = gp - w - ti
        p_title = float((fin_ranks == 1).mean())
        p_last = float((fin_ranks == T).mean())
        p_playoffs = float((reg_ranks <= 4).mean())
        out.append({
            "id": t, "name": teams[t]["name"], "owner": teams[t]["owner_name"],
            "record": [w, l, ti],
            "games_left": int(now["left"][i]) if now["left"][i] else 0,
            "proj_wins": round(float(now["sim_wins"][:, i].mean()), 1),
            "p_title": round(p_title, 4),  # winning the winners bracket (postseason refit)
            "p_playoffs": round(p_playoffs, 4),
            "p_bottom3": round(float((reg_ranks > T - 3).mean()), 4),
            "p_last": round(p_last, 4),  # losing the Loser's Bracket Final (Puzzle Me)
            "p_reg_1st": round(float((reg_ranks == 1).mean()), 4),  # the old p_title, honestly named
            "p_reg_last": round(float((reg_ranks == T).mean()), 4),  # the old p_last, honestly named
            "p_title_if_in": round(p_title / p_playoffs, 4) if p_playoffs >= 0.05 else None,
            "p_910": round(float((reg_ranks >= T - 1).mean()), 4),  # P(finish 9th or 10th in the regular season)
            "p_last_if_out": round(p_last / (1 - p_playoffs), 4) if (1 - p_playoffs) >= 0.05 else None,
            "buckets": {"title": round(p_title, 4),
                        "playoffs": round(float(((fin_ranks >= 2) & (fin_ranks <= 4)).mean()), 4),
                        "safe": round(float(((fin_ranks >= 5) & (fin_ranks <= T - 1)).mean()), 4),
                        "last": round(p_last, 4)},
            "final_finish": [round(float((fin_ranks == r).mean()), 4) for r in range(1, T + 1)],  # chance of each final place
            "rank_p10": int(np.percentile(fin_ranks, 10)), "rank_med": int(np.median(fin_ranks)), "rank_p90": int(np.percentile(fin_ranks, 90)),
            "strength": round(float(now["s"][i]), 3),
            "out_share": (health or {}).get(str(t), (0.0, []))[0], "out_names": (health or {}).get(str(t), (0.0, []))[1],
            "trail": trail[t],
            "trail_last": trail[t],
            "trail_title": trail_title[t],
            "trail_playoffs": trail_playoffs[t],
            "trail_bottom3": trail_bottom3[t],
            "expect": expect[t],
            "finish": [round(float((reg_ranks == r).mean()), 4) for r in range(1, T + 1)],  # chance of each regular-season finish, 1st to last
        })
    out.sort(key=lambda x: (-x["p_last"], x["proj_wins"]))

    po_state = {"winners": "REG", "losers": "REG"}
    if resolved is not None:
        po_state = {"winners": "DONE", "losers": "DONE"}
    elif progress is not None:
        po_state = {"winners": progress["winners_state"], "losers": progress["losers_state"]}
    return {"matchup_daily": {str(k): v for k, v in daily_by_home.items()}, "season": season, "teams": out, "trail_labels": labels, "weeks_done": len(completed),
            "weeks_total": len({mp for mp, _, _ in sched}), "live": bool(live_p), "complete": data["complete"],
            "postseason": bool(post_ok and (now_final is not None or now_det is not None)), "po_state": po_state,
            "model_version": MODEL_VERSION}


def build(per_season, raw, live):
    if not live:
        cached = Path(__file__).resolve().parent.parent.parent / "site" / "data" / "live.json"
        if cached.exists():
            try:
                live = json.loads(cached.read_text(encoding="utf-8"))
            except Exception:
                live = {}
    seasons = {}
    for season in sorted(per_season):
        path = raw / str(season) / "league.json"
        if season < CURRENT - 1 or not path.exists():
            continue  # the last two seasons are enough (this one and a finished one to check against)
        data, rows, teams = per_season[season]
        league = json.loads(path.read_text(encoding="utf-8"))
        prior = {}
        if season - 1 in per_season:
            prior = {s["owner"]: s["cat_pct"] for s in per_season[season - 1][0]["standings"]}
        health = None
        if season == CURRENT:
            try:
                rost = json.loads((raw / str(season) / "roster.json").read_text(encoding="utf-8"))
                sch = json.loads((raw / str(season) / "proschedule.json").read_text(encoding="utf-8"))
                health = core_out_shares(rost, injuries.load(raw / str(season)), sch, season)
            except Exception:  # no roster or report: fall back to results alone
                health = None
        seasons[str(season)] = build_season(season, data, rows, teams, league, prior, live, load_days(raw, season), health,
                                            cache_path=raw / str(season) / "race_trail_cache.json")
    # Intraday win-chance snapshots for the current day, logged by the live
    # build (features/live.py). Only the live week's log for the live scoring
    # period counts; the daily replay in matchup_daily covers finished days.
    if str(CURRENT) in seasons and live.get("active"):
        try:
            log = json.loads((raw / str(CURRENT) / "win_chance_log.json").read_text(encoding="utf-8"))
        except (ValueError, OSError):
            log = {}
        if log.get("mp") == live.get("mp") and log.get("sp") == live.get("cur_sp"):
            seasons[str(CURRENT)]["matchup_live_trail"] = {
                h: [p for _, p in pts] for h, pts in (log.get("points") or {}).items()}
    return {"seasons": seasons, "k": K}
