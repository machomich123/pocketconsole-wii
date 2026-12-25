import unittest
from frame_budget import guest_clock_ratio, score


class FrameBudgetTest(unittest.TestCase):
    def test_guest_speed_uses_hud_and_wall_clock(self):
        points = [{"label": "race-gas2", "ms": 233366}, {"label": "measured-race", "ms": 270020}]
        self.assertEqual(guest_clock_ratio(points, "0:44.416", "1:11.690"),
                         {"wallElapsedMs": 36654, "guestElapsedMs": 27274, "estimatedGuestSpeed": .7441})
        with self.assertRaises(ValueError):
            guest_clock_ratio(points, "1:11.690", "0:44.416")

    def run_samples(self, normal, slow=None):
        return [(frame, slow if slow is not None and frame % 64 == 41 else normal)
                for frame in range(512)]

    def test_clean_30_and_60(self):
        self.assertTrue(score(self.run_samples(33), 30)["passed"])
        self.assertTrue(score(self.run_samples(17), 60)["passed"])
        self.assertFalse(score(self.run_samples(45), 30)["passed"])

    def test_hitch_even_with_good_average_fps(self):
        result = score(self.run_samples(23, 170), 30)
        self.assertGreater(result["meanFps"], 30)
        self.assertFalse(result["passed"])
        self.assertEqual(result["period64"], {"phase": 41, "count": 8, "concentrated": True})

    def test_requires_full_window(self):
        self.assertFalse(score(self.run_samples(17)[:200], 60)["passed"])


if __name__ == "__main__":
    unittest.main()
