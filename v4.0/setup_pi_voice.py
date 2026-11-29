#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Safely install Office Health startup/face voice hooks on Raspberry Pi 4.

Usage:
    cd /home/admin/Desktop/office_health/v4.0
    python3 setup_pi_voice.py

Put your voice MP3 files into v4.0/audio/ before running. This patch only
changes main.py and speaker_manager.py (after backups); no Firestore/AI changes.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import tempfile
import unicodedata
from datetime import datetime
from pathlib import Path


def fail(message: str) -> None:
    raise RuntimeError(message)


def replace_one(source: str, old: str, new: str, what: str) -> str:
    count = source.count(old)
    if count != 1:
        fail(f"{what}: can tim 1 vi tri, nhung thay {count}. Khong sua file.")
    return source.replace(old, new, 1)


def patch_speaker(source: str) -> str:
    start = source.find('    AUDIO_FILES = (')
    if start < 0:
        fail('speaker_manager.py: khong tim thay AUDIO_FILES.')
    end = source.find('\n    )', start)
    if end < 0:
        fail('speaker_manager.py: khong tim thay cuoi AUDIO_FILES.')
    block = source[start:end]
    add = [f for f in ('device_starting.mp3', 'face_verifying.mp3', 'face_failed.mp3')
           if f'"{f}"' not in block]
    if add:
        insertion = ''.join(f'        "{f}",\n' for f in add)
        source = replace_one(source, '    AUDIO_FILES = (\n',
                             '    AUDIO_FILES = (\n' + insertion,
                             'AUDIO_FILES')

    methods = {
        'alert_device_starting': 'device_starting.mp3',
        'alert_face_verifying': 'face_verifying.mp3',
        'alert_face_verify_failed': 'face_failed.mp3',
    }
    additions = []
    for method, filename in methods.items():
        if f'def {method}(' not in source:
            additions.append(f'    def {method}(self): return self.play("{filename}")\n')
    if additions:
        source = replace_one(source, '    # Face / camera\n',
                             '    # Face / camera\n' + ''.join(additions),
                             'SpeakerManager face methods')
    return source


def patch_main(source: str) -> str:
    if '    last_face_failure_epoch = None' not in source:
        source = replace_one(source,
                             '    last_face_status = None\n',
                             '    last_face_status = None\n    last_face_failure_epoch = None\n',
                             'main.py face state variable')

    if 'speaker.alert_device_starting()' not in source:
        source = replace_one(
            source,
            '        speaker = SpeakerManager(volume=1.0)\n',
            '        speaker = SpeakerManager(volume=1.0)\n'
            '        # Startup voice: once each time main.py starts.\n'
            '        if speaker.ready and speaker.has_audio("device_starting.mp3"):\n'
            '            speaker.alert_device_starting()\n',
            'main.py speaker initialization')

    if 'speaker.alert_face_verifying()' not in source:
        source = replace_one(
            source,
            '                current_face_status = str(face_state.get("status", "UNKNOWN"))\n',
            '                current_face_status = str(face_state.get("status", "UNKNOWN"))\n'
            '                # Speak on explicit verification start, not on automatic\n'
            '                # background re-verification retries.\n'
            '                if (current_face_status == "VERIFYING"\n'
            '                        and last_face_status != "VERIFYING"\n'
            '                        and face_state.get("reason") != "AUTO_RETURN"\n'
            '                        and pref_mgr.get("voiceAlertEnabled")):\n'
            '                    speaker.alert_face_verifying()\n',
            'main.py current_face_status')

    if 'speaker.alert_face_verify_failed()' not in source:
        old_failure = (
            '                # Khong bao nguoi la khi camera khong thay nguoi / nguoi ra khoi vung.\n'
            '                absent_now = raw_posture in ("ABSENT", "NGOAI VUNG GIAM SAT")\n'
            '                if (current_face_status in ("VERIFY_FAILED", "REVERIFY_REQUIRED")\n'
            '                        and not absent_now\n'
            '                        and last_face_status not in ("VERIFY_FAILED", "REVERIFY_REQUIRED")\n'
            '                        and pref_mgr.get(\'voiceAlertEnabled\')):\n'
            '                    speaker.alert_stranger_detected()\n'
        )
        new_failure = (
            '                # A manual failed match means WAIT_LOGIN + reason=VERIFY_FAILED.\n'
            '                # Do not call a bad angle/light a stranger.\n'
            '                face_reason = str(face_state.get("reason") or "")\n'
            '                face_epoch = face_state.get("epoch")\n'
            '                if (current_face_status == "WAIT_LOGIN"\n'
            '                        and face_reason == "VERIFY_FAILED"\n'
            '                        and face_epoch != last_face_failure_epoch\n'
            '                        and pref_mgr.get("voiceAlertEnabled")):\n'
            '                    speaker.alert_face_verify_failed()\n'
            '                    last_face_failure_epoch = face_epoch\n'
        )
        # If upstream code changed, stop rather than risk duplicate voices.
        source = replace_one(source, old_failure, new_failure,
                             'main.py replace old stranger warning')
    return source


