import os
import sys
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ver4"))

from time_tracker import ActivityTimeTracker, VIETNAM_TZ, get_vietnam_date_key
from posture_stabilizer import PostureStabilizer


class TestVer4TimeTracker(unittest.TestCase):
    def test_vietnam_date_key_midnight_boundary(self):
        # 2026-11-30 16:59:59 UTC == 2026-11-30 23:59:59 Asia/Ho_Chi_Minh
        before_midnight = datetime(2026, 11, 30, 16, 59, 59, tzinfo=timezone.utc)
        # 2026-11-30 17:00:00 UTC == 2026-12-01 00:00:00 Asia/Ho_Chi_Minh
        after_midnight = datetime(2026, 11, 30, 17, 0, 0, tzinfo=timezone.utc)
        self.assertEqual(get_vietnam_date_key(before_midnight), "2026-11-30")
        self.assertEqual(get_vietnam_date_key(after_midnight), "2026-12-01")

    def test_counts_good_bad_stand_absent_with_monotonic_clock(self):
        t_wall = datetime(2026, 11, 30, 3, 0, 0, tzinfo=timezone.utc)
        tracker = ActivityTimeTracker(
            long_sitting_sec=10,
            standing_target_sec=5,
            standing_reset_sec=5,
            stand_reminder_repeat_sec=60,
            incorrect_posture_sec=3,
        )
        tracker.bind_user("uid-1", now_wall=t_wall)

        # First call seeds _last_mono
        tracker.update(0, True, True, True, now_mono=100.0, now_wall=t_wall)
        # 6s GOOD sitting
        for step in range(1, 7):
            tracker.update(0, True, True, True, now_mono=100.0 + step, now_wall=t_wall)
        # 5s BAD sitting -> crosses long_sitting_sec=10
        for step in range(7, 12):
            tracker.update(1, True, True, True, now_mono=100.0 + step, now_wall=t_wall)

        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["sittingSeconds"], 11)
        self.assertEqual(snap["continuousSittingSeconds"], 11)
        self.assertEqual(snap["badPostureSeconds"], 5)
        self.assertEqual(snap["continuousBadPostureSeconds"], 5)
        self.assertTrue(snap["longSittingAlert"])

        # 2s ABSENT with tracking_active=False -> increments movingSeconds
        tracker.update(2, False, False, True, now_mono=112.0, now_wall=t_wall)
        tracker.update(2, False, False, True, now_mono=113.0, now_wall=t_wall)
        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["movingSeconds"], 2)
        self.assertEqual(snap["continuousBadPostureSeconds"], 0)
        self.assertEqual(snap["continuousSittingSeconds"], 11)

        # 3s STAND -> pauses continuous sitting (<5s reset)
        for s in (114.0, 115.0, 116.0):
            tracker.update(5, True, True, True, now_mono=s, now_wall=t_wall)
        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["standingSeconds"], 3)
        self.assertEqual(snap["continuousStandingSeconds"], 3)
        self.assertEqual(snap["continuousSittingSeconds"], 11)
        self.assertTrue(snap["longSittingAlert"])

        # 2 more seconds STAND -> reaches standing_reset_sec=5 -> resets continuousSittingSeconds
        tracker.update(5, True, True, True, now_mono=117.0, now_wall=t_wall)
        tracker.update(5, True, True, True, now_mono=118.0, now_wall=t_wall)
        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["standingSeconds"], 5)
        self.assertEqual(snap["continuousSittingSeconds"], 0)
        self.assertFalse(snap["longSittingAlert"])

    def test_unverified_camera_error_and_large_gap_freeze(self):
        t_wall = datetime(2026, 11, 30, 3, 0, 0, tzinfo=timezone.utc)
        tracker = ActivityTimeTracker(max_gap_sec=3.0)
        tracker.bind_user("uid-1", now_wall=t_wall)
        tracker.update(0, True, True, True, now_mono=10.0, now_wall=t_wall)
        tracker.update(0, True, True, True, now_mono=11.0, now_wall=t_wall)

        # Unverified should not advance
        tracker.update(0, True, True, False, now_mono=12.0, now_wall=t_wall)
        # Camera error should not advance
        tracker.update(-1, False, False, True, camera_error=True, now_mono=13.0, now_wall=t_wall)
        # Re-anchor then test huge 30s jump (process stall) is discarded
        tracker.update(0, True, True, True, now_mono=14.0, now_wall=t_wall)
        tracker.update(0, True, True, True, now_mono=44.0, now_wall=t_wall)

        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["sittingSeconds"], 1)

    def test_midnight_rollover_resets_daily_but_preserves_continuous_cycle(self):
        before_mid = datetime(2026, 11, 30, 16, 59, 58, tzinfo=timezone.utc)
        after_mid = datetime(2026, 11, 30, 17, 0, 1, tzinfo=timezone.utc)

        tracker = ActivityTimeTracker(long_sitting_sec=10)
        tracker.bind_user("uid-1", now_wall=before_mid)
        for s in range(0, 12):
            tracker.update(0, True, True, True, now_mono=100.0 + s, now_wall=before_mid)

        self.assertEqual(tracker.snapshot(now_wall=before_mid)["sittingSeconds"], 11)
        self.assertTrue(tracker.snapshot(now_wall=before_mid)["longSittingAlert"])

        # Cross 00:00 VN
        tracker.update(0, True, True, True, now_mono=112.0, now_wall=after_mid)
        archived = tracker.pop_pending_archive()
        self.assertIsNotNone(archived)
        self.assertEqual(archived[0], "2026-11-30")
        self.assertEqual(archived[1]["sittingSeconds"], 11)

        snap_today = tracker.snapshot(now_wall=after_mid)
        self.assertEqual(snap_today["dateKey"], "2026-12-01")
        # Daily total reset (only 1s after midnight) while continuous cycle preserved
        self.assertEqual(snap_today["sittingSeconds"], 1)
        self.assertEqual(snap_today["continuousSittingSeconds"], 12)
        self.assertTrue(snap_today["longSittingAlert"])

    def test_bind_user_hydrates_same_day_counters_from_firestore_doc(self):
        t_wall = datetime(2026, 11, 30, 5, 0, 0, tzinfo=timezone.utc)
        tracker = ActivityTimeTracker(long_sitting_sec=3600)
        tracker.bind_user(
            "uid-1",
            existing_doc={
                "uid": "uid-1",
                "dateKey": "2026-11-30",
                "longSittingAlert": True,
                "counters": {
                    "sittingSeconds": 4000,
                    "standingSeconds": 200,
                    "movingSeconds": 50,
                    "badPostureSeconds": 30,
                    "continuousSittingSeconds": 3700,
                    "continuousStandingSeconds": 0,
                    "continuousBadPostureSeconds": 5,
                    "nextStandReminderInSec": 120,
                },
            },
            now_wall=t_wall,
        )
        snap = tracker.snapshot(now_wall=t_wall)
        self.assertEqual(snap["sittingSeconds"], 4000)
        self.assertEqual(snap["standingSeconds"], 200)
        self.assertEqual(snap["movingSeconds"], 50)
        self.assertEqual(snap["continuousSittingSeconds"], 3700)
        self.assertTrue(snap["longSittingAlert"])

    def test_posture_stabilizer_keeps_stand_and_good_clean(self):
        stab = PostureStabilizer()
        now = 0.0
        for _ in range(25):
            now += 0.2
            st = stab.update("GOOD", now)
        self.assertEqual(st, "GOOD")
        for _ in range(10):
            now += 0.2
            st = stab.update("STAND", now)
        self.assertEqual(st, "STAND")


if __name__ == "__main__":
    unittest.main()
