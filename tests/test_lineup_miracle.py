import sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
from features.lineup import miracle_for_week

TEAMS = {1: {"owner_name": "Luc", "name": "Acuff me daddy"}}

def game(sp, pid, name, **cats):
    st = {"0": 10, "6": 4, "3": 3, "2": 1, "1": 0, "17": 1, "11": 2,
          "13": 4, "14": 9, "15": 2, "16": 3}
    st.update({k: v for k, v in cats.items()})
    return (sp, 1, pid, name, st)

class TestMiracle(unittest.TestCase):
    def test_guard_block_party_wins(self):
        played = [game(sp, 7, "Guard", **{"1": sp % 2}) for sp in range(1, 11)]  # 0-1 blocks, 10 games
        played += [game(sp, 9, "Star", **{"0": 20 + (sp * 7) % 17}) for sp in range(1, 11)]  # 20-36 pts, real variance
        played.append(game(15, 7, "Guard", **{"1": 6}))     # the miracle: 6 blocks
        played.append(game(15, 9, "Star", **{"0": 41}))     # big but normal for him
        m = miracle_for_week(played, 15, 21, TEAMS)
        self.assertEqual(m["name"], "Guard")
        self.assertEqual(m["cat"], "BLK")
        self.assertEqual(m["value"], 6)
        self.assertTrue(m["season_high"])
        self.assertGreater(m["z"], 5)

    def test_below_floor_ignored(self):
        played = [game(sp, 7, "Guard", **{"1": 0}) for sp in range(1, 11)]
        played.append(game(15, 7, "Guard", **{"1": 4}))     # z is huge but 4 < BLK floor of 5
        self.assertIsNone(miracle_for_week(played, 15, 21, TEAMS))

    def test_short_baseline_ignored(self):
        played = [game(sp, 7, "Guard", **{"1": 0}) for sp in range(1, 6)]  # only 5 prior games
        played.append(game(15, 7, "Guard", **{"1": 7}))
        self.assertIsNone(miracle_for_week(played, 15, 21, TEAMS))

    def test_games_outside_week_ignored(self):
        played = [game(sp, 7, "Guard", **{"1": 0}) for sp in range(1, 11)]
        played.append(game(30, 7, "Guard", **{"1": 8}))     # a later week, not this one
        self.assertIsNone(miracle_for_week(played, 15, 21, TEAMS))

if __name__ == "__main__":
    unittest.main()

from features.lineup import disaster_for_week

class TestDisaster(unittest.TestCase):
    def test_turnover_binge_wins(self):
        played = [game(sp, 7, "Guard", **{"11": 2}) for sp in range(1, 11)]
        played.append(game(15, 7, "Guard", **{"11": 9}))
        d = disaster_for_week(played, 15, 21, TEAMS)
        self.assertEqual(d["cat"], "TO")
        self.assertEqual(d["value"], 9)
        self.assertTrue(d["season_worst"])

    def test_free_throw_meltdown_wins_with_detail(self):
        played = [game(sp, 7, "Big", **{"15": 5, "16": 6, "11": 1}) for sp in range(1, 11)]  # misses 1 a game
        played.append(game(15, 7, "Big", **{"15": 3, "16": 11, "11": 1}))  # 8 misses, 3-for-11
        d = disaster_for_week(played, 15, 21, TEAMS)
        self.assertEqual(d["cat"], "FT")
        self.assertEqual(d["value"], 8)
        self.assertEqual(d["detail"], "3-for-11")

    def test_low_attempt_free_throws_ignored(self):
        played = [game(sp, 7, "Guard", **{"15": 0, "16": 1}) for sp in range(1, 11)]
        played.append(game(15, 7, "Guard", **{"15": 0, "16": 6}))  # 6 misses but only 6 attempts
        self.assertIsNone(disaster_for_week(played, 15, 21, TEAMS))

    def test_field_goal_brick_night_wins_with_detail(self):
        played = [game(sp, 7, "Chucker", **{"13": 8, "14": 15, "11": 1}) for sp in range(1, 11)]  # misses 7 a game
        played.append(game(15, 7, "Chucker", **{"13": 5, "14": 24, "11": 1}))  # 19 misses, 5-for-24
        d = disaster_for_week(played, 15, 21, TEAMS)
        self.assertEqual(d["cat"], "FG")
        self.assertEqual(d["value"], 19)
        self.assertEqual(d["detail"], "5-for-24")

    def test_low_volume_brick_night_ignored(self):
        played = [game(sp, 7, "Guard", **{"13": 6, "14": 10}) for sp in range(1, 11)]
        played.append(game(15, 7, "Guard", **{"13": 2, "14": 14}))  # 12 misses but only 14 attempts
        self.assertIsNone(disaster_for_week(played, 15, 21, TEAMS))