def sha256(path: Path) -> bytes:
    h = hashlib.sha256()
    with path.open('rb') as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b''):
            h.update(chunk)
    return h.digest()


def find_filename(directory: Path, wanted: str) -> Path | None:
    wanted = unicodedata.normalize('NFC', wanted).casefold()
    for item in directory.iterdir():
        if item.is_file() and unicodedata.normalize('NFC', item.name).casefold() == wanted:
            return item
    return None


def copy_new_audio(audio_dir: Path) -> None:
    audio_dir.mkdir(exist_ok=True)
    now = datetime.now().strftime('%Y%m%d-%H%M%S')
    mappings = {
        'Đang xác thực khuôn mặt.mp3': 'face_verifying.mp3',
        'xác thực khuôn mặt thành công.mp3': 'face_verified.mp3',
        'xác thực thất bại, vui lòng thử lại.mp3': 'face_failed.mp3',
    }
    for original, target_name in mappings.items():
        source = find_filename(audio_dir, original)
        target = audio_dir / target_name
        if source is None:
            continue
        if source.stat().st_size < 1024:
            print(f'[WARN] {source.name}: {source.stat().st_size} bytes - FILE RONG/LOI; khong chep.')
            continue
        if target.exists() and target.stat().st_size >= 1024 and sha256(source) == sha256(target):
            print(f'[OK] {target_name} da giong file nguon.')
            continue
        if target.exists():
            backup = target.with_name(f'{target.name}.bak-{now}')
            shutil.copy2(target, backup)
            print(f'[BACKUP AUDIO] {backup.name}')
        shutil.copy2(source, target)
        print(f'[COPY] {source.name} -> {target.name}')

    print('\nMP3 status:')
    for target_name in ('device_starting.mp3', 'face_verifying.mp3',
                        'face_verified.mp3', 'face_failed.mp3'):
        target = audio_dir / target_name
        if target.is_file() and target.stat().st_size >= 1024:
            print(f'  OK      {target_name}: {target.stat().st_size} bytes')
        elif target.is_file():
            print(f'  INVALID {target_name}: {target.stat().st_size} bytes (tai lai MP3)')
        else:
            print(f'  MISSING {target_name}')
    print('\nNote: ten soundoftext.*.mp3 khong duoc tu dong doi sang startup;')
    print('chi doi thanh audio/device_starting.mp3 neu da NGHE va xac nhan dung noi dung.\n')


def atomic_write(path: Path, content: str) -> None:
    mode = path.stat().st_mode
    fd, tmp_name = tempfile.mkstemp(prefix=f'.{path.name}.', dir=str(path.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def main() -> int:
    parser = argparse.ArgumentParser(description='Install new Office Health face/startup audio events.')
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parent,
                        help='v4.0 directory (default: script directory)')
    args = parser.parse_args()
    root = args.root.expanduser().resolve()
    main_path = root / 'main.py'
    speaker_path = root / 'speaker_manager.py'
    for path in (main_path, speaker_path):
        if not path.is_file():
            fail(f'Khong tim thay {path}; can dat script trong thu muc v4.0.')

    originals = {p: p.read_text(encoding='utf-8') for p in (main_path, speaker_path)}
    modified = {
        main_path: patch_main(originals[main_path]),
        speaker_path: patch_speaker(originals[speaker_path]),
    }
    for path, candidate in modified.items():
        compile(candidate, str(path), 'exec')
    print(f'[PREFLIGHT] Python syntax OK: {main_path.name}, {speaker_path.name}')

    stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    updated = [(p, s) for p, s in modified.items() if s != originals[p]]
    backups = {}
    try:
        for path, content in updated:
            backup = path.with_name(f'{path.name}.bak-{stamp}')
            shutil.copy2(path, backup)
            backups[path] = backup
            atomic_write(path, content)
            print(f'[PATCH] {path.name} (backup: {backup.name})')
    except Exception:
        for path, backup in backups.items():
            shutil.copy2(backup, path)
        raise
    if not updated:
        print('[OK] Code da cap nhat tu truoc - khong sua lap.')

    copy_new_audio(root / 'audio')
    print('[DONE] Kiem tra them: python3 -m py_compile main.py speaker_manager.py')
    print('[DONE] Kich hoat: sudo systemctl restart office-health.service')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (RuntimeError, OSError, SyntaxError) as exc:
        print(f'[ERROR] {exc}', file=sys.stderr)
        sys.exit(1)
