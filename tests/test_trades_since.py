"""Tests for the "since the trade" actuals join and the hindsight gate.

The join walks data/raw/<season>/days/<sp>.json rows (the load_days shape:
{sp: {team_id: [row]}} with row = [pid, name, pro_team, slot, played, stats,
status, slots]) for scoring periods after the trade's execution period, and
keeps only rows filed under the acquiring team. Percentages aggregate from
makes and attempts over the span. A side with fewer than SINCE_MIN_GAMES
player games gets actuals and a too_early flag, never a hindsight grade.
"""
import sys
import types
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
pipeline_dir = REPO / "pipeline"
if str(pipeline_dir) not in sys.path:
    sys.path.insert(0, str(pipeline_dir))

for _name, _attrs in (("requests", {"Session": object}),
                      ("dotenv", {"load_dotenv": lambda *a, **k: None})):
    try:
        __import__(_name)
    except ImportError:
        _mod = types.ModuleType(_name)
        for _k, _v in _attrs.items():
            setattr(_mod, _k, _v)
        sys.modules[_name] = _mod

from features.trades import aggregate_player_since, compute_since, SINCE_MIN_GAMES
from trade_analyzer import DEFAULT_REPLACEMENT


def row(pid, name, played=1, stats=None):
    return [pid, name, 24, 0, played, stats, "ACTIVE", [0, 1, 5, 11]]


def line(pts=0, reb=0, ast=0, stl=0, blk=0, to=0, fgm=0, fga=0, ftm=0, fta=0, tpm=0):
    return {"0": pts, "1": blk, "2": stl, "3": ast, "6": reb, "11": to,
            "13": fgm, "14": fga, "15": ftm, "16": fta, "17": tpm}


# Player 101 is acquired by team 1 in a trade executed in period 10.
# Period 10 itself and everything before it must not count. He plays for
# team 1 in periods 11 and 12, is traded onward to team 3 for period 13
# (those rows must not count for team 1), and sits a game in period 14.
DAYS = {
    9: {"1": [row(101, "Mover", stats=line(pts=99))]},
    10: {"1": [row(101, "Mover", stats=line(pts=99))]},
    11: {"1": [row(101, "Mover", stats=line(pts=20, reb=5, fgm=8, fga=10, ftm=4, fta=5))],
         "2": [row(202, "Other", stats=line(pts=7))]},
    12: {"1": [row(101, "Mover", stats=line(pts=10, reb=7, fgm=2, fga=10, ftm=1, fta=5))]},
    13: {"3": [row(101, "Mover", stats=line(pts=50))]},
    14: {"1": [row(101, "Mover", played=0, stats=None)]},
}


class TestAggregatePlayerSince(unittest.TestCase):
    def test_pre_trade_and_execution_period_games_excluded(self):
        agg = aggregate_player_since(DAYS, 101, 1, after_sp=10)
        self.assertEqual(agg["gp"], 2)  # periods 11 and 12 only, not the 99-point games

    def test_games_for_another_team_after_retrade_excluded(self):
        agg = aggregate_player_since(DAYS, 101, 1, after_sp=10)
        self.assertEqual(agg["pts"], 15.0)  # (20 + 10) / 2, not the 50 scored for team 3
        agg3 = aggregate_player_since(DAYS, 101, 3, after_sp=10)
        self.assertEqual(agg3["gp"], 1)
        self.assertEqual(agg3["pts"], 50.0)

    def test_unplayed_rows_do_not_count(self):
        agg = aggregate_player_since(DAYS, 101, 1, after_sp=12)
        self.assertEqual(agg["gp"], 0)  # period 13 is team 3's row, period 14 he sat

    def test_percentages_come_from_makes_and_attempts(self):
        agg = aggregate_player_since(DAYS, 101, 1, after_sp=10)
        # Totals over the span: 10-for-20 from the field, 5-for-10 at the line.
        # Averaging the two daily percentages instead would give .500 and .600.
        self.assertEqual(agg["fg_pct"], 0.5)
        self.assertEqual(agg["ft_pct"], 0.5)
        self.assertEqual(agg["fgm"], 5.0)
        self.assertEqual(agg["fga"], 10.0)


def make_trade(gp_a, gp_b):
    """A trade of player 101 (to team 1) for player 202 (to team 2), executed
    in period 10, with each side's acquired player playing gp games after."""
    days = {}
    for i in range(gp_a):
        days.setdefault(11 + i, {})["1"] = [row(101, "Mover", stats=line(pts=25, reb=8, fgm=9, fga=18, ftm=5, fta=6))]
    for i in range(gp_b):
        days.setdefault(11 + i, {})["2"] = [row(202, "Other", stats=line(pts=10, reb=4, fgm=4, fga=9, ftm=2, fta=3))]
    trade = {
        "team_a": {"id": 1, "name": "Team One"},
        "team_b": {"id": 2, "name": "Team Two"},
        "players_a": [{"id": 101, "name": "Mover"}],
        "players_b": [{"id": 202, "name": "Other"}],
    }
    strength = {str(c): 100.0 for c in (0, 6, 3, 2, 1, 17, 11)}
    strength.update({"19": 0.465, "20": 0.770})
    all_teams = [{"id": t, "name": f"Team {t}", "strength": dict(strength)} for t in (1, 2, 3)]
    return trade, days, all_teams


class TestComputeSinceGate(unittest.TestCase):
    def test_too_early_side_gets_actuals_without_grades(self):
        trade, days, all_teams = make_trade(gp_a=SINCE_MIN_GAMES - 1, gp_b=6)
        since = compute_since(trade, days, 10, 20, "Dec 20, 2026", all_teams, dict(DEFAULT_REPLACEMENT))
        self.assertTrue(since["too_early"])
        self.assertIsNone(since["hindsight"])
        self.assertEqual(since["games_a"], SINCE_MIN_GAMES - 1)
        self.assertEqual(since["a"][0]["gp"], SINCE_MIN_GAMES - 1)
        self.assertEqual(since["a"][0]["pts"], 25.0)  # actuals are still reported

    def test_both_sides_at_threshold_get_hindsight_grades(self):
        trade, days, all_teams = make_trade(gp_a=SINCE_MIN_GAMES, gp_b=SINCE_MIN_GAMES)
        since = compute_since(trade, days, 10, 20, "Dec 20, 2026", all_teams, dict(DEFAULT_REPLACEMENT))
        self.assertFalse(since["too_early"])
        self.assertIsNotNone(since["hindsight"])
        self.assertIn(since["hindsight"]["grade_a"]["grade"],
                      ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-", "F+", "F", "F-"])
        # The 25-and-8 line beats the 10-and-4 line: side A must grade higher.
        self.assertGreater(since["hindsight"]["grade_a"]["score"],
                           since["hindsight"]["grade_b"]["score"])
        self.assertEqual(since["through"], "Dec 20, 2026")


if __name__ == "__main__":
    unittest.main()
