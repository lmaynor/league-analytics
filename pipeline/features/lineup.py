"""Lineup award: the worst healthy starter each completed matchup week.

Each starter-game is scored against the season's average starter-game, stat by stat (turnovers
count against), and a player's week is the sum over his starts. The award goes to the lowest total
among players with at least two starts who did not miss a starter game that week and carry no
injury flag. Weeks still in progress are left out so an award cannot change.

The same pass also finds the week's miracle stat: the single-game line most unlikely for the
player who produced it, measured against his own games earlier that season.
"""
import json

import numpy as np

from features.cheerios import ACTIVE_SLOTS, load_days
from matchups import parse_matchups

STATS = ["0", "1", "2", "3", "6", "11", "13", "14", "15", "16", "17"]
SIGN = np.array([-1 if k == "11" else 1 for k in STATS])
MIN_STARTS = 2
HEALTHY = (None, "ACTIVE", "NORMAL")


# Counting cats a miracle can come from, with the raw single-game floor a line must clear.
MIRACLE_CATS = {"0": ("PTS", 35), "6": ("REB", 17), "3": ("AST", 12),
                "2": ("STL", 5), "1": ("BLK", 5), "17": ("3PM", 7)}
MIRACLE_MIN_BASELINE = 8   # prior games that season before the line counts as unlikely
MIRACLE_SD_FLOOR = 0.6     # keeps a 0.2-a-game shot blocker from posting an infinite z


def miracle_for_week(played, a, b, teams):
    """played: (sp, tid, pid, name, stats) for every played starter game of the season.

    The winner is the game inside sp a..b whose line in one counting cat sits the most
    standard deviations above that player's own mean in games before the week, among
    lines that clear the cat floor with at least MIRACLE_MIN_BASELINE prior games.
    """
    best = None
    for sp, tid, pid, name, st in played:
        if not (a <= sp <= b):
            continue
        base = [g[4] for g in played if g[2] == pid and g[0] < a]
        if len(base) < MIRACLE_MIN_BASELINE:
            continue
        for sid, (label, floor) in MIRACLE_CATS.items():
            v = st[sid]
            if v < floor:
                continue
            arr = np.array([g[sid] for g in base], float)
            mu = float(arr.mean())
            z = (v - mu) / max(float(arr.std()), MIRACLE_SD_FLOOR)
            if best is None or z > best["z"]:
                t = teams[int(tid)]
                best = {"name": name, "owner": t["owner_name"], "team": t["name"],
                        "cat": label, "value": int(v), "avg": round(mu, 1),
                        "z": round(float(z), 1), "season_high": bool(v > arr.max())}
    return best


# The negative mirror: a turnover binge, a night of missed free throws (id 16 minus id 15),
# or a night of missed field goals (id 14 minus id 13) on real shooting volume.
DISASTER_TO_FLOOR = 7
DISASTER_FT_MISS_FLOOR = 6
DISASTER_FT_MIN_ATTEMPTS = 8
DISASTER_FG_MISS_FLOOR = 12
DISASTER_FG_MIN_ATTEMPTS = 18


def disaster_for_week(played, a, b, teams):
    """Same shape as miracle_for_week, for the week's most unlikely bad line.

    Candidates are a game at or above DISASTER_TO_FLOOR turnovers, or a game with at
    least DISASTER_FT_MISS_FLOOR missed free throws on at least DISASTER_FT_MIN_ATTEMPTS
    attempts. Each is scored against the player's own earlier games that season.
    """
    best = None
    for sp, tid, pid, name, st in played:
        if not (a <= sp <= b):
            continue
        base = [g[4] for g in played if g[2] == pid and g[0] < a]
        if len(base) < MIRACLE_MIN_BASELINE:
            continue
        cands = []
        if st["11"] >= DISASTER_TO_FLOOR:
            cands.append(("TO", st["11"], np.array([g["11"] for g in base], float), None))
        miss = st["16"] - st["15"]
        if miss >= DISASTER_FT_MISS_FLOOR and st["16"] >= DISASTER_FT_MIN_ATTEMPTS:
            cands.append(("FT", miss, np.array([g["16"] - g["15"] for g in base], float),
                          f"{int(st['15'])}-for-{int(st['16'])}"))
        fg_miss = st["14"] - st["13"]
        if fg_miss >= DISASTER_FG_MISS_FLOOR and st["14"] >= DISASTER_FG_MIN_ATTEMPTS:
            cands.append(("FG", fg_miss, np.array([g["14"] - g["13"] for g in base], float),
                          f"{int(st['13'])}-for-{int(st['14'])}"))
        for label, v, arr, detail in cands:
            mu = float(arr.mean())
            z = (v - mu) / max(float(arr.std()), MIRACLE_SD_FLOOR)
            if best is None or z > best["z"]:
                t = teams[int(tid)]
                best = {"name": name, "owner": t["owner_name"], "team": t["name"],
                        "cat": label, "value": int(v), "avg": round(mu, 1),
                        "z": round(float(z), 1), "season_worst": bool(v > arr.max())}
                if detail:
                    best["detail"] = detail
    return best


