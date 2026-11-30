import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  advanceActivityTimeStats,
  applyMidnightRolloverToTimeStats,
  buildFallbackStorageKey,
  clearSameDayFallbackStats,
  computePiOnlineStatus,
  computeTelemetryFreshness,
  DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  DEFAULT_TELEMETRY_FRESHNESS_SEC,
  EMPTY_TIME_STATS,
  evaluatePiTimeSnapshot,
  getVietnamDateKey,
  loadSameDayFallbackStats,
  normalizeTelemetryFreshnessSec,
  releaseFallbackTickLock,
  saveSameDayFallbackStats,
  tryAcquireFallbackTickLock,
} from '../src/domain/piLiveness';
import { normalizeTelemetry } from '../src/services/deviceTelemetry';
import { DEFAULT_PI_THRESHOLDS, sanitizeThresholds } from '../src/services/piSettingsService';
import { TimeCounters } from '../src/components/TimeCounters';
import { TelemetryDebugPanel, TelemetryDebugData } from '../src/components/TelemetryDebugPanel';
import { AlertSettingsModal } from '../src/components/AlertSettingsModal';
import { AlertThresholds, HealthTelemetry, TimeCalculations } from '../src/types';

const thresholds: AlertThresholds = {
  ...DEFAULT_PI_THRESHOLDS,
  incorrectPostureSec: 30,
  longIncorrectSec: 120,
  longSittingSec: 3600,
  standingTargetSec: 300,
  standingResetSec: 300,
  standReminderRepeatSec: 300,
  piOfflineTimeoutSec: 150,
  telemetryFreshnessSec: 15,
};

