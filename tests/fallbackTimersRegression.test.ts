import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  advanceWebFallbackTimeStats,
  applyMidnightRolloverToTimeStats,
  classifyTelemetryActivity,
  computePiOnlineStatus,
  computeTelemetryFreshnessStatus,
  DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  DEFAULT_TELEMETRY_FRESHNESS_SEC,
  EMPTY_TIME_STATS,
  evaluatePiTimeSnapshotForDay,
  getVietnamDateKey,
  isMonitoringSessionValid,
  normalizeTimeoutPair,
} from '../src/domain/piLiveness';
import {
  buildFallbackCycleKey,
  buildFallbackDailyKey,
  clearFallbackStateForUserDevice,
  loadFallbackCycleState,
  loadFallbackDailyTotals,
  restoreCombinedFallbackTimeStats,
  saveFallbackCycleState,
  saveFallbackDailyTotals,
  type StorageLike,
} from '../src/domain/fallbackTimerStorage';
import { createFallbackTabCoordinator } from '../src/utils/tabLeaderLock';
import { normalizeTelemetry } from '../src/services/deviceTelemetry';
import { DEFAULT_PI_THRESHOLDS, sanitizeThresholds } from '../src/services/piSettingsService';
import { calculateTftStatusCode } from '../src/services/webTftAlertService';
import { TimeCounters } from '../src/components/TimeCounters';
import { TopNav } from '../src/components/TopNav';
import { Sidebar } from '../src/components/Sidebar';
import { AlertSettingsModal } from '../src/components/AlertSettingsModal';
import type { AlertThresholds, AuthUser, HealthTelemetry, TimeCalculations } from '../src/types';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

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
  telemetryFreshnessSec: 15,
};

const demoUser: AuthUser = {
  id: 'uid_user_1',
  username: 'user1',
  email: 'user1@office.local',
  fullName: 'Nguyen Van A',
  role: 'employee',
  device: 'pi4_node_1',
  deviceId: 'pi4_node_1',
};

function makeFreshTelemetry(overrides: Partial<HealthTelemetry> = {}): HealthTelemetry {
  return {
    bpm: 74,
    spo2: 98,
    postureStatus: 0,
    postureLabel: 'Tư thế ĐÚNG',
    trackingActive: true,
    inZone: true,
    timestamp: new Date().toISOString(),
    piHeartbeatAt: new Date().toISOString(),
    piTimestampValid: true,
    isStale: false,
    source: 'Pi 4 - pi4_node_1',
    confidence: 96,
    userId: 'uid_user_1',
    faceVerified: true,
    piSessionStatus: 'VERIFIED',
    ...overrides,
  };
}

