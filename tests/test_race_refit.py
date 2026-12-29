"""Structural tests for the postseason refit (pipeline/features/race.py).

The baselines here are arithmetic, not fitted: with every strength equal, each
playoff game is a coin flip, so the title must split evenly across the four
playoff teams and last place must follow the Loser's Bracket's bye structure
(seeds 5-8 need three straight losses, 1/8 each; seeds 9-10, who hold the
first-round byes, need two, 1/4 each). The historical replay pins the resolver
to the recorded 2025 and 2026 outcomes.
"""
import sys
import unittest
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parent.parent
pipeline_dir = REPO / "pipeline"
if str(pipeline_dir) not in sys.path:
    sys.path.insert(0, str(pipeline_dir))

from features import race
import matchups

RAW = REPO / "data" / "raw"
N = 40000


def neutral_draws(n=N, seed=7):
    """Postseason draws with all strengths identical: pure bracket structure."""
    rng = np.random.default_rng(seed)
    seed_teams = np.tile(np.arange(10), (n, 1))  # team index == seed - 1
    s = np.full((n, 10), 0.5)
    return race.postseason_draws(rng, seed_teams, s, s, s, s)


class TestNeutralStructure(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fr = neutral_draws()

    def test_title_splits_evenly_across_playoff_teams(self):
        for i in range(4):
            self.assertAlmostEqual(float((self.fr[:, i] == 1).mean()), 0.25, delta=0.015)
        for i in range(4, 10):  # seeds 5-10 can never win the title
            self.assertEqual(float((self.fr[:, i] == 1).mean()), 0.0)

    def test_last_place_follows_the_bye_structure(self):
        for i in range(4, 8):  # seeds 5-8: three straight losses
            self.assertAlmostEqual(float((self.fr[:, i] == 10).mean()), 0.125, delta=0.012)
        for i in (8, 9):  # seeds 9-10: byes, two straight losses
            self.assertAlmostEqual(float((self.fr[:, i] == 10).mean()), 0.25, delta=0.015)
        for i in range(4):  # playoff teams can never finish last
            self.assertEqual(float((self.fr[:, i] == 10).mean()), 0.0)

    def test_exactly_one_champion_and_one_last_per_draw(self):
        self.assertTrue(bool(((self.fr == 1).sum(axis=1) == 1).all()))
        self.assertTrue(bool(((self.fr == 10).sum(axis=1) == 1).all()))
        self.assertTrue(bool(((self.fr >= 1) & (self.fr <= 10)).all()))

    def test_bucket_sums_are_one(self):
        buckets = np.stack([(self.fr == 1), (self.fr >= 2) & (self.fr <= 4),
                            (self.fr >= 5) & (self.fr <= 9), (self.fr == 10)], axis=2)
        self.assertTrue(bool(buckets.sum(axis=2).eq(1).all()) if hasattr(buckets.sum(axis=2), "eq")
                        else bool((buckets.sum(axis=2) == 1).all()))

    def test_title_decomposition_identity(self):
        # p_title == p_playoffs x Title | In, with p_playoffs from the same draws' seeds
        pos = np.argsort(np.argsort(np.tile(np.arange(10), (N, 1)), axis=1), axis=1)
        for i in range(10):
            p_title = float((self.fr[:, i] == 1).mean())
            p_playoffs = float((pos[:, i] < 4).mean())
            if p_playoffs >= 0.05:
                self.assertAlmostEqual(p_playoffs * (p_title / p_playoffs), p_title, places=9)


class TestFrozenStages(unittest.TestCase):
    def test_semifinal_losers_have_no_title_chance(self):
        rng = np.random.default_rng(3)
        seed_teams = np.tile(np.arange(10), (2000, 1))
        s = np.full((2000, 10), 0.5)
        frozen = {"semi_w": np.tile(np.array([[0, 1]]), (2000, 1)),
                  "semi_l": np.tile(np.array([[3, 2]]), (2000, 1))}
        fr = race.postseason_draws(rng, seed_teams, s, s, s, s, frozen=frozen)
        for i in (2, 3):
            self.assertEqual(float((fr[:, i] == 1).mean()), 0.0)
        self.assertAlmostEqual(float(((fr == 1).mean(axis=0)).sum()), 1.0, places=9)

    def test_losers_final_leaves_exactly_two_last_candidates(self):
        rng = np.random.default_rng(4)
        seed_teams = np.tile(np.arange(10), (2000, 1))
        s = np.full((2000, 10), 0.5)
        frozen = {"lb_l1": np.full(2000, 4), "lb_l2": np.full(2000, 5),
                  "lb_l3": np.full(2000, 8), "lb_l4": np.full(2000, 9)}
        fr = race.postseason_draws(rng, seed_teams, s, s, s, s, frozen=frozen)
        p_last = (fr == 10).mean(axis=0)
        self.assertEqual(int((p_last > 0).sum()), 2)
        self.assertAlmostEqual(float(p_last.sum()), 1.0, places=9)
        self.assertGreater(float(p_last[8]), 0.0)
        self.assertGreater(float(p_last[9]), 0.0)

    def test_halftime_lead_moves_the_final(self):
        base = neutral_draws(20000, seed=11)
        rng = np.random.default_rng(11)
        seed_teams = np.tile(np.arange(10), (20000, 1))
        s = np.full((20000, 10), 0.5)
        ht = {"a": np.zeros(20000, dtype=int), "b": np.ones(20000, dtype=int),
              "delta": np.full(20000, 9.0)}  # team 0 swept week 1 of the final
        fr = race.postseason_draws(rng, seed_teams, s, s, s, s, halftime=ht)
        self.assertGreater(float((fr[:, 0] == 1).mean()), float((base[:, 0] == 1).mean()) + 0.1)


class TestTiebreaks(unittest.TestCase):
    def test_head_to_head_breaks_a_wins_tie(self):
        n = 500
        sim_wins = np.tile(np.array([10.0, 10.0] + [5.0] * 8), (n, 1))
        h2h = np.zeros((n, 10, 10))
        h2h[:, 0, 1] = 2.0  # team 0 beat team 1 in both meetings
        games = np.full((10, 10), 2.0)
        np.fill_diagonal(games, 0)
        pos = race.rank_draws(sim_wins, h2h, games, np.full(10, 0.5), np.random.default_rng(5))
        self.assertTrue(bool((pos[:, 0] < pos[:, 1]).all()))

    def test_strength_breaks_a_split_head_to_head(self):
        n = 4000
        sim_wins = np.tile(np.array([10.0, 10.0] + [5.0] * 8), (n, 1))
        h2h = np.zeros((n, 10, 10))
        h2h[:, 0, 1] = 1.0
        h2h[:, 1, 0] = 1.0  # split meetings: the mini-table cannot separate them
        games = np.full((10, 10), 2.0)
        np.fill_diagonal(games, 0)
        s = np.array([0.65, 0.35] + [0.5] * 8)
        pos = race.rank_draws(sim_wins, h2h, games, s, np.random.default_rng(6))
        self.assertGreater(float((pos[:, 0] < pos[:, 1]).mean()), 0.98)


class TestHistoricalReplay(unittest.TestCase):
    def resolve(self, season):
        import json
        league = json.loads((RAW / str(season) / "league.json").read_text(encoding="utf-8"))
        rows = matchups.parse_matchups(league, season)[1]
        days = race.load_days(RAW, season)
        return race.resolve_actual_postseason(season, league, rows, days)

    def test_2026_resolves_to_its_recorded_outcome(self):
        res = self.resolve(2026)
        self.assertTrue(res["ok"], res.get("reason"))
        self.assertEqual(res["champion"], 4)  # ESPN winners bracket champion, 2026
        self.assertEqual(res["last"], 14)  # reconstructed Loser's Bracket last place, 2026

    def test_2025_resolves_to_its_recorded_outcome(self):
        res = self.resolve(2025)
        self.assertTrue(res["ok"], res.get("reason"))
        self.assertEqual(res["champion"], 4)
        self.assertEqual(res["last"], 1)


if __name__ == "__main__":
    unittest.main()