function makeTelemetry(overrides: Partial<HealthTelemetry> = {}): HealthTelemetry {
  return {
    bpm: 74,
    spo2: 98,
    postureStatus: 0,
    postureLabel: 'Đúng',
    trackingActive: true,
    inZone: true,
    timestamp: new Date().toISOString(),
    source: 'Pi 4 - pi4_node_1',
    confidence: 95,
    faceVerified: true,
    isStale: false,
    ...overrides,
  };
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe('Web Office Health 26-case regression suite (Bug 1 + Bug 2)', () => {
  const originalLocalStorage = (globalThis as any).localStorage;

  beforeEach(() => {
    (globalThis as any).localStorage = createMemoryStorage();
  });

  afterEach(() => {
    (globalThis as any).localStorage = originalLocalStorage;
  });

  // =========================================================================
  // BUG 2 FIX: Real Pi online & fresh without office_health_time/{uid}
  // =========================================================================

  it('Case 1: Pi online + verified + sitting GOOD (0) increments sittingSeconds and continuousSittingSeconds in Web fallback', () => {
    const res = advanceActivityTimeStats(
      EMPTY_TIME_STATS,
      makeTelemetry({ postureStatus: 0, trackingActive: true, inZone: true }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(res.didAdvance).toBe(true);
    expect(res.nextStats.sittingSeconds).toBe(1);
    expect(res.nextStats.continuousSittingSeconds).toBe(1);
    expect(res.nextStats.standingSeconds).toBe(0);
    expect(res.nextStats.movingSeconds).toBe(0);
    expect(res.nextStats.badPostureSeconds).toBe(0);
  });

  it('Case 2: Pi online + verified + sitting BAD (1) increments sittingSeconds, continuousSittingSeconds, daily badPostureSeconds, and continuousBadPostureSeconds', () => {
    let stats = { ...EMPTY_TIME_STATS };
    for (let i = 0; i < 30; i++) {
      const r = advanceActivityTimeStats(
        stats,
        makeTelemetry({ postureStatus: 1, trackingActive: true, inZone: true }),
        thresholds,
        {
          isSimulating: false,
          isPiOnline: true,
          isTelemetryFresh: true,
          isFaceVerified: true,
          isCameraError: false,
          piCounterAuthoritativeActive: false,
        }
      );
      stats = r.nextStats;
      if (i === 29) {
        expect(r.reachedBadPostureThreshold).toBe(true);
      }
    }
    expect(stats.sittingSeconds).toBe(30);
    expect(stats.continuousSittingSeconds).toBe(30);
    expect(stats.badPostureSeconds).toBe(30);
    expect(stats.continuousBadPostureSeconds).toBe(30);
  });

  it('Case 3: Pi online + verified + STAND (5) increments standingSeconds and continuousStandingSeconds', () => {
    const normalized = normalizeTelemetry(
      { posture_status: 5, posture_label: 'Đứng / Không ngồi', is_in_zone: true, tracking_active: true, timestamp: new Date().toISOString() },
      'Pi 4'
    );
    expect(normalized.postureStatus).toBe(5);
    const res = advanceActivityTimeStats(
      { ...EMPTY_TIME_STATS, sittingSeconds: 100, continuousSittingSeconds: 100 },
      normalized,
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(res.didAdvance).toBe(true);
    expect(res.nextStats.standingSeconds).toBe(1);
    expect(res.nextStats.continuousStandingSeconds).toBe(1);
    expect(res.nextStats.sittingSeconds).toBe(100);
  });

  it('Case 4: Pi online + verified + ABSENT (posture_status=2, tracking_active=false) increments movingSeconds', () => {
    const normalized = normalizeTelemetry(
      { posture_status: 2, posture_label: 'Vắng / Không phát hiện', is_in_zone: false, tracking_active: false, timestamp: new Date().toISOString() },
      'Pi 4'
    );
    expect(normalized.postureStatus).toBe(2);
    expect(normalized.rawTrackingActive).toBe(false);

    const res = advanceActivityTimeStats(EMPTY_TIME_STATS, normalized, thresholds, {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
    });
    expect(res.didAdvance).toBe(true);
    expect(res.nextStats.movingSeconds).toBe(1);
    expect(res.nextStats.sittingSeconds).toBe(0);
    expect(res.nextStats.standingSeconds).toBe(0);
  });

  it('Case 5: Out-of-zone seated (inZone=false) increments movingSeconds rather than sittingSeconds', () => {
    const res = advanceActivityTimeStats(
      EMPTY_TIME_STATS,
      makeTelemetry({ postureStatus: 0, inZone: false, trackingActive: true }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(res.didAdvance).toBe(true);
    expect(res.nextStats.movingSeconds).toBe(1);
    expect(res.nextStats.sittingSeconds).toBe(0);
  });

  // =========================================================================
  // BUG 1 FIX: Strict freeze when Pi offline / stale / unverified / camera error
  // =========================================================================

  it('Case 6: Telemetry freshness defaults to 15s (range 5..300s) and freezes immediately past 15s even while Pi 150s heartbeat is still online', () => {
    expect(DEFAULT_TELEMETRY_FRESHNESS_SEC).toBe(15);
    expect(normalizeTelemetryFreshnessSec(undefined)).toBe(15);
    expect(normalizeTelemetryFreshnessSec(2)).toBe(5);
    expect(normalizeTelemetryFreshnessSec(999)).toBe(300);

    const nowMs = Date.parse('2026-11-30T08:00:00.000Z');
    const pkt16sAgo = nowMs - 16_000;

    const liveness = computePiOnlineStatus({ lastPiTimestampMs: pkt16sAgo, nowMs, timeoutSec: 150 });
    const freshness = computeTelemetryFreshness({ lastTelemetryMs: pkt16sAgo, nowMs, freshnessSec: 15 });

    expect(liveness.isPiOnline).toBe(true);
    expect(freshness.isTelemetryFresh).toBe(false);

    const prev: TimeCalculations = { ...EMPTY_TIME_STATS, sittingSeconds: 45, continuousSittingSeconds: 45 };
    const step = advanceActivityTimeStats(prev, makeTelemetry(), thresholds, {
      isSimulating: false,
      isPiOnline: liveness.isPiOnline,
      isTelemetryFresh: freshness.isTelemetryFresh,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
    });
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats).toEqual(prev);
  });

  it('Case 7: Pi offline past 150s freezes timers and keeps last known daily data', () => {
    const nowMs = Date.parse('2026-11-30T08:05:00.000Z');
    const hb155sAgo = nowMs - 155_000;
    const liveness = computePiOnlineStatus({ lastPiTimestampMs: hb155sAgo, nowMs, timeoutSec: DEFAULT_PI_OFFLINE_TIMEOUT_SEC });
    expect(liveness.isPiOnline).toBe(false);

    const prev: TimeCalculations = { ...EMPTY_TIME_STATS, sittingSeconds: 1200, standingSeconds: 180 };
    const step = advanceActivityTimeStats(prev, makeTelemetry(), thresholds, {
      isSimulating: false,
      isPiOnline: false,
      isTelemetryFresh: false,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
    });
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats.sittingSeconds).toBe(1200);
    expect(step.nextStats.standingSeconds).toBe(180);
  });

  it('Case 8: WAIT_LOGIN or unverified face session freezes all activity timers even if Pi heartbeat is fresh', () => {
    const prev: TimeCalculations = { ...EMPTY_TIME_STATS, sittingSeconds: 200 };
    const step = advanceActivityTimeStats(prev, makeTelemetry(), thresholds, {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: false,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
    });
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats.sittingSeconds).toBe(200);
  });

  it('Case 9: Camera error (-1 / Lỗi AI) freezes timers immediately without counting sitting/standing/moving', () => {
    const prev: TimeCalculations = { ...EMPTY_TIME_STATS, sittingSeconds: 300 };
    const step = advanceActivityTimeStats(
      prev,
      makeTelemetry({ postureStatus: -1, postureLabel: 'Lỗi kết nối Camera', trackingActive: false }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: true,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats.sittingSeconds).toBe(300);
  });

  it('Case 10: VERIFYING posture (-1) freezes timers without losing accumulated totals', () => {
    const prev: TimeCalculations = { ...EMPTY_TIME_STATS, sittingSeconds: 500 };
    const step = advanceActivityTimeStats(
      prev,
      makeTelemetry({ postureStatus: -1, postureLabel: 'Đang xác nhận tư thế' }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats.sittingSeconds).toBe(500);
  });

  it('Case 11: Stale F5 reload telemetry packet (>150s old) normalizes with isStale=true and fails freshness check', () => {
    const staleTs = new Date(Date.now() - 240_000).toISOString();
    const t = normalizeTelemetry({ posture_status: 1, bpm: 88, spo2: 97, timestamp: staleTs }, 'Pi 4', 150);
    expect(t.isStale).toBe(true);
    expect(computeTelemetryFreshness({ lastTelemetryMs: Date.parse(t.piHeartbeatAt!), freshnessSec: 15 }).isTelemetryFresh).toBe(false);
  });

  // =========================================================================
  // SIT-STAND CYCLE & POSTURE LOGIC
  // =========================================================================

  it('Case 12: Brief standing (< standingResetSec) pauses continuousSittingSeconds instead of resetting to 0', () => {
    let stats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 3600,
      continuousSittingSeconds: 3600,
    };
    const standTelemetry = makeTelemetry({ postureStatus: 5, postureLabel: 'Đứng' });
    let cleared = false;
    for (let i = 0; i < 120; i++) {
      const r = advanceActivityTimeStats(stats, standTelemetry, thresholds, {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
        currentLongSittingAlert: true,
      });
      stats = r.nextStats;
      if (r.shouldClearLongSittingAlert) cleared = true;
    }
    expect(stats.standingSeconds).toBe(120);
    expect(stats.continuousStandingSeconds).toBe(120);
    expect(stats.continuousSittingSeconds).toBe(3600);
    expect(cleared).toBe(false);
  });

  it('Case 13: Standing >= standingResetSec resets continuousSittingSeconds to 0 and clears longSittingAlert', () => {
    let stats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 3650,
      continuousSittingSeconds: 3650,
      continuousStandingSeconds: 299,
      standingSeconds: 299,
    };
    const r = advanceActivityTimeStats(
      stats,
      makeTelemetry({ postureStatus: 5, postureLabel: 'Đứng' }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
        currentLongSittingAlert: true,
      }
    );
    expect(r.nextStats.continuousStandingSeconds).toBe(300);
    expect(r.nextStats.continuousSittingSeconds).toBe(0);
    expect(r.shouldClearLongSittingAlert).toBe(true);
    expect(r.reachedStandingGoalThreshold).toBe(true);
  });

  it('Case 14: Sitting upright after BAD resets continuousBadPostureSeconds while keeping daily badPostureSeconds cumulative', () => {
    const afterBad: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 40,
      badPostureSeconds: 40,
      continuousBadPostureSeconds: 40,
      continuousSittingSeconds: 40,
    };
    const r = advanceActivityTimeStats(
      afterBad,
      makeTelemetry({ postureStatus: 0, postureLabel: 'Đúng' }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
      }
    );
    expect(r.nextStats.badPostureSeconds).toBe(40);
    expect(r.nextStats.continuousBadPostureSeconds).toBe(0);
    expect(r.nextStats.sittingSeconds).toBe(41);
  });

  it('Case 15: Reminder countdown advances only during live monitoring and respects standReminderRepeatSec = 0', () => {
    const longSat: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 3600,
      continuousSittingSeconds: 3600,
      nextStandReminderInSec: 10,
    };
    const r1 = advanceActivityTimeStats(longSat, makeTelemetry({ postureStatus: 0 }), thresholds, {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
      currentLongSittingAlert: true,
      nowMs: 1_700_000_000_000,
    });
    expect(r1.nextStats.nextStandReminderInSec).toBe(9);
    expect(r1.nextStats.nextStandReminderAt).toBeTruthy();

    const rDisabled = advanceActivityTimeStats(
      longSat,
      makeTelemetry({ postureStatus: 0 }),
      { ...thresholds, standReminderRepeatSec: 0 },
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: false,
        currentLongSittingAlert: true,
      }
    );
    expect(rDisabled.nextStats.nextStandReminderInSec).toBeNull();
    expect(rDisabled.nextStats.nextStandReminderAt).toBeNull();
  });

  // =========================================================================
  // PERSISTENCE, MULTI-TAB LOCK, SOURCE SWITCHING & VIETNAM MIDNIGHT ROLLOVER
  // =========================================================================

  it('Case 16: Same-day Web fallback persistence restores counters per UID+device+dateKey without leaking across UIDs or days', () => {
    const sample: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 789,
      standingSeconds: 123,
      movingSeconds: 45,
      badPostureSeconds: 12,
      continuousSittingSeconds: 400,
    };
    saveSameDayFallbackStats('uid-alice', 'pi4_node_1', '2026-11-30', sample, true, 1700000000000);

    const aliceToday = loadSameDayFallbackStats('uid-alice', 'pi4_node_1', '2026-11-30');
    expect(aliceToday).not.toBeNull();
    expect(aliceToday!.counters.sittingSeconds).toBe(789);
    expect(aliceToday!.longSittingAlert).toBe(true);

    expect(loadSameDayFallbackStats('uid-bob', 'pi4_node_1', '2026-11-30')).toBeNull();
    expect(loadSameDayFallbackStats('uid-alice', 'pi4_node_2', '2026-11-30')).toBeNull();
    expect(loadSameDayFallbackStats('uid-alice', 'pi4_node_1', '2026-12-01')).toBeNull();

    clearSameDayFallbackStats('uid-alice', 'pi4_node_1', '2026-11-30');
    expect(loadSameDayFallbackStats('uid-alice', 'pi4_node_1', '2026-11-30')).toBeNull();
    expect(buildFallbackStorageKey('u', 'd', '2026-11-30')).toBe('theodoisk_fallback_time_u_d_2026-11-30');
  });

  it('Case 17: Multi-tab leader lease allows only one tab at a time to tick fallback counters and releases cleanly', () => {
    const now = 1_700_000_000_000;
    expect(tryAcquireFallbackTickLock('uid-1', 'pi4_node_1', 'tab-A', now, 3500)).toBe(true);
    expect(tryAcquireFallbackTickLock('uid-1', 'pi4_node_1', 'tab-B', now + 500, 3500)).toBe(false);
    // Once TTL expires, tab-B can take over
    expect(tryAcquireFallbackTickLock('uid-1', 'pi4_node_1', 'tab-B', now + 4000, 3500)).toBe(true);
    releaseFallbackTickLock('uid-1', 'pi4_node_1', 'tab-B');
    expect(tryAcquireFallbackTickLock('uid-1', 'pi4_node_1', 'tab-A', now + 4100, 3500)).toBe(true);
  });

  it('Case 18: When office_health_time/{uid} is authoritative, Web fallback engine stays strictly blocked (PI source only)', () => {
    const step = advanceActivityTimeStats(
      { ...EMPTY_TIME_STATS, sittingSeconds: 900 },
      makeTelemetry({ postureStatus: 0 }),
      thresholds,
      {
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isCameraError: false,
        piCounterAuthoritativeActive: true,
      }
    );
    expect(step.didAdvance).toBe(false);
    expect(step.nextStats.sittingSeconds).toBe(900);
  });

  it('Case 19: evaluatePiTimeSnapshot rejects mismatched UID, deviceId, or sessionId and flags stale Pi counter doc', () => {
    const nowMs = Date.parse('2026-11-30T03:00:00.000Z'); // 10:00 VN on 2026-11-30
    expect(
      evaluatePiTimeSnapshot({
        snapshotUid: 'other-uid',
        expectedUid: 'uid-1',
        snapshotDeviceId: 'pi4_node_1',
        expectedDeviceId: 'pi4_node_1',
        snapshotDateKey: '2026-11-30',
        snapshotUpdatedAtMs: nowMs - 5000,
        nowMs,
      }).rejectionReason
    ).toBe('UID_MISMATCH');

    expect(
      evaluatePiTimeSnapshot({
        snapshotUid: 'uid-1',
        expectedUid: 'uid-1',
        snapshotDeviceId: 'pi4_node_2',
        expectedDeviceId: 'pi4_node_1',
        snapshotDateKey: '2026-11-30',
        snapshotUpdatedAtMs: nowMs - 5000,
        nowMs,
      }).rejectionReason
    ).toBe('DEVICE_MISMATCH');

    expect(
      evaluatePiTimeSnapshot({
        snapshotUid: 'uid-1',
        expectedUid: 'uid-1',
        snapshotDeviceId: 'pi4_node_1',
        expectedDeviceId: 'pi4_node_1',
        snapshotDateKey: '2026-11-30',
        snapshotUpdatedAtMs: nowMs - 5000,
        snapshotSessionId: 'sess-old',
        expectedSessionId: 'sess-new',
        nowMs,
      }).rejectionReason
    ).toBe('SESSION_MISMATCH');

    const stalePiCounter = evaluatePiTimeSnapshot({
      snapshotUid: 'uid-1',
      expectedUid: 'uid-1',
      snapshotDeviceId: 'pi4_node_1',
      expectedDeviceId: 'pi4_node_1',
      snapshotDateKey: '2026-11-30',
      snapshotUpdatedAtMs: nowMs - 200_000,
      nowMs,
      offlineTimeoutSec: 150,
    });
    expect(stalePiCounter.accepted).toBe(true);
    expect(stalePiCounter.isPiCounterFresh).toBe(false);
  });

  it('Case 20: Midnight rollover at 00:00 Asia/Ho_Chi_Minh resets daily totals & continuousBadPosture? No, preserves continuousSittingSeconds & continuousBadPostureSeconds', () => {
    expect(getVietnamDateKey('2026-11-30T16:59:59.000Z')).toBe('2026-11-30');
    expect(getVietnamDateKey('2026-11-30T17:00:00.000Z')).toBe('2026-12-01');

    const rolled = applyMidnightRolloverToTimeStats({
      sittingSeconds: 14400,
      standingSeconds: 1800,
      movingSeconds: 600,
      badPostureSeconds: 320,
      continuousSittingSeconds: 3800,
      continuousStandingSeconds: 0,
      continuousBadPostureSeconds: 20,
      nextStandReminderInSec: 110,
      nextStandReminderAt: '2026-12-01T00:01:50.000Z',
    });
    expect(rolled.sittingSeconds).toBe(0);
    expect(rolled.standingSeconds).toBe(0);
    expect(rolled.movingSeconds).toBe(0);
    expect(rolled.badPostureSeconds).toBe(0);
    expect(rolled.continuousSittingSeconds).toBe(3800);
    expect(rolled.continuousBadPostureSeconds).toBe(20);
    expect(rolled.nextStandReminderInSec).toBe(110);
  });

  // =========================================================================
  // SIMULATION MODE + UI COMPONENTS (TimeCounters, AlertSettingsModal, Debug)
  // =========================================================================

  it('Case 21: Simulation mode advances timers locally even when Pi hardware flags are offline', () => {
    const res = advanceActivityTimeStats(
      EMPTY_TIME_STATS,
      makeTelemetry({ postureStatus: 0, trackingActive: true, inZone: true }),
      thresholds,
      {
        isSimulating: true,
        isPiOnline: false,
        isTelemetryFresh: false,
        isFaceVerified: false,
        isCameraError: false,
        piCounterAuthoritativeActive: true,
      }
    );
    expect(res.didAdvance).toBe(true);
    expect(res.nextStats.sittingSeconds).toBe(1);
  });

  it('Case 22: TimeCounters displays "Đang đo theo telemetry Pi" for fresh WEB_FALLBACK and freezes on "Đang chờ dữ liệu mới" when telemetry is stale while Pi online', () => {
    const sampleStats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 600,
      continuousSittingSeconds: 3700,
      nextStandReminderInSec: 120,
    };

    const htmlFallbackActive = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: sampleStats,
        thresholds,
        onResetTimers: () => {},
        hasData: true,
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 120,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceVerified: true,
        isPiCounterFresh: false,
        counterSource: 'WEB_FALLBACK',
        hasTodayPiData: true,
        waitingForTodayData: false,
      })
    );
    expect(htmlFallbackActive).toContain('Đang đo theo telemetry Pi');
    expect(htmlFallbackActive).toContain('Nhắc lại sau: 02:00');

    const htmlTelemetryStale = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: sampleStats,
        thresholds,
        onResetTimers: () => {},
        hasData: true,
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 120,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: false,
        isFaceVerified: true,
        isPiCounterFresh: false,
        counterSource: 'PAUSED',
        hasTodayPiData: true,
        waitingForTodayData: false,
      })
    );
    expect(htmlTelemetryStale).toContain('Đang chờ dữ liệu mới');
    expect(htmlTelemetryStale).toContain('Tạm dừng — Đang chờ dữ liệu mới');
    expect(htmlTelemetryStale).not.toContain('Nhắc lại sau:');
  });

  it('Case 23: TimeCounters displays "Chờ xác thực khuôn mặt" when Pi online but face is locked', () => {
    const htmlLocked = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: { ...EMPTY_TIME_STATS, sittingSeconds: 300, continuousSittingSeconds: 3700 },
        thresholds,
        onResetTimers: () => {},
        hasData: true,
        longSittingAlert: true,
        postureStatus: -1,
        nextStandReminderInSec: 90,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: false,
        isFaceVerified: false,
        counterSource: 'PAUSED',
        hasTodayPiData: true,
        waitingForTodayData: false,
      })
    );
    expect(htmlLocked).toContain('Chờ xác thực khuôn mặt');
    expect(htmlLocked).toContain('Tạm dừng — Chờ khuôn mặt');
  });

  it('Case 24: AlertSettingsModal exposes BOTH piOfflineTimeoutSec (150s default) and telemetryFreshnessSec (15s default)', () => {
    const html = renderToStaticMarkup(
      React.createElement(AlertSettingsModal, {
        isOpen: true,
        onClose: () => {},
        thresholds: DEFAULT_PI_THRESHOLDS,
        onSave: () => {},
      })
    );
    expect(html).toContain('Ngưỡng mất kết nối Pi (giây)');
    expect(html).toContain('Mặc định 150s');
    expect(html).toContain('Độ tươi dữ liệu cảm biến (giây)');
    expect(html).toContain('Mặc định 15s');
  });

  it('Case 25: TelemetryDebugPanel renders all required diagnostic fields when expanded', () => {
    const debugData: TelemetryDebugData = {
      uid: 'uid-debug-123',
      assignedDevice: 'pi4_node_1',
      isFirebaseConnected: true,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      faceSessionStatus: 'VERIFIED',
      isPiCounterFresh: false,
      counterSource: 'WEB_FALLBACK',
      piOfflineTimeoutSec: 150,
      telemetryFreshnessSec: 15,
      lastPiHeartbeatMs: 1_700_000_000_000,
      lastTelemetryPacketMs: 1_700_000_000_000,
      lastPiCounterUpdatedMs: null,
      docPath: 'devices/pi4_node_1',
      rawPostureStatus: 0,
      normalizedPostureStatus: 0,
      rawTrackingActive: true,
      normalizedTrackingActive: true,
      inZone: true,
      longSittingAlert: false,
      currentVietnamDateKey: '2026-11-30',
      lastTimerTickMs: 1_700_000_000_000,
      pauseReason: null,
    };

    const html = renderToStaticMarkup(
      React.createElement(TelemetryDebugPanel, {
        data: debugData,
        isOpen: true,
        onToggle: () => {},
      })
    );
    expect(html).toContain('uid-debug-123');
    expect(html).toContain('pi4_node_1');
    expect(html).toContain('devices/pi4_node_1');
    expect(html).toContain('WEB_FALLBACK');
    expect(html).toContain('timeout 150s');
    expect(html).toContain('ngưỡng 15s');
    expect(html).toContain('2026-11-30');
  });

  it('Case 26: sanitizeThresholds preserves valid telemetryFreshnessSec and piOfflineTimeoutSec while defaulting missing/invalid values to 15s / 150s', () => {
    const defaults = sanitizeThresholds({});
    expect(defaults.piOfflineTimeoutSec).toBe(150);
    expect(defaults.telemetryFreshnessSec).toBe(15);

    const custom = sanitizeThresholds({ piOfflineTimeoutSec: 120, telemetryFreshnessSec: 25 });
    expect(custom.piOfflineTimeoutSec).toBe(120);
    expect(custom.telemetryFreshnessSec).toBe(25);

    const invalid = sanitizeThresholds({ piOfflineTimeoutSec: -5, telemetryFreshnessSec: 0 });
    expect(invalid.piOfflineTimeoutSec).toBe(150);
    expect(invalid.telemetryFreshnessSec).toBe(15);
  });
});
