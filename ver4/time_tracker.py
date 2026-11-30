#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Monotonic activity & posture timer for Raspberry Pi 4 (Office Health).

Tracks daily cumulative durations in Asia/Ho_Chi_Minh timezone and continuous
sit/stand break cycles using time.monotonic(), completely independent of camera FPS.

Rules:
- Only counts while `verified=True`, `uid` is present, and posture is valid (not ERROR / VERIFYING).
- `STAND` (status 5) increments standingSeconds and pauses continuousSittingSeconds
  until continuousStandingSeconds >= standing_reset_sec.
- `ABSENT` / `NGOAI VUNG GIAM SAT` (status 2) increments movingSeconds and pauses
  continuousSittingSeconds (even when tracking_active is False).
- `GOOD` (0), `BAD` (1), `LONG_BAD` (3) increment sittingSeconds and continuousSittingSeconds.
- `BAD` (1) and `LONG_BAD` (3) increment both daily badPostureSeconds and
  continuousBadPostureSeconds (which resets when upright/standing/absent).
- Midnight rollover (00:00 Asia/Ho_Chi_Minh) resets daily totals while preserving
  ongoing continuousSittingSeconds, continuousStandingSeconds, and longSittingAlert.
"""

from datetime import datetime, timedelta, timezone
import time

try:
    from zoneinfo import ZoneInfo

    VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
except Exception:
    VIETNAM_TZ = timezone(timedelta(hours=7))


def get_vietnam_date_key(now_wall=None):
    if now_wall is None:
        dt = datetime.now(VIETNAM_TZ)
    elif isinstance(now_wall, datetime):
        dt = now_wall.astimezone(VIETNAM_TZ) if now_wall.tzinfo else now_wall.replace(tzinfo=VIETNAM_TZ)
    else:
        dt = datetime.fromtimestamp(float(now_wall), tz=VIETNAM_TZ)
    return dt.strftime("%Y-%m-%d")


class ActivityTimeTracker:
    def __init__(
        self,
        long_sitting_sec=3600,
        standing_target_sec=300,
        standing_reset_sec=300,
        stand_reminder_repeat_sec=300,
        incorrect_posture_sec=30,
        max_gap_sec=3.0,
    ):
        self.max_gap_sec = float(max_gap_sec)
        self.set_thresholds(
            long_sitting_sec=long_sitting_sec,
            standing_target_sec=standing_target_sec,
            standing_reset_sec=standing_reset_sec,
            stand_reminder_repeat_sec=stand_reminder_repeat_sec,
            incorrect_posture_sec=incorrect_posture_sec,
        )
        self.uid = None
        self.date_key = get_vietnam_date_key()
        self._last_mono = None
        self._last_posture_status = None
        self._dirty = False
        self._pending_archive = None

        self.sitting_seconds = 0.0
        self.standing_seconds = 0.0
        self.moving_seconds = 0.0
        self.bad_posture_seconds = 0.0
        self.continuous_sitting_seconds = 0.0
        self.continuous_standing_seconds = 0.0
        self.continuous_bad_posture_seconds = 0.0
        self.long_sitting_alert = False
        self.next_stand_reminder_in_sec = None

    def set_thresholds(
        self,
        long_sitting_sec=3600,
        standing_target_sec=300,
        standing_reset_sec=300,
        stand_reminder_repeat_sec=300,
        incorrect_posture_sec=30,
    ):
        self.long_sitting_sec = max(1, int(long_sitting_sec or 3600))
        self.standing_target_sec = max(1, int(standing_target_sec or 300))
        self.standing_reset_sec = max(1, int(standing_reset_sec if standing_reset_sec is not None else self.standing_target_sec))
        self.stand_reminder_repeat_sec = max(0, int(stand_reminder_repeat_sec if stand_reminder_repeat_sec is not None else 300))
        self.incorrect_posture_sec = max(1, int(incorrect_posture_sec or 30))

    def bind_user(self, uid, existing_doc=None, now_wall=None):
        """Bind active UID and optionally hydrate same-day counters from Firestore."""
        today = get_vietnam_date_key(now_wall)
        if uid != self.uid:
            self.uid = uid
            self.date_key = today
            self._last_mono = None
            self._last_posture_status = None
            self.sitting_seconds = 0.0
            self.standing_seconds = 0.0
            self.moving_seconds = 0.0
            self.bad_posture_seconds = 0.0
            self.continuous_sitting_seconds = 0.0
            self.continuous_standing_seconds = 0.0
            self.continuous_bad_posture_seconds = 0.0
            self.long_sitting_alert = False
            self.next_stand_reminder_in_sec = None
            self._pending_archive = None

            if uid and isinstance(existing_doc, dict):
                doc_uid = str(existing_doc.get("uid") or existing_doc.get("userId") or uid)
                doc_day = str(existing_doc.get("dateKey") or existing_doc.get("date_key") or "")
                counters = existing_doc.get("counters") if isinstance(existing_doc.get("counters"), dict) else existing_doc
                if doc_uid == uid and doc_day == today:
                    self.sitting_seconds = max(0.0, float(counters.get("sittingSeconds", existing_doc.get("sittingSeconds", 0)) or 0))
                    self.standing_seconds = max(0.0, float(counters.get("standingSeconds", existing_doc.get("standingSeconds", 0)) or 0))
                    self.moving_seconds = max(0.0, float(counters.get("movingSeconds", existing_doc.get("movingSeconds", 0)) or 0))
                    self.bad_posture_seconds = max(0.0, float(counters.get("badPostureSeconds", existing_doc.get("badPostureSeconds", 0)) or 0))
                    self.continuous_sitting_seconds = max(0.0, float(counters.get("continuousSittingSeconds", existing_doc.get("continuousSittingSeconds", 0)) or 0))
                    self.continuous_standing_seconds = max(0.0, float(counters.get("continuousStandingSeconds", existing_doc.get("continuousStandingSeconds", 0)) or 0))
                    self.continuous_bad_posture_seconds = max(0.0, float(counters.get("continuousBadPostureSeconds", existing_doc.get("continuousBadPostureSeconds", 0)) or 0))
                    self.long_sitting_alert = bool(
                        existing_doc.get("longSittingAlert")
                        or self.continuous_sitting_seconds >= self.long_sitting_sec
                    )
                    rem = counters.get("nextStandReminderInSec", existing_doc.get("nextStandReminderInSec"))
                    self.next_stand_reminder_in_sec = float(rem) if rem is not None and self.stand_reminder_repeat_sec > 0 and self.long_sitting_alert else None
            self._dirty = bool(uid)

    def _rollover_if_needed(self, now_wall=None):
        today = get_vietnam_date_key(now_wall)
        if today != self.date_key:
            if self.uid:
                self._pending_archive = (self.date_key, self.snapshot(now_wall=now_wall))
            self.date_key = today
            self.sitting_seconds = 0.0
            self.standing_seconds = 0.0
            self.moving_seconds = 0.0
            self.bad_posture_seconds = 0.0
            # Continuous sitting cycle & long_sitting_alert are preserved across 00:00
            self._dirty = True

    def pause(self):
        self._last_mono = None

    def pop_pending_archive(self):
        item = self._pending_archive
        self._pending_archive = None
        return item

    def consume_dirty(self):
        was_dirty = self._dirty
        self._dirty = False
        return was_dirty

    def update(self, posture_status, tracking_active, in_zone, verified, camera_error=False, now_mono=None, now_wall=None):
        if now_mono is None:
            now_mono = time.monotonic()
        else:
            now_mono = float(now_mono)

        self._rollover_if_needed(now_wall=now_wall)

        if not verified or not self.uid or camera_error or posture_status == -1:
            self._last_mono = None
            return

        if self._last_mono is None:
            self._last_mono = now_mono
            return

        dt = now_mono - self._last_mono
        self._last_mono = now_mono

        if dt <= 0 or dt > self.max_gap_sec:
            return

        status_num = int(posture_status)
        if status_num != self._last_posture_status:
            self._last_posture_status = status_num
            self._dirty = True

        is_standing = status_num == 5
        is_moving = (not is_standing) and (status_num == 2 or not bool(in_zone))
        is_seated = (not is_standing) and (not is_moving) and status_num in (0, 1, 3, 4) and bool(tracking_active)

        if not (is_standing or is_moving or is_seated):
            return

        if is_seated:
            self.sitting_seconds += dt
            self.continuous_sitting_seconds += dt
            self.continuous_standing_seconds = 0.0
            if status_num in (1, 3):
                self.bad_posture_seconds += dt
                self.continuous_bad_posture_seconds += dt
            else:
                self.continuous_bad_posture_seconds = 0.0

            if self.continuous_sitting_seconds >= self.long_sitting_sec:
                if not self.long_sitting_alert:
                    self._dirty = True
                self.long_sitting_alert = True

        elif is_standing:
            self.standing_seconds += dt
            self.continuous_standing_seconds += dt
            self.continuous_bad_posture_seconds = 0.0
            if self.continuous_standing_seconds >= self.standing_reset_sec:
                if self.continuous_sitting_seconds > 0 or self.long_sitting_alert:
                    self._dirty = True
                self.continuous_sitting_seconds = 0.0
                self.long_sitting_alert = False

        elif is_moving:
            self.moving_seconds += dt
            self.continuous_standing_seconds = 0.0
            self.continuous_bad_posture_seconds = 0.0
            # Brief leaving desk pauses continuousSittingSeconds

        if self.stand_reminder_repeat_sec == 0 or not self.long_sitting_alert:
            self.next_stand_reminder_in_sec = None
        elif is_seated or is_standing:
            if self.next_stand_reminder_in_sec is None:
                self.next_stand_reminder_in_sec = float(self.stand_reminder_repeat_sec)
            else:
                self.next_stand_reminder_in_sec -= dt
                if self.next_stand_reminder_in_sec <= 0:
                    self.next_stand_reminder_in_sec = float(self.stand_reminder_repeat_sec)

    def snapshot(self, now_wall=None):
        wall = time.time() if now_wall is None else (now_wall.timestamp() if isinstance(now_wall, datetime) else float(now_wall))
        next_in = (
            max(0, int(round(self.next_stand_reminder_in_sec)))
            if self.next_stand_reminder_in_sec is not None and self.long_sitting_alert and self.stand_reminder_repeat_sec > 0
            else None
        )
        next_at = (
            datetime.fromtimestamp(wall + next_in, tz=timezone.utc).isoformat().replace("+00:00", "Z")
            if next_in is not None
            else None
        )
        counters = {
            "sittingSeconds": int(self.sitting_seconds),
            "standingSeconds": int(self.standing_seconds),
            "movingSeconds": int(self.moving_seconds),
            "badPostureSeconds": int(self.bad_posture_seconds),
            "continuousSittingSeconds": int(self.continuous_sitting_seconds),
            "continuousStandingSeconds": int(self.continuous_standing_seconds),
            "continuousBadPostureSeconds": int(self.continuous_bad_posture_seconds),
            "nextStandReminderAt": next_at,
            "nextStandReminderInSec": next_in,
        }
        return {
            "uid": self.uid,
            "dateKey": self.date_key,
            "longSittingAlert": bool(self.long_sitting_alert),
            "counters": counters,
            **counters,
        }
