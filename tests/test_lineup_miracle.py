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
