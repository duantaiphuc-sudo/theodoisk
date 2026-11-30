import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import {
  applyMidnightRolloverToTimeStats,
  computePiOnlineStatus,
  DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  evaluatePiTimeSnapshotForDay,
  extractPiHeartbeatMs,
  getVietnamDateKey,
  normalizePiOfflineTimeoutSec,
} from '../src/domain/piLiveness';
import { normalizeTelemetry } from '../src/services/deviceTelemetry';
import { DEFAULT_PI_THRESHOLDS, sanitizeThresholds } from '../src/services/piSettingsService';
import { TimeCounters } from '../src/components/TimeCounters';
import { AlertThresholds, TimeCalculations } from '../src/types';

const baseThresholds: AlertThresholds = {
  ...DEFAULT_PI_THRESHOLDS,
  hrMin: 50,
  hrMax: 110,
  spo2Min: 94,
  incorrectPostureSec: 30,
  longIncorrectSec: 120,
  longSittingSec: 3600,
  standingTargetSec: 300,
  standingResetSec: 300,
  standReminderRepeatSec: 300,
  piOfflineTimeoutSec: 150,
};

describe('Pi offline timer freeze, independent liveness & Asia/Ho_Chi_Minh midnight rollover', () => {
  it('1. extractPiHeartbeatMs ignores Web cleared_at placeholders and requires genuine Pi timestamps', () => {
    const clearedDoc = {
      posture_status: -1,
      posture_label: 'Chưa có dữ liệu',
      source: 'Đã xóa dữ liệu trên Firebase',
      cleared_at: '2026-11-29T10:00:00.000Z',
      timestamp: '2026-11-29T10:00:00.000Z',
    };
    expect(extractPiHeartbeatMs(clearedDoc)).toBeNull();

    const clearedThenNewPiHeartbeat = {
      ...clearedDoc,
      heartbeatAt: '2026-11-29T10:05:00.000Z',
    };
    expect(extractPiHeartbeatMs(clearedThenNewPiHeartbeat)).toBe(Date.parse('2026-11-29T10:05:00.000Z'));

    const missingTsTelemetry = normalizeTelemetry({ posture_status: 0, bpm: 75, spo2: 98 }, 'Pi 4');
    expect(missingTsTelemetry.piTimestampValid).toBe(false);
    expect(missingTsTelemetry.timestamp).toBe('');
    expect(missingTsTelemetry.isStale).toBe(true);
  });

  it('2. Default timeout is 150s (safe for 60s Pi heartbeat) and supports custom configuration', () => {
    expect(DEFAULT_PI_OFFLINE_TIMEOUT_SEC).toBe(150);
    expect(sanitizeThresholds({}).piOfflineTimeoutSec).toBe(150);
    expect(sanitizeThresholds({ piOfflineTimeoutSec: 45 }).piOfflineTimeoutSec).toBe(45);
    expect(normalizePiOfflineTimeoutSec(5)).toBe(10); // Clamped to min 10s

    const nowMs = Date.parse('2026-11-29T10:02:00.000Z');
    const hb65sAgo = nowMs - 65_000;
    const hb160sAgo = nowMs - 160_000;

    // 65s old heartbeat with 150s default timeout -> still ONLINE (avoids false disconnects)
    expect(computePiOnlineStatus({ lastPiTimestampMs: hb65sAgo, nowMs, timeoutSec: 150 }).isPiOnline).toBe(true);
    // 160s old heartbeat with 150s default timeout -> OFFLINE
    expect(computePiOnlineStatus({ lastPiTimestampMs: hb160sAgo, nowMs, timeoutSec: 150 }).isPiOnline).toBe(false);
    // Custom 45s timeout marks 65s old heartbeat as OFFLINE
    expect(computePiOnlineStatus({ lastPiTimestampMs: hb65sAgo, nowMs, timeoutSec: 45 }).isPiOnline).toBe(false);
    // Simulation mode always stays active for local Web testing
    expect(computePiOnlineStatus({ lastPiTimestampMs: null, nowMs, isSimulating: true }).isPiOnline).toBe(true);
  });

  it('3. WAIT_LOGIN with fresh Pi heartbeat keeps Pi online while locking personal biometric values', () => {
    const nowMs = Date.now();
    const waitLoginTelemetry = normalizeTelemetry(
      {
        status: 'WAIT_LOGIN',
        posture_status: -1,
        posture_label: 'Chờ xác thực khuôn mặt',
        tracking_active: false,
        is_in_zone: false,
        heartbeatAt: new Date(nowMs - 20_000).toISOString(),
      },
      'Pi 4',
      150
    );

    expect(waitLoginTelemetry.piTimestampValid).toBe(true);
    expect(waitLoginTelemetry.isStale).toBe(false);
    expect(waitLoginTelemetry.postureStatus).toBe(-1);
    expect(waitLoginTelemetry.bpm).toBe(0);
    expect(waitLoginTelemetry.spo2).toBe(0);
    expect(waitLoginTelemetry.faceVerified).toBe(false);

    const liveness = computePiOnlineStatus({
      lastPiTimestampMs: Date.parse(waitLoginTelemetry.piHeartbeatAt!),
      nowMs,
      timeoutSec: 150,
      isSimulating: false,
    });
    expect(liveness.isPiOnline).toBe(true);
  });

  it('4. Reloading page with stale snapshot marks telemetry stale and Pi offline immediately', () => {
    const fiveMinutesAgoIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const staleTelemetry = normalizeTelemetry(
      {
        posture_status: 0,
        bpm: 78,
        spo2: 98,
        timestamp: fiveMinutesAgoIso,
      },
      'Pi 4',
      150
    );

    expect(staleTelemetry.isStale).toBe(true);
    expect(staleTelemetry.packetAgeSeconds).toBeGreaterThanOrEqual(299);
    expect(
      computePiOnlineStatus({
        lastPiTimestampMs: Date.parse(fiveMinutesAgoIso),
        timeoutSec: 150,
        isSimulating: false,
      }).isPiOnline
    ).toBe(false);
  });

  it('5. TimeCounters freezes counters and pauses countdown when Pi is offline in same day', () => {
    const stats: TimeCalculations = {
      sittingSeconds: 4200,
      standingSeconds: 300,
      movingSeconds: 120,
      badPostureSeconds: 15,
      continuousSittingSeconds: 3900,
      continuousStandingSeconds: 0,
      nextStandReminderInSec: 145,
      nextStandReminderAt: new Date(Date.now() + 145_000).toISOString(),
    };

    const htmlOffline = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: stats,
        thresholds: baseThresholds,
        onResetTimers: () => {},
        hasData: true,
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 145,
        nextStandReminderAt: stats.nextStandReminderAt,
        isSimulating: false,
        isPiOnline: false,
        hasTodayPiData: true,
        waitingForTodayData: false,
        lastPiSyncAt: '14:20:00',
      })
    );

    expect(htmlOffline).toContain('Dữ liệu gần nhất');
    expect(htmlOffline).toContain('01:10:00'); // 4200s frozen sitting
    expect(htmlOffline).toContain('Tạm dừng — Raspberry Pi ngoại tuyến');
    expect(htmlOffline).not.toContain('Nhắc lại sau:');

    const htmlNoDocYet = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: {
          sittingSeconds: 0,
          standingSeconds: 0,
          movingSeconds: 0,
          badPostureSeconds: 0,
          continuousSittingSeconds: 0,
          continuousStandingSeconds: 0,
        },
        thresholds: baseThresholds,
        onResetTimers: () => {},
        hasData: false,
        isSimulating: false,
        isPiOnline: false,
        hasTodayPiData: false,
        waitingForTodayData: false,
      })
    );
    expect(htmlNoDocYet).toContain('Đang chờ dữ liệu bộ đếm từ Raspberry Pi');
    expect(htmlNoDocYet).toContain('--:--:--');
  });

  it('6. Midnight rollover (00:00 Asia/Ho_Chi_Minh) resets daily totals, preserves continuousSittingSeconds/longSittingAlert, and waits for today', () => {
    // 2026-11-29T16:59:59Z == 2026-11-29 23:59:59 Asia/Ho_Chi_Minh
    expect(getVietnamDateKey('2026-11-29T16:59:59.000Z')).toBe('2026-11-29');
    // 2026-11-29T17:00:00Z == 2026-11-30 00:00:00 Asia/Ho_Chi_Minh
    expect(getVietnamDateKey('2026-11-29T17:00:00.000Z')).toBe('2026-11-30');

    const prevStats: TimeCalculations = {
      sittingSeconds: 18000,
      standingSeconds: 1200,
      movingSeconds: 900,
      badPostureSeconds: 45,
      continuousSittingSeconds: 4100,
      continuousStandingSeconds: 0,
      nextStandReminderAt: '2026-11-29T17:03:00.000Z',
      nextStandReminderInSec: 180,
    };

    const rolled = applyMidnightRolloverToTimeStats(prevStats);
    expect(rolled.sittingSeconds).toBe(0);
    expect(rolled.standingSeconds).toBe(0);
    expect(rolled.movingSeconds).toBe(0);
    expect(rolled.badPostureSeconds).toBe(0);
    expect(rolled.continuousSittingSeconds).toBe(4100);
    expect(rolled.nextStandReminderInSec).toBe(180);

    const midnightPlus5MinMs = Date.parse('2026-11-29T17:05:00.000Z'); // 00:05 VN on 2026-11-30
    const yesterdayEval = evaluatePiTimeSnapshotForDay({
      snapshotDateKey: '2026-11-29',
      snapshotUpdatedAtMs: Date.parse('2026-11-29T16:50:00.000Z'), // 23:50 VN yesterday
      nowMs: midnightPlus5MinMs,
    });
    expect(yesterdayEval.acceptDailyTotals).toBe(false);
    expect(yesterdayEval.waitingForTodayData).toBe(true);
    expect(yesterdayEval.hasTodayPiData).toBe(false);
    expect(yesterdayEval.preserveContinuousCycleFromYesterday).toBe(true);

    const htmlWaitingToday = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: rolled,
        thresholds: baseThresholds,
        onResetTimers: () => {},
        hasData: true,
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 180,
        isSimulating: false,
        isPiOnline: false,
        hasTodayPiData: false,
        waitingForTodayData: true,
      })
    );
    expect(htmlWaitingToday).toContain('Đang chờ dữ liệu hôm nay');
    expect(htmlWaitingToday).toContain('00:00:00');
    expect(htmlWaitingToday).toContain('01:08:20'); // 4100s continuousSittingSeconds preserved across 00:00!
    expect(htmlWaitingToday).toContain('Tạm dừng — Raspberry Pi ngoại tuyến');
  });
});
