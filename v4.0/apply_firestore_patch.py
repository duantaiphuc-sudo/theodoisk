
#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""Tạo mainnew_sync_optimized.py từ mainnew_sync.py.
Không sửa file gốc và không truy cập GitHub.
"""

from pathlib import Path
import py_compile
import threading
import time

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "mainnew_sync.py"
OUTPUT = ROOT / "mainnew_sync_optimized.py"

NEW_CLASS = r'''
class FirebasePublisher:
    """Firestore: state events + vital changes + 60s heartbeat."""

    EVENT_MIN_SECONDS = 1.0
    HEALTH_MIN_SECONDS = 15.0
    HEARTBEAT_SECONDS = 60.0
    HR_DELTA = 3.0
    SPO2_DELTA = 1.0
    MAX_RETRY_SECONDS = 60.0

    STATE_KEYS = (
        "posture_status",
        "posture_label",
        "is_in_zone",
        "tracking_active",
        "userId",
    )

    def __init__(self, manager, face_controller=None):
        self.manager = manager
        self.face_controller = face_controller
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.state = None
        self.running = False
        self.thread = None

        self.last_ok = 0.0
        self.last_error = 0.0
        self.last_health_ok = 0.0
        self.last_sent = None
        self.retry_until = 0.0
        self.failures = 0
        self.write_count = 0

    def update(self, state):
        # Chỉ lưu snapshot mới nhất; không gọi Firestore tại đây.
        with self.lock:
            self.state = dict(state)
            self.wake.set()

    def start(self):
        if self.running:
            return

        self.running = True
        self.wake.clear()
        self.thread = threading.Thread(
            target=self._loop,
            name="firebase-publisher",
            daemon=True,
        )
        self.thread.start()

    @staticmethod
    def _number(value):
        try:
            result = float(value)
        except (TypeError, ValueError, OverflowError):
            return 0.0

        return (
            result
            if 0.0 < result < float("inf")
            else 0.0
        )

    def _authorized_state(self, state):
        # Giữ nguyên điều kiện bảo vệ FaceController.
        if self.face_controller is None:
            return state

        uid = state.get("userId")

        if self.face_controller.authorized_session(uid):
            return state

        return {
            "userId": None,
            "posture_status": STATUS_UNKNOWN,
            "posture_label": "Chưa xác thực khuôn mặt",
            "is_in_zone": False,
            "tracking_active": False,
            "bpm": 0.0,
            "spo2": 0.0,
        }

    def _reason(self, current, now):
        previous = self.last_sent

        if previous is None:
            return "INITIAL"

        elapsed = now - self.last_ok

        # Gộp các thay đổi quá gần nhau.
        if elapsed < self.EVENT_MIN_SECONDS:
            return None

        # Tư thế, trạng thái theo dõi và UID thay đổi.
        if any(
            current.get(key) != previous.get(key)
            for key in self.STATE_KEYS
        ):
            return "STATE_CHANGED"

        # HR/SpO2 chuyển hợp lệ <-> không hợp lệ.
        for key in ("bpm", "spo2"):
            old_valid = self._number(
                previous.get(key)
            ) > 0.0
            new_valid = self._number(
                current.get(key)
            ) > 0.0

            if old_valid != new_valid:
                return "VITAL_VALIDITY_CHANGED"

        # Thay đổi sinh hiệu đủ lớn, giới hạn tần suất.
        health_elapsed = now - self.last_health_ok

        if health_elapsed >= self.HEALTH_MIN_SECONDS:
            bpm_delta = abs(
                self._number(current.get("bpm"))
                - self._number(previous.get("bpm"))
            )

            spo2_delta = abs(
                self._number(current.get("spo2"))
                - self._number(previous.get("spo2"))
            )

            if (
                bpm_delta >= self.HR_DELTA
                or spo2_delta >= self.SPO2_DELTA
            ):
                return "VITAL_CHANGED"

        # Báo còn hoạt động sau 60 giây không có lần ghi.
        if elapsed >= self.HEARTBEAT_SECONDS:
            return "HEARTBEAT"

        return None

    def _health_changed(self, current, previous):
        if previous is None:
            return True

        return any(
            self._number(current.get(key))
            != self._number(previous.get(key))
            for key in ("bpm", "spo2")
        )

    def _write(self, state):
        # Không bật face auth: giữ đường ghi FirebaseManager.
        if self.face_controller is None:
            return self.manager.safe_update_runtime(
                posture_status=state["posture_status"],
                posture_label=state["posture_label"],
                is_in_zone=state["is_in_zone"],
                tracking_active=state["tracking_active"],
                bpm=state["bpm"],
                spo2=state["spo2"],
            )

        # Có face auth: giữ userId và schema ban đầu.
        from firebase_admin import firestore

        self.manager.doc_ref.set(
            {
                "userId": state.get("userId"),
                "posture_status": int(
                    state["posture_status"]
                ),
                "posture_label": str(
                    state["posture_label"]
                ),
                "is_in_zone": bool(
                    state["is_in_zone"]
                ),
                "tracking_active": bool(
                    state["tracking_active"]
                ),
                "bpm": float(state["bpm"]),
                "heart_rate": float(state["bpm"]),
                "spo2": float(state["spo2"]),
                "timestamp": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
        )
        return True

    def _loop(self):
        while self.running:
            # Lấy snapshot mới nhất một cách thread-safe.
            with self.lock:
                self.wake.clear()
                current = (
                    dict(self.state)
                    if self.state is not None
                    else None
                )

            if current is None:
                self.wake.wait(timeout=0.5)
                continue

            now = time.monotonic()

            # Không bỏ qua backoff chỉ vì có snapshot mới.
            if now < self.retry_until:
                self.wake.wait(
                    timeout=min(
                        0.5,
                        self.retry_until - now,
                    )
                )
                continue

            try:
                current = self._authorized_state(current)
                reason = self._reason(current, now)

                if reason is None:
                    self.wake.wait(timeout=0.5)
                    continue

                ok = self._write(current)

                if not ok:
                    raise RuntimeError(
                        "Firebase write returned False"
                    )

                done = time.monotonic()

                if self._health_changed(
                    current, self.last_sent
                ):
                    self.last_health_ok = done

                self.last_sent = dict(current)
                self.last_ok = done
                self.failures = 0
                self.retry_until = 0.0
                self.write_count += 1

                print(
                    "[FIREBASE] "
                    f"reason={reason} "
                    f"writes={self.write_count}",
                    flush=True,
                )

            except Exception as exc:
                import random

                self.last_error = time.monotonic()
                self.failures += 1

                base = max(
                    1.0,
                    float(FIREBASE_RETRY_SECONDS),
                )

                delay = min(
                    self.MAX_RETRY_SECONDS,
                    base * (
                        2 ** min(self.failures - 1, 6)
                    ),
                )

                delay *= random.uniform(0.85, 1.15)
                self.retry_until = (
                    time.monotonic() + delay
                )

                print(
                    "[FIREBASE ERROR] "
                    f"{exc!r} "
                    f"retry_in={delay:.1f}s",
                    flush=True,
                )

    def stop(self):
        self.running = False
        self.wake.set()

        if self.thread is not None:
            self.thread.join(timeout=5.0)

            if self.thread.is_alive():
                print(
                    "[FIREBASE] Publisher is still stopping",
                    flush=True,
                )
            else:
                self.thread = None
'''

START = "class FirebasePublisher:"
END = (
    "\n\n# ============================================================"
    "\n# LOCAL DISPLAY"
)


def main():
    if not SOURCE.is_file():
        raise SystemExit(
            f"Không tìm thấy file gốc: {SOURCE}"
        )

    original = SOURCE.read_text(encoding="utf-8")

    if original.count(START) != 1:
        raise SystemExit(
            "Không tìm thấy đúng một FirebasePublisher."
        )

    if original.count(END) != 1:
        raise SystemExit(
            "Không tìm thấy điểm kết thúc FirebasePublisher."
        )

    start = original.index(START)
    end = original.index(END, start)

    modified = (
        original[:start]
        + NEW_CLASS.strip()
        + original[end:]
    )

    # Đánh dấu cấu hình cũ không còn được sử dụng.
    modified = modified.replace(
        "FIREBASE_PUSH_INTERVAL = 2.0",
        "# FIREBASE_PUSH_INTERVAL: replaced by event policy",
        1,
    )

    # Kiểm tra cú pháp trước khi xuất file mới.
    compile(
        modified,
        str(OUTPUT),
        "exec",
    )

    if OUTPUT.exists():
        raise SystemExit(
            f"File {OUTPUT.name} đã tồn tại. "
            "Không tự ghi đè; hãy kiểm tra trước."
        )

    OUTPUT.write_text(
        modified,
        encoding="utf-8",
    )

    py_compile.compile(
        str(OUTPUT),
        doraise=True,
    )

    print("Đã tạo:", OUTPUT)
    print("File mainnew_sync.py gốc không thay đổi.")

    # Kiểm thử logic chọn sự kiện không cần Firebase.
    namespace = {
        "threading": threading,
        "time": time,
    }

    exec(
        compile(
            NEW_CLASS,
            "<publisher-test>",
            "exec",
        ),
        namespace,
    )

    publisher_cls = namespace["FirebasePublisher"]
    publisher = publisher_cls(manager=object())

    baseline = {
        "posture_status": 0,
        "posture_label": "Đúng",
        "is_in_zone": True,
        "tracking_active": True,
        "userId": None,
        "bpm": 79.0,
        "spo2": 98.0,
    }

    publisher.last_sent = baseline.copy()
    publisher.last_ok = 100.0
    publisher.last_health_ok = 100.0

    assert publisher._reason(
        baseline, 110.0
    ) is None

    assert publisher._reason(
        dict(baseline, posture_status=1),
        110.0,
    ) == "STATE_CHANGED"

    assert publisher._reason(
        dict(baseline, bpm=83.0),
        110.0,
    ) is None

    assert publisher._reason(
        dict(baseline, bpm=83.0),
        116.0,
    ) == "VITAL_CHANGED"

    assert publisher._reason(
        dict(baseline, bpm=0.0),
        105.0,
    ) == "VITAL_VALIDITY_CHANGED"

    assert publisher._reason(
        baseline, 161.0
    ) == "HEARTBEAT"

    print("PASS: các điều kiện gửi cơ bản.")


if __name__ == "__main__":
    main()