def build_season(season, data, rows, teams, days, games):
    """games: {(scoring period, NBA team id)} for every NBA game, so a benched day without a game is not a miss."""
    lines = []  # (sp, team, player, name, slot, played, stats, injury)
    for sp, tm in days.items():
        for tid, rs in tm.items():
            for r in rs:
                if r[3] in ACTIVE_SLOTS:
                    lines.append((sp, tid, r[0], r[1], r[4], r[5], r[6] if len(r) > 6 else None, r[2], sp))
    played = [l for l in lines if l[4] and l[5]]
    if len(played) < 50:
        return {}
    M = np.array([[l[5][k] for k in STATS] for l in played], float)
    mu, sd = M.mean(0), M.std(0) + 1e-9
    weeks = {}
    for r in rows:
        if r["regular"] and not r["live"] and r.get("sp0"):
            weeks.setdefault(r["mp"], (r["sp0"], r["sp1"]))
    out = {}
    for mp, (a, b) in weeks.items():
        agg, missed = {}, set()
        for sp, tid, pid, name, pl, st, inj, pro, _ in lines:
            if not (a <= sp <= b):
                continue
            if not pl or not st:
                if (sp, pro) in games:
                    missed.add(pid)
                continue
            z = float(((np.array([st[k] for k in STATS]) - mu) / sd * SIGN).sum())
            e = agg.setdefault(pid, {"tid": tid, "name": name, "starts": 0, "score": 0.0, "inj": inj})
            e["starts"] += 1; e["score"] += z; e["inj"] = inj
        cands = [(v["score"], pid, v) for pid, v in agg.items()
                 if v["starts"] >= MIN_STARTS and pid not in missed and v["inj"] in HEALTHY]
        if not cands:
            continue
        score, pid, v = min(cands, key=lambda c: c[0])
        best_score, best_pid, best_v = max(cands, key=lambda c: c[0])
        t = teams[int(v["tid"])]
        bt = teams[int(best_v["tid"])]
        entry = {
            "name": v["name"], "owner": t["owner_name"], "team": t["name"],
            "starts": v["starts"], "score": round(score, 1),
            "worst": {"name": v["name"], "owner": t["owner_name"], "team": t["name"], "starts": v["starts"], "score": round(score, 1)},
            "best": {"name": best_v["name"], "owner": bt["owner_name"], "team": bt["name"], "starts": best_v["starts"], "score": round(best_score, 1)},
        }
        slim = [(l[0], l[1], l[2], l[3], l[5]) for l in played]
        miracle = miracle_for_week(slim, a, b, teams)
        if miracle:
            entry["miracle"] = miracle
        disaster = disaster_for_week(slim, a, b, teams)
        if disaster:
            entry["disaster"] = disaster
        out[str(mp)] = entry
    return out


def build(per_season, raw):
    seasons = {}
    for season in sorted(per_season):
        days = load_days(raw, season)
        if not days:
            continue
        data, _, teams = per_season[season]
        league = json.loads((raw / str(season) / "league.json").read_text(encoding="utf-8"))
        _, rows = parse_matchups(league, season)
        sched = json.loads((raw / str(season) / "proschedule.json").read_text(encoding="utf-8"))
        games = {(g["sp"], t) for g in sched["games"] for t in (g["home"], g["away"])}
        res = build_season(season, data, rows, teams, days, games)
        if res:
            seasons[str(season)] = res
    return {"seasons": seasons}