describe('Comprehensive 27 Regression Scenarios for Web Fallback & Pi Liveness Timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T03:00:00.000Z')); // 10:00 Asia/Ho_Chi_Minh
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('01. Seated good (postureStatus=0) increments sittingSeconds & continuousSittingSeconds when Pi online, fresh, valid session', () => {
    const telemetry = makeFreshTelemetry({ postureStatus: 0, trackingActive: true, inZone: true });
    let stats: TimeCalculations = { ...EMPTY_TIME_STATS };
    let alert = false;

    for (let i = 0; i < 10; i++) {
      const res = advanceWebFallbackTimeStats({
        prevStats: stats,
        prevLongSittingAlert: alert,
        telemetry,
        thresholds: baseThresholds,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isSessionValid: true,
        piTimeSourceUsed: false,
      });
      expect(res.incremented).toBe(true);
      expect(res.classification.kind).toBe('sitting');
      stats = res.nextStats;
      alert = res.nextLongSittingAlert;
    }

    expect(stats.sittingSeconds).toBe(10);
    expect(stats.continuousSittingSeconds).toBe(10);
    expect(stats.standingSeconds).toBe(0);
    expect(stats.movingSeconds).toBe(0);
    expect(stats.badPostureSeconds).toBe(0);
    expect(alert).toBe(false);
  });

  it('02. Seated bad (postureStatus=1/3) increments sitting, continuousSitting, continuous bad & daily bad without breaking longSittingAlert', () => {
    let stats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 3598,
      continuousSittingSeconds: 3598,
    };
    let alert = false;

    // 3 ticks of bad posture (crosses longSittingSec=3600 on tick 2)
    for (let i = 0; i < 3; i++) {
      const postureStatus = i < 2 ? 1 : 3;
      const res = advanceWebFallbackTimeStats({
        prevStats: stats,
        prevLongSittingAlert: alert,
        telemetry: makeFreshTelemetry({ postureStatus }),
        thresholds: baseThresholds,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isSessionValid: true,
        piTimeSourceUsed: false,
      });
      stats = res.nextStats;
      alert = res.nextLongSittingAlert;
    }

    expect(stats.sittingSeconds).toBe(3601);
    expect(stats.continuousSittingSeconds).toBe(3601);
    expect(stats.badPostureSeconds).toBe(3);
    expect(stats.dailyBadPostureSeconds).toBe(3);
    expect(alert).toBe(true);
  });

  it('03. Standing (postureStatus=5, including ver4/mainnew.py posture_status=2 + "Đứng / Không ngồi") increments standing & resets badPostureSeconds', () => {
    const rawFirmwareStand = {
      posture_status: 2,
      posture_label: 'Đứng / Không ngồi',
      is_in_zone: true,
      tracking_active: true,
      timestamp: new Date().toISOString(),
      userId: 'uid_user_1',
      face_verified: true,
      session_status: 'VERIFIED',
    };
    const normalized = normalizeTelemetry(rawFirmwareStand, 'Pi 4 - pi4_node_1', 15);
    expect(normalized.postureStatus).toBe(5);
    expect(normalized.isStale).toBe(false);

    const res = advanceWebFallbackTimeStats({
      prevStats: {
        ...EMPTY_TIME_STATS,
        sittingSeconds: 500,
        badPostureSeconds: 22,
        dailyBadPostureSeconds: 40,
        continuousSittingSeconds: 500,
      },
      prevLongSittingAlert: false,
      telemetry: normalized,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });

    expect(res.incremented).toBe(true);
    expect(res.classification.kind).toBe('standing');
    expect(res.nextStats.standingSeconds).toBe(1);
    expect(res.nextStats.continuousStandingSeconds).toBe(1);
    expect(res.nextStats.badPostureSeconds).toBe(0);
    expect(res.nextStats.dailyBadPostureSeconds).toBe(40);
  });

  it('04. Standing < standingResetSec pauses and preserves continuousSittingSeconds & longSittingAlert', () => {
    let stats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 3700,
      continuousSittingSeconds: 3700,
    };
    let alert = true;

    for (let i = 0; i < 60; i++) {
      const res = advanceWebFallbackTimeStats({
        prevStats: stats,
        prevLongSittingAlert: alert,
        telemetry: makeFreshTelemetry({ postureStatus: 5 }),
        thresholds: { ...baseThresholds, standingResetSec: 300 },
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isSessionValid: true,
        piTimeSourceUsed: false,
      });
      stats = res.nextStats;
      alert = res.nextLongSittingAlert;
    }

    expect(stats.standingSeconds).toBe(60);
    expect(stats.continuousStandingSeconds).toBe(60);
    expect(stats.continuousSittingSeconds).toBe(3700);
    expect(alert).toBe(true);
  });

  it('05. Standing >= standingResetSec resets continuousSittingSeconds to 0 and clears longSittingAlert', () => {
    const res = advanceWebFallbackTimeStats({
      prevStats: {
        ...EMPTY_TIME_STATS,
        sittingSeconds: 3800,
        standingSeconds: 299,
        continuousSittingSeconds: 3800,
        continuousStandingSeconds: 299,
      },
      prevLongSittingAlert: true,
      telemetry: makeFreshTelemetry({ postureStatus: 5 }),
      thresholds: { ...baseThresholds, standingResetSec: 300 },
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });

    expect(res.nextStats.standingSeconds).toBe(300);
    expect(res.nextStats.continuousStandingSeconds).toBe(300);
    expect(res.nextStats.continuousSittingSeconds).toBe(0);
    expect(res.nextLongSittingAlert).toBe(false);
    expect(res.clearedLongSittingByStandingReset).toBe(true);
  });

  it('06. ABSENT (posture_status=2, is_in_zone=false, tracking_active=false) increments movingSeconds ONLY when online, fresh, valid session', () => {
    const normalizedAbsent = normalizeTelemetry(
      {
        posture_status: 2,
        posture_label: 'Vắng / Không phát hiện',
        is_in_zone: false,
        tracking_active: false,
        timestamp: new Date().toISOString(),
        userId: 'uid_user_1',
        face_verified: true,
        session_status: 'VERIFIED',
      },
      'Pi 4 - pi4_node_1',
      15
    );
    expect(normalizedAbsent.postureStatus).toBe(2);
    expect(normalizedAbsent.trackingActive).toBe(false);

    const sessionOk = isMonitoringSessionValid({
      isSimulating: false,
      assignedDevice: 'pi4_node_1',
      isFaceSessionVerified: true,
      telemetry: normalizedAbsent,
      currentUserId: 'uid_user_1',
      assignmentUid: 'uid_user_1',
    });
    expect(sessionOk).toBe(true);

    const liveRes = advanceWebFallbackTimeStats({
      prevStats: { ...EMPTY_TIME_STATS, sittingSeconds: 100, continuousSittingSeconds: 100 },
      prevLongSittingAlert: false,
      telemetry: normalizedAbsent,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: sessionOk,
      piTimeSourceUsed: false,
    });
    expect(liveRes.incremented).toBe(true);
    expect(liveRes.classification.kind).toBe('moving');
    expect(liveRes.nextStats.movingSeconds).toBe(1);
    expect(liveRes.nextStats.sittingSeconds).toBe(100);
    expect(liveRes.nextStats.standingSeconds).toBe(0);
    expect(liveRes.nextStats.continuousSittingSeconds).toBe(100);

    // Offline -> frozen
    const offlineRes = advanceWebFallbackTimeStats({
      prevStats: liveRes.nextStats,
      prevLongSittingAlert: false,
      telemetry: normalizedAbsent,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: false,
      isTelemetryFresh: false,
      isSessionValid: sessionOk,
      piTimeSourceUsed: false,
    });
    expect(offlineRes.incremented).toBe(false);
    expect(offlineRes.nextStats.movingSeconds).toBe(1);
  });

  it('07. Web fallback works normally when office_health_time/{uid} does NOT exist (piTimeSourceUsed=false)', () => {
    const res = advanceWebFallbackTimeStats({
      prevStats: EMPTY_TIME_STATS,
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(res.incremented).toBe(true);
    expect(res.nextStats.sittingSeconds).toBe(1);
  });

  it('08. Switching to Pi counter source (piTimeSourceUsed=true) disables Web fallback completely (zero double-counting)', () => {
    const piStats: TimeCalculations = {
      sittingSeconds: 2000,
      standingSeconds: 300,
      movingSeconds: 120,
      badPostureSeconds: 5,
      continuousSittingSeconds: 800,
      continuousStandingSeconds: 0,
    };
    const res = advanceWebFallbackTimeStats({
      prevStats: piStats,
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: true,
    });
    expect(res.incremented).toBe(false);
    expect(res.nextStats).toEqual(piStats);
  });

  it('09. Freezes immediately after telemetryFreshnessSec (15s) even before piOfflineTimeoutSec (150s) and shows interrupted badge', () => {
    const t0 = Date.now();
    const t16 = t0 + 16_000;

    const liveness16 = computePiOnlineStatus({
      lastPiTimestampMs: t0,
      nowMs: t16,
      timeoutSec: DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
      isSimulating: false,
    });
    const freshness16 = computeTelemetryFreshnessStatus({
      lastValidTelemetryMs: t0,
      nowMs: t16,
      freshnessSec: DEFAULT_TELEMETRY_FRESHNESS_SEC,
      offlineTimeoutSec: DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
      isSimulating: false,
    });

    expect(liveness16.isPiOnline).toBe(true);
    expect(freshness16.isTelemetryFresh).toBe(false);

    const res = advanceWebFallbackTimeStats({
      prevStats: { ...EMPTY_TIME_STATS, sittingSeconds: 50, continuousSittingSeconds: 50 },
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: liveness16.isPiOnline,
      isTelemetryFresh: freshness16.isTelemetryFresh,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(res.incremented).toBe(false);
    expect(res.nextStats.sittingSeconds).toBe(50);

    const htmlStale = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: res.nextStats,
        thresholds: baseThresholds,
        onResetTimers: () => {},
        hasData: true,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: false,
        hasTodayPiData: true,
        waitingForTodayData: false,
        lastPiSyncAt: '10:00:00',
      })
    );
    expect(htmlStale).toContain('Dữ liệu gián đoạn — Đang chờ dữ liệu mới');
    expect(htmlStale).toContain('00:00:50');
  });

  it('10. Disconnect / power loss during sitting/standing/moving freezes counters with zero backfill on reconnect', () => {
    let stats: TimeCalculations = {
      ...EMPTY_TIME_STATS,
      sittingSeconds: 600,
      standingSeconds: 100,
      movingSeconds: 40,
      continuousSittingSeconds: 600,
    };

    // Offline for 300 ticks -> zero increment
    for (let i = 0; i < 300; i++) {
      const r = advanceWebFallbackTimeStats({
        prevStats: stats,
        prevLongSittingAlert: false,
        telemetry: makeFreshTelemetry({ postureStatus: 0 }),
        thresholds: baseThresholds,
        isSimulating: false,
        isPiOnline: false,
        isTelemetryFresh: false,
        isSessionValid: true,
        piTimeSourceUsed: false,
      });
      expect(r.incremented).toBe(false);
      stats = r.nextStats;
    }
    expect(stats.sittingSeconds).toBe(600);

    // Reconnect: resumes by +1s per live tick, never backfilling the 300s gap
    const reconnectTick = advanceWebFallbackTimeStats({
      prevStats: stats,
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(reconnectTick.incremented).toBe(true);
    expect(reconnectTick.nextStats.sittingSeconds).toBe(601);
    expect(reconnectTick.nextStats.continuousSittingSeconds).toBe(601);
  });

  it('11. Page reload (F5) when Pi is offline marks snapshot stale immediately and displays "Dữ liệu gần nhất"', () => {
    const staleIso = new Date(Date.now() - 200_000).toISOString();
    const staleNorm = normalizeTelemetry(
      { posture_status: 0, bpm: 78, spo2: 98, timestamp: staleIso },
      'Pi 4 - pi4_node_1',
      15
    );
    expect(staleNorm.isStale).toBe(true);
    expect(
      computePiOnlineStatus({ lastPiTimestampMs: Date.parse(staleIso), timeoutSec: 150 }).isPiOnline
    ).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: { ...EMPTY_TIME_STATS, sittingSeconds: 1200, continuousSittingSeconds: 1200 },
        thresholds: baseThresholds,
        onResetTimers: () => {},
        hasData: true,
        isSimulating: false,
        isPiOnline: false,
        isTelemetryFresh: false,
        hasTodayPiData: true,
        waitingForTodayData: false,
      })
    );
    expect(html).toContain('Dữ liệu gần nhất');
    expect(html).toContain('00:20:00');
  });

  it('12. WAIT_LOGIN with fresh heartbeat keeps Pi online while locking session & freezing timers', () => {
    const hbIso = new Date(Date.now() - 10_000).toISOString();
    const waitTel = normalizeTelemetry(
      {
        status: 'WAIT_LOGIN',
        posture_status: -1,
        posture_label: 'Chờ xác thực khuôn mặt',
        tracking_active: false,
        is_in_zone: false,
        heartbeatAt: hbIso,
      },
      'Pi 4 - pi4_node_1',
      15
    );
    expect(waitTel.isStale).toBe(false);
    expect(
      computePiOnlineStatus({ lastPiTimestampMs: Date.parse(hbIso), timeoutSec: 150 }).isPiOnline
    ).toBe(true);
    expect(
      isMonitoringSessionValid({
        isSimulating: false,
        assignedDevice: 'pi4_node_1',
        isFaceSessionVerified: false,
        telemetry: waitTel,
        currentUserId: 'uid_user_1',
      })
    ).toBe(false);

    const tick = advanceWebFallbackTimeStats({
      prevStats: { ...EMPTY_TIME_STATS, sittingSeconds: 450, continuousSittingSeconds: 450 },
      prevLongSittingAlert: false,
      telemetry: waitTel,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: false,
      isSessionValid: false,
      piTimeSourceUsed: false,
    });
    expect(tick.incremented).toBe(false);
    expect(tick.nextStats.sittingSeconds).toBe(450);

    const htmlWait = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: tick.nextStats,
        thresholds: baseThresholds,
        onResetTimers: () => {},
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: false,
        isWaitLogin: true,
        hasTodayPiData: true,
      })
    );
    expect(htmlWait).toContain('Pi 4 Trực tuyến — Chờ xác thực khuôn mặt');
  });

  it('13. Pi turns back on -> continuousSittingSeconds and daily totals resume cleanly from saved state without gap backfill', () => {
    const storage = createMemoryStorage();
    const dateKey = getVietnamDateKey(Date.now());
    saveFallbackDailyTotals(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        dateKey,
        sittingSeconds: 2400,
        standingSeconds: 300,
        movingSeconds: 120,
        dailyBadPostureSeconds: 30,
        updatedAtMs: Date.now() - 600_000,
      },
      storage
    );
    saveFallbackCycleState(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        sessionKey: 'assign_1',
        continuousSittingSeconds: 2400,
        continuousStandingSeconds: 0,
        badPostureSeconds: 0,
        longSittingAlert: false,
        updatedAtMs: Date.now() - 600_000,
      },
      storage
    );

    const restored = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey,
      expectedSessionKey: 'assign_1',
      storage,
    });
    expect(restored.timeStats.sittingSeconds).toBe(2400);
    expect(restored.timeStats.continuousSittingSeconds).toBe(2400);

    const nextTick = advanceWebFallbackTimeStats({
      prevStats: restored.timeStats,
      prevLongSittingAlert: restored.longSittingAlert,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(nextTick.nextStats.sittingSeconds).toBe(2401);
    expect(nextTick.nextStats.continuousSittingSeconds).toBe(2401);
  });

  it('14. Midnight rollover (00:00 Asia/Ho_Chi_Minh) resets daily totals while preserving continuousSittingSeconds & longSittingAlert', () => {
    const beforeMidnight: TimeCalculations = {
      sittingSeconds: 18000,
      standingSeconds: 1200,
      movingSeconds: 900,
      badPostureSeconds: 25,
      dailyBadPostureSeconds: 120,
      continuousSittingSeconds: 4100,
      continuousStandingSeconds: 0,
    };
    const rolled = applyMidnightRolloverToTimeStats(beforeMidnight);
    expect(rolled.sittingSeconds).toBe(0);
    expect(rolled.standingSeconds).toBe(0);
    expect(rolled.movingSeconds).toBe(0);
    expect(rolled.badPostureSeconds).toBe(0);
    expect(rolled.dailyBadPostureSeconds).toBe(0);
    expect(rolled.continuousSittingSeconds).toBe(4100);

    const html = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: rolled,
        thresholds: baseThresholds,
        onResetTimers: () => {},
        isSimulating: false,
        isPiOnline: false,
        isTelemetryFresh: false,
        hasTodayPiData: false,
        waitingForTodayData: true,
        longSittingAlert: true,
      })
    );
    expect(html).toContain('Đang chờ dữ liệu hôm nay');
    expect(html).toContain('01:08:20');
  });

  it('15. Simulation mode runs independently without real Pi heartbeat', () => {
    expect(
      computePiOnlineStatus({ lastPiTimestampMs: null, isSimulating: true }).isPiOnline
    ).toBe(true);
    expect(
      computeTelemetryFreshnessStatus({ lastValidTelemetryMs: null, isSimulating: true }).isTelemetryFresh
    ).toBe(true);

    const simTick = advanceWebFallbackTimeStats({
      prevStats: EMPTY_TIME_STATS,
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0, source: 'Giả Lập Sensor' }),
      thresholds: baseThresholds,
      isSimulating: true,
      isPiOnline: false,
      isTelemetryFresh: false,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(simTick.incremented).toBe(true);
    expect(simTick.nextStats.sittingSeconds).toBe(1);
  });

  it('16. TopNav and Sidebar accurately distinguish Firebase Cloud vs Pi 4 Offline vs Stale vs Wait-Login vs Live', () => {
    const commonNav = {
      activeTab: 'overview' as const,
      onOpenMobileMenu: () => {},
      currentUser: demoUser,
      isConnected: true,
      isSimulating: false,
      toggleSimulation: () => {},
      soundEnabled: true,
      toggleSound: () => {},
      lastUpdate: '10:00:00',
      pendingTasksCount: 0,
      onOpenTasks: () => {},
      onOpenProfile: () => {},
      onLogout: () => {},
    };

    const topOffline = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonNav, isPiOnline: false, isTelemetryFresh: false, isFaceSessionVerified: true })
    );
    expect(topOffline).toContain('Pi 4 Ngoại tuyến');

    const topStale = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonNav, isPiOnline: true, isTelemetryFresh: false, isFaceSessionVerified: true })
    );
    expect(topStale).toContain('Pi 4 • Dữ liệu gián đoạn');

    const topWait = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonNav, isPiOnline: true, isTelemetryFresh: false, isFaceSessionVerified: false })
    );
    expect(topWait).toContain('Pi 4 Trực tuyến • Chờ khuôn mặt');

    const topLive = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonNav, isPiOnline: true, isTelemetryFresh: true, isFaceSessionVerified: true })
    );
    expect(topLive).toContain('Pi 4 Trực tuyến');

    const sideStale = renderToStaticMarkup(
      React.createElement(Sidebar, {
        activeTab: 'overview',
        setActiveTab: () => {},
        currentUser: demoUser,
        isManager: false,
        pendingTasksCount: 0,
        totalLogsCount: 0,
        isConnected: true,
        isPiOnline: true,
        isTelemetryFresh: false,
        isFaceSessionVerified: true,
        isSimulating: false,
        toggleSimulation: () => {},
        soundEnabled: true,
        toggleSound: () => {},
        onOpenUserManagement: () => {},
        onOpenSettings: () => {},
        onOpenFirebase: () => {},
        onOpenProfile: () => {},
        onLogout: () => {},
        mobileOpen: false,
        onCloseMobile: () => {},
      })
    );
    expect(sideStale).toContain('STALE');
    expect(sideStale).toContain('Đã kết nối');
  });

  it('17. Switching user account or device ID isolates fallbackTimerStorage completely (zero cross-contamination)', () => {
    const storage = createMemoryStorage();
    const dateKey = '2026-11-29';

    saveFallbackDailyTotals(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        dateKey,
        sittingSeconds: 900,
        standingSeconds: 100,
        movingSeconds: 50,
        dailyBadPostureSeconds: 12,
        updatedAtMs: Date.now(),
      },
      storage
    );
    saveFallbackCycleState(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        sessionKey: 'sess_A',
        continuousSittingSeconds: 900,
        continuousStandingSeconds: 0,
        badPostureSeconds: 0,
        longSittingAlert: false,
        updatedAtMs: Date.now(),
      },
      storage
    );

    const user2Restored = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_2',
      deviceId: 'pi4_node_1',
      dateKey,
      expectedSessionKey: 'sess_B',
      storage,
    });
    expect(user2Restored.hasRestoredDailyData).toBe(false);
    expect(user2Restored.timeStats.sittingSeconds).toBe(0);
    expect(user2Restored.timeStats.continuousSittingSeconds).toBe(0);

    const otherDeviceRestored = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_2',
      dateKey,
      expectedSessionKey: 'sess_A',
      storage,
    });
    expect(otherDeviceRestored.hasRestoredDailyData).toBe(false);
    expect(otherDeviceRestored.timeStats.sittingSeconds).toBe(0);
  });

  it('18. Replay protection: stale initial packets (> 15s) or WAIT_LOGIN never pass freshness/session checks', () => {
    const nowMs = Date.now();
    const stale25s = nowMs - 25_000;
    expect(
      computeTelemetryFreshnessStatus({
        lastValidTelemetryMs: stale25s,
        nowMs,
        freshnessSec: 15,
        offlineTimeoutSec: 150,
        isSimulating: false,
      }).isTelemetryFresh
    ).toBe(false);

    expect(
      isMonitoringSessionValid({
        isSimulating: false,
        assignedDevice: 'pi4_node_1',
        isFaceSessionVerified: false,
        telemetry: makeFreshTelemetry({ piSessionStatus: 'WAIT_LOGIN', postureStatus: -1 }),
        currentUserId: 'uid_user_1',
      })
    ).toBe(false);
  });

  it('19. Extended: posture_status=4 (legacy long sitting) stays in sitting group and continues incrementing timers', () => {
    const legacy4 = makeFreshTelemetry({ postureStatus: 4, postureLabel: 'Ngồi quá lâu' });
    const cls = classifyTelemetryActivity(legacy4, true);
    expect(cls.kind).toBe('sitting');
    expect(cls.isLegacyStatus4).toBe(true);

    const res = advanceWebFallbackTimeStats({
      prevStats: { ...EMPTY_TIME_STATS, sittingSeconds: 3600, continuousSittingSeconds: 3600 },
      prevLongSittingAlert: false,
      telemetry: legacy4,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(res.incremented).toBe(true);
    expect(res.nextStats.sittingSeconds).toBe(3601);
    expect(res.nextStats.continuousSittingSeconds).toBe(3601);
    expect(res.nextLongSittingAlert).toBe(true);
  });

  it('20. Extended: ABSENT (status=2, tracking_active=false) vs WAIT_LOGIN vs CAMERA_ERROR vs OFFLINE — mutually exclusive per tick', () => {
    const absent = makeFreshTelemetry({ postureStatus: 2, trackingActive: false, inZone: false, postureLabel: 'Vắng / Không phát hiện' });
    const waitLogin = makeFreshTelemetry({ postureStatus: -1, trackingActive: false, inZone: false, piSessionStatus: 'WAIT_LOGIN', postureLabel: 'Chờ xác thực khuôn mặt' });
    const camError = makeFreshTelemetry({ postureStatus: -1, trackingActive: false, inZone: false, postureLabel: 'Lỗi kết nối Camera' });

    expect(classifyTelemetryActivity(absent, true).kind).toBe('moving');
    expect(classifyTelemetryActivity(waitLogin, false).kind).toBe('inactive');
    expect(classifyTelemetryActivity(camError, false).kind).toBe('inactive');

    // Only ABSENT increments movingSeconds, and only movingSeconds (not sitting or standing)
    const rAbsent = advanceWebFallbackTimeStats({
      prevStats: EMPTY_TIME_STATS,
      prevLongSittingAlert: false,
      telemetry: absent,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    });
    expect(rAbsent.nextStats.movingSeconds).toBe(1);
    expect(rAbsent.nextStats.sittingSeconds).toBe(0);
    expect(rAbsent.nextStats.standingSeconds).toBe(0);

    // CAMERA_ERROR does not increment anything
    const rCamErr = advanceWebFallbackTimeStats({
      prevStats: rAbsent.nextStats,
      prevLongSittingAlert: false,
      telemetry: camError,
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: false,
      piTimeSourceUsed: false,
    });
    expect(rCamErr.incremented).toBe(false);
    expect(rCamErr.nextStats.movingSeconds).toBe(1);
  });

  it('21. Extended: badPostureSeconds resets to 0 when posture recovers (preserving TFT/prolonged-bad semantics) while dailyBadPostureSeconds accumulates', () => {
    let stats: TimeCalculations = { ...EMPTY_TIME_STATS };
    // 30s bad posture -> crosses threshold & TFT code 3
    for (let i = 0; i < 30; i++) {
      stats = advanceWebFallbackTimeStats({
        prevStats: stats,
        prevLongSittingAlert: false,
        telemetry: makeFreshTelemetry({ postureStatus: 1 }),
        thresholds: baseThresholds,
        isSimulating: false,
        isPiOnline: true,
        isTelemetryFresh: true,
        isSessionValid: true,
        piTimeSourceUsed: false,
      }).nextStats;
    }
    expect(stats.badPostureSeconds).toBe(30);
    expect(stats.dailyBadPostureSeconds).toBe(30);
    expect(calculateTftStatusCode(true, true, stats.badPostureSeconds, stats.continuousSittingSeconds, 30, 3600).status_code).toBe(3);

    // Recover to good posture (0) -> continuous bad resets to 0, dailyBadPostureSeconds stays 30
    stats = advanceWebFallbackTimeStats({
      prevStats: stats,
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isSessionValid: true,
      piTimeSourceUsed: false,
    }).nextStats;
    expect(stats.badPostureSeconds).toBe(0);
    expect(stats.dailyBadPostureSeconds).toBe(30);
    expect(calculateTftStatusCode(true, false, stats.badPostureSeconds, stats.continuousSittingSeconds, 30, 3600).status_code).toBe(0);
  });

  it('22. Extended: Multi-tab leader lock coordinates 2 tabs without double-counting and transfers leadership on destroy()', () => {
    const memStore = new Map<string, string>();
    const channels = new Map<string, Set<{ onmessage: ((ev: any) => void) | null }>>();

    class MockBroadcastChannel {
      name: string;
      onmessage: ((ev: any) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        if (!channels.has(name)) channels.set(name, new Set());
        channels.get(name)!.add(this);
      }
      postMessage(data: any) {
        for (const peer of channels.get(this.name) || []) {
          if (peer !== this) peer.onmessage?.({ data });
        }
      }
      close() {
        channels.get(this.name)?.delete(this);
      }
    }

    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => memStore.set(k, v),
        removeItem: (k: string) => memStore.delete(k),
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal('navigator', {});

    const receivedOnTab2: number[] = [];
    const tab1 = createFallbackTabCoordinator({ uid: 'uid_user_1', deviceId: 'pi4_node_1' });
    const tab2 = createFallbackTabCoordinator({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      onRemoteTimeSync: payload => receivedOnTab2.push(payload.timeStats.sittingSeconds),
    });

    expect(tab1.isLeader()).toBe(true);
    expect(tab2.isLeader()).toBe(false);

    // Only leader broadcasts tick -> follower receives exact count without advancing its own timer
    tab1.broadcastTimeSync({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey: '2026-11-29',
      sessionKey: 'default',
      timeStats: { ...EMPTY_TIME_STATS, sittingSeconds: 12 },
      longSittingAlert: false,
      updatedAtMs: Date.now(),
    });
    expect(receivedOnTab2).toEqual([12]);

    // Closing tab1 transfers lease after expiry
    tab1.destroy();
    vi.advanceTimersByTime(5000);
    expect(tab2.isLeader()).toBe(true);
    tab2.destroy();
  });

  it('23. Extended: F5 before 00:00 vs F5 after 00:00 VN resets daily totals and preserves cycle only for matching sessionKey', () => {
    const storage = createMemoryStorage();
    // 2026-11-29 23:59:50 Asia/Ho_Chi_Minh = 2026-11-29T16:59:50Z
    const beforeMidnightMs = Date.parse('2026-11-29T16:59:50.000Z');
    const dayBefore = getVietnamDateKey(beforeMidnightMs);
    expect(dayBefore).toBe('2026-11-29');

    saveFallbackDailyTotals(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        dateKey: dayBefore,
        sittingSeconds: 7200,
        standingSeconds: 600,
        movingSeconds: 300,
        dailyBadPostureSeconds: 50,
        updatedAtMs: beforeMidnightMs,
      },
      storage
    );
    saveFallbackCycleState(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        sessionKey: 'assign_overnight',
        continuousSittingSeconds: 3900,
        continuousStandingSeconds: 0,
        badPostureSeconds: 10,
        longSittingAlert: true,
        updatedAtMs: beforeMidnightMs,
      },
      storage
    );

    // F5 before midnight -> daily & cycle both restored
    const f5Before = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey: dayBefore,
      expectedSessionKey: 'assign_overnight',
      storage,
    });
    expect(f5Before.timeStats.sittingSeconds).toBe(7200);
    expect(f5Before.timeStats.continuousSittingSeconds).toBe(3900);
    expect(f5Before.longSittingAlert).toBe(true);

    // F5 after midnight (2026-11-30 00:01:00 VN = 2026-11-29T17:01:00Z) -> daily resets to 0, matching session cycle stays
    const afterMidnightKey = getVietnamDateKey('2026-11-29T17:01:00.000Z');
    expect(afterMidnightKey).toBe('2026-11-30');
    const f5AfterSameSession = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey: afterMidnightKey,
      expectedSessionKey: 'assign_overnight',
      storage,
    });
    expect(f5AfterSameSession.hasRestoredDailyData).toBe(false);
    expect(f5AfterSameSession.timeStats.sittingSeconds).toBe(0);
    expect(f5AfterSameSession.timeStats.continuousSittingSeconds).toBe(3900);
    expect(f5AfterSameSession.longSittingAlert).toBe(true);

    // F5 after midnight with NEW sessionKey -> cycle does not leak across sessions
    const f5AfterNewSession = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey: afterMidnightKey,
      expectedSessionKey: 'assign_morning_new',
      storage,
    });
    expect(f5AfterNewSession.timeStats.continuousSittingSeconds).toBe(0);
    expect(f5AfterNewSession.longSittingAlert).toBe(false);
  });

  it('24. Extended: Closing Web -> pausing 30 minutes -> reopening same day restores previous totals with zero gap backfill', () => {
    const storage = createMemoryStorage();
    const closeTimeMs = Date.now();
    const dateKey = getVietnamDateKey(closeTimeMs);

    saveFallbackDailyTotals(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        dateKey,
        sittingSeconds: 1500,
        standingSeconds: 200,
        movingSeconds: 100,
        dailyBadPostureSeconds: 15,
        updatedAtMs: closeTimeMs,
      },
      storage
    );
    saveFallbackCycleState(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        sessionKey: 'default',
        continuousSittingSeconds: 1500,
        continuousStandingSeconds: 0,
        badPostureSeconds: 0,
        longSittingAlert: false,
        updatedAtMs: closeTimeMs,
      },
      storage
    );

    vi.advanceTimersByTime(30 * 60 * 1000);
    const reopen = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey: getVietnamDateKey(Date.now()),
      expectedSessionKey: 'default',
      storage,
    });
    expect(reopen.timeStats.sittingSeconds).toBe(1500);
    expect(reopen.timeStats.continuousSittingSeconds).toBe(1500);
    expect(reopen.timeStats.standingSeconds).toBe(200);
    expect(reopen.timeStats.movingSeconds).toBe(100);
  });

  it('25. Extended: Corrupted JSON / invalid negative numbers / mismatched session / clear resets safely without crashing', () => {
    const storage = createMemoryStorage();
    const dateKey = '2026-11-29';

    storage.setItem(buildFallbackDailyKey('uid_user_1', 'pi4_node_1', dateKey), '{broken-json');
    storage.setItem(buildFallbackCycleKey('uid_user_1', 'pi4_node_1'), JSON.stringify({ version: 1, uid: 'uid_user_1', deviceId: 'pi4_node_1', sessionKey: 'old', continuousSittingSeconds: -99 }));

    expect(loadFallbackDailyTotals('uid_user_1', 'pi4_node_1', dateKey, storage)).toBeNull();
    expect(loadFallbackCycleState('uid_user_1', 'pi4_node_1', 'new', storage)).toBeNull();

    const safe = restoreCombinedFallbackTimeStats({
      uid: 'uid_user_1',
      deviceId: 'pi4_node_1',
      dateKey,
      expectedSessionKey: 'new',
      storage,
    });
    expect(safe.timeStats).toEqual(EMPTY_TIME_STATS);
    expect(safe.longSittingAlert).toBe(false);

    // Clear removes both daily and cycle entries cleanly
    saveFallbackDailyTotals(
      {
        uid: 'uid_user_1',
        deviceId: 'pi4_node_1',
        dateKey,
        sittingSeconds: 50,
        standingSeconds: 0,
        movingSeconds: 0,
        dailyBadPostureSeconds: 0,
        updatedAtMs: Date.now(),
      },
      storage
    );
    clearFallbackStateForUserDevice('uid_user_1', 'pi4_node_1', dateKey, storage);
    expect(loadFallbackDailyTotals('uid_user_1', 'pi4_node_1', dateKey, storage)).toBeNull();
  });

  it('26. Extended: Pi counter source lock-in & day/metadata validation prevents fallback hijack and rejects stale/cross-day docs', () => {
    // When Pi source is active, even if telemetry goes stale later, Web fallback remains locked out
    const lockedFrozen = advanceWebFallbackTimeStats({
      prevStats: { ...EMPTY_TIME_STATS, sittingSeconds: 5000, continuousSittingSeconds: 1200 },
      prevLongSittingAlert: false,
      telemetry: makeFreshTelemetry({ postureStatus: 0 }),
      thresholds: baseThresholds,
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: false,
      isSessionValid: true,
      piTimeSourceUsed: true,
    });
    expect(lockedFrozen.incremented).toBe(false);
    expect(lockedFrozen.nextStats.sittingSeconds).toBe(5000);

    // Cross-day old Pi doc (> 12h old) does not accept daily totals and does not leak old cycle
    const oldEval = evaluatePiTimeSnapshotForDay({
      snapshotDateKey: '2026-11-20',
      snapshotUpdatedAtMs: Date.parse('2026-11-20T10:00:00.000Z'),
      nowMs: Date.parse('2026-11-29T10:00:00.000Z'),
    });
    expect(oldEval.acceptDailyTotals).toBe(false);
    expect(oldEval.waitingForTodayData).toBe(true);
    expect(oldEval.preserveContinuousCycleFromYesterday).toBe(false);
  });

  it('27. Extended: Updating telemetryFreshnessSec & piOfflineTimeoutSec enforces telemetryFreshnessSec <= piOfflineTimeoutSec', () => {
    const pairValid = normalizeTimeoutPair(20, 150);
    expect(pairValid).toEqual({ piOfflineTimeoutSec: 150, telemetryFreshnessSec: 20 });

    // Clamps freshness when > offlineTimeoutSec
    const pairClamped = normalizeTimeoutPair(200, 90);
    expect(pairClamped).toEqual({ piOfflineTimeoutSec: 90, telemetryFreshnessSec: 90 });

    const sanitized = sanitizeThresholds({ piOfflineTimeoutSec: 60, telemetryFreshnessSec: 120 });
    expect(sanitized.piOfflineTimeoutSec).toBe(60);
    expect(sanitized.telemetryFreshnessSec).toBe(60);

    // AlertSettingsModal renders inline warning when telemetryFreshnessSec > piOfflineTimeoutSec
    const modalHtml = renderToStaticMarkup(
      React.createElement(AlertSettingsModal, {
        isOpen: true,
        onClose: () => {},
        thresholds: { ...baseThresholds, piOfflineTimeoutSec: 60, telemetryFreshnessSec: 90 },
        onSave: () => {},
        currentUser: demoUser,
      })
    );
    expect(modalHtml).toContain('Độ tươi Telemetry đang lớn hơn Pi Offline Timeout');
    expect(modalHtml).toContain('Độ tươi Telemetry (giây)');
    expect(modalHtml).toContain('Pi Offline Timeout (giây)');
  });
});
