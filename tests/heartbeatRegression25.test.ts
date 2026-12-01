import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  advanceActivityTimeStats,
  applyMidnightRolloverToTimeStats,
  computePiOnlineStatus,
  computeTelemetryFreshness,
  deriveSystemUiStatus,
  EMPTY_TIME_STATS,
  evaluatePiTimeSnapshot,
  extractPiHeartbeatMs,
  isPiStoppedSignal,
  MAX_FUTURE_CLOCK_SKEW_MS,
  parsePiTimestampMs,
  shouldTriggerAbsentAudio,
} from '../src/domain/piLiveness';
import { normalizeTelemetry } from '../src/services/deviceTelemetry';
import { DEFAULT_PI_THRESHOLDS, sanitizeThresholds } from '../src/services/piSettingsService';
import { TopNav } from '../src/components/TopNav';
import { Sidebar } from '../src/components/Sidebar';
import { TimeCounters } from '../src/components/TimeCounters';
import { TelemetryDebugPanel, TelemetryDebugData } from '../src/components/TelemetryDebugPanel';
import { AlertThresholds, AuthUser, HealthTelemetry, SupabaseConnectionConfig } from '../src/types';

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

const demoUser: AuthUser = {
  id: 'uid-alice',
  username: 'alice',
  email: 'alice@example.com',
  fullName: 'Alice Nguyen',
  role: 'employee',
  device: 'pi4_node_1',
  deviceId: 'pi4_node_1',
};

const supabaseCfg: SupabaseConnectionConfig = {
  url: 'https://example.supabase.co',
  anonKey: 'anon-key',
  isConnected: true,
};

function makeTelemetry(overrides: Partial<HealthTelemetry> = {}): HealthTelemetry {
  return {
    bpm: 74,
    spo2: 98,
    postureStatus: 0,
    postureLabel: 'Tư thế ĐÚNG',
    trackingActive: true,
    inZone: true,
    timestamp: new Date().toISOString(),
    source: 'Pi 4 - pi4_node_1',
    confidence: 96,
    isStale: false,
    ...overrides,
  };
}

describe('Heartbeat, SFace Fail-Closed, STOPPED, Audio Gate & Timer Regression (25 Cases)', () => {
  it('Case 1: isPiStoppedSignal detects STOPPED in session/device status, reason, and Vietnamese label', () => {
    expect(isPiStoppedSignal({ status: 'WAIT_LOGIN', reason: 'STOPPED' })).toBe(true);
    expect(isPiStoppedSignal({ session_status: 'STOPPED' })).toBe(true);
    expect(isPiStoppedSignal({ posture_label: 'Đã kết thúc phiên' })).toBe(true);
    expect(isPiStoppedSignal({ status: 'WAIT_LOGIN', reason: 'STARTUP' })).toBe(false);
    expect(isPiStoppedSignal({ session_status: 'VERIFIED', posture_status: 0 })).toBe(false);
  });

  it('Case 2: extractPiHeartbeatMs rejects STOPPED documents even with a fresh updated_at/timestamp', () => {
    const nowMs = Date.now();
    const stoppedSession = {
      status: 'WAIT_LOGIN',
      reason: 'STOPPED',
      updated_at: new Date(nowMs).toISOString(),
      heartbeat_at: new Date(nowMs).toISOString(),
    };
    const stoppedDevice = {
      session_status: 'STOPPED',
      posture_label: 'Đã kết thúc phiên',
      timestamp: new Date(nowMs).toISOString(),
    };
    expect(extractPiHeartbeatMs(stoppedSession, nowMs)).toBeNull();
    expect(extractPiHeartbeatMs(stoppedDevice, nowMs)).toBeNull();
  });

  it('Case 3: normalizeTelemetry zeroes metrics, locks postureStatus=-1, and marks isStopped=true on STOPPED payload', () => {
    const nowIso = new Date().toISOString();
    const norm = normalizeTelemetry(
      {
        session_status: 'STOPPED',
        posture_status: 0,
        bpm: 82,
        spo2: 99,
        tracking_active: true,
        is_in_zone: true,
        face_verified: true,
        timestamp: nowIso,
      },
      'Pi 4 - pi4_node_1'
    );
    expect(norm.isStopped).toBe(true);
    expect(norm.isStale).toBe(true);
    expect(norm.postureStatus).toBe(-1);
    expect(norm.trackingActive).toBe(false);
    expect(norm.inZone).toBe(false);
    expect(norm.faceVerified).toBe(false);
    expect(norm.bpm).toBe(0);
    expect(norm.spo2).toBe(0);
    expect(norm.piTimestampValid).toBe(false);
  });

  it('Case 4: normalizeTelemetry marks WAIT_LOGIN as unverified with postureStatus=-1 and bpm/spo2=0', () => {
    const nowIso = new Date().toISOString();
    const norm = normalizeTelemetry(
      {
        session_status: 'WAIT_LOGIN',
        posture_status: 0,
        posture_label: 'Chưa xác thực khuôn mặt',
        bpm: 75,
        spo2: 98,
        tracking_active: true,
        is_in_zone: true,
        timestamp: nowIso,
      },
      'Pi 4 - pi4_node_1'
    );
    expect(norm.isStopped).toBe(false);
    expect(norm.faceVerified).toBe(false);
    expect(norm.postureStatus).toBe(-1);
    expect(norm.trackingActive).toBe(false);
    expect(norm.inZone).toBe(false);
    expect(norm.bpm).toBe(0);
    expect(norm.spo2).toBe(0);
  });

  it('Case 5: cleared_at blocks stale placeholder heartbeats, but accepts newer Pi heartbeat after cleared_at', () => {
    const nowMs = Date.now();
    const clearedDoc = {
      cleared_at: new Date(nowMs - 5000).toISOString(),
      timestamp: new Date(nowMs - 5000).toISOString(),
      source: 'Đã xóa dữ liệu trên Firebase',
      posture_status: -1,
    };
    expect(extractPiHeartbeatMs(clearedDoc, nowMs)).toBeNull();

    const recoveredPiDoc = {
      cleared_at: new Date(nowMs - 10000).toISOString(),
      heartbeat_at: new Date(nowMs - 2000).toISOString(),
      timestamp: new Date(nowMs - 2000).toISOString(),
      posture_status: 0,
      tracking_active: true,
      userId: 'uid-alice',
      session_status: 'VERIFIED',
    };
    expect(extractPiHeartbeatMs(recoveredPiDoc, nowMs)).toBe(nowMs - 2000);
  });

  it('Case 6: Future clock skew >120s is rejected across parsePiTimestampMs, liveness, and freshness', () => {
    const nowMs = 1_750_000_000_000;
    const withinSkew = nowMs + MAX_FUTURE_CLOCK_SKEW_MS - 1000;
    const beyondSkew = nowMs + MAX_FUTURE_CLOCK_SKEW_MS + 5000;

    expect(parsePiTimestampMs(withinSkew, nowMs)).toBe(withinSkew);
    expect(parsePiTimestampMs(beyondSkew, nowMs)).toBeNull();

    expect(
      computePiOnlineStatus({ lastPiTimestampMs: beyondSkew, nowMs, timeoutSec: 150, isSimulating: false }).isPiOnline
    ).toBe(false);
    expect(
      computeTelemetryFreshness({ lastTelemetryMs: beyondSkew, nowMs, freshnessSec: 15, isSimulating: false }).isTelemetryFresh
    ).toBe(false);
  });

  it('Case 7: sanitizeThresholds clamps telemetryFreshnessSec <= piOfflineTimeoutSec cleanly', () => {
    const clamped = sanitizeThresholds({ piOfflineTimeoutSec: 30, telemetryFreshnessSec: 120 });
    expect(clamped.piOfflineTimeoutSec).toBe(30);
    expect(clamped.telemetryFreshnessSec).toBe(30);
  });

  it('Case 8: shouldTriggerAbsentAudio blocks ABSENT audio when Pi goes offline or stopped', () => {
    const offlineGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: false,
      isTelemetryFresh: false,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      isStopped: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(offlineGate.triggerAbsent).toBe(false);
    expect(offlineGate.nextWasAbsent).toBeNull();
    expect(offlineGate.reason).toBe('PI_OFFLINE');

    const stoppedGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      isStopped: true,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(stoppedGate.triggerAbsent).toBe(false);
    expect(stoppedGate.nextWasAbsent).toBeNull();
    expect(stoppedGate.reason).toBe('STOPPED_OR_CLEARED');
  });

  it('Case 9: shouldTriggerAbsentAudio blocks ABSENT audio during WAIT_LOGIN / unverified SFace', () => {
    const waitLoginGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: false,
      isWaitingFaceAuth: true,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(waitLoginGate.triggerAbsent).toBe(false);
    expect(waitLoginGate.nextWasAbsent).toBeNull();
    expect(waitLoginGate.reason).toBe('FACE_UNVERIFIED_OR_WAIT_LOGIN');
  });

  it('Case 10: shouldTriggerAbsentAudio blocks ABSENT audio on stale telemetry, camera error, and UID/session mismatch', () => {
    const staleGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: false,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(staleGate.triggerAbsent).toBe(false);
    expect(staleGate.reason).toBe('TELEMETRY_STALE');

    const camGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: true,
      postureStatus: -1,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(camGate.triggerAbsent).toBe(false);
    expect(camGate.reason).toBe('CAMERA_ERROR');

    const uidGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
      currentUid: 'uid-alice',
      telemetryUid: 'uid-bob',
    });
    expect(uidGate.triggerAbsent).toBe(false);
    expect(uidGate.reason).toBe('UID_MISMATCH');

    const sessGate = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
      activeSessionId: 'sess-1',
      telemetrySessionId: 'sess-2',
    });
    expect(sessGate.triggerAbsent).toBe(false);
    expect(sessGate.reason).toBe('SESSION_MISMATCH');
  });

  it('Case 11: shouldTriggerAbsentAudio suppresses initial baseline after login/F5 and fires ONLY on verified present -> ABSENT -> present transitions', () => {
    const baselineAbsent = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: null,
    });
    expect(baselineAbsent.triggerAbsent).toBe(false);
    expect(baselineAbsent.nextWasAbsent).toBe(true);
    expect(baselineAbsent.reason).toBe('BASELINE_ABSENT');

    const baselinePresent = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 0,
      inZone: true,
      trackingActive: true,
      prevWasAbsent: null,
    });
    expect(baselinePresent.triggerAbsent).toBe(false);
    expect(baselinePresent.nextWasAbsent).toBe(false);

    const standingNotAbsent = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 5,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(standingNotAbsent.triggerAbsent).toBe(false);
    expect(standingNotAbsent.nextWasAbsent).toBe(false);

    const genuineLeave = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 2,
      inZone: false,
      trackingActive: false,
      prevWasAbsent: false,
    });
    expect(genuineLeave.triggerAbsent).toBe(true);
    expect(genuineLeave.nextWasAbsent).toBe(true);

    const genuineReturn = shouldTriggerAbsentAudio({
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isWaitingFaceAuth: false,
      isCameraError: false,
      postureStatus: 0,
      inZone: true,
      trackingActive: true,
      prevWasAbsent: true,
    });
    expect(genuineReturn.triggerReturn).toBe(true);
    expect(genuineReturn.nextWasAbsent).toBe(false);
  });

  it('Case 12: deriveSystemUiStatus maintains strict 7-state priority order and never shows ONLINE_WAIT_FACE when STOPPED or OFFLINE', () => {
    expect(
      deriveSystemUiStatus({
        isSimulating: true,
        connectionStatus: 'OFFLINE',
        isPiOnline: false,
        isStopped: true,
      }).uiStatus
    ).toBe('SIMULATION');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'CHECKING',
        isFirebaseConnected: true,
        isPiOnline: false,
        isFaceSessionVerified: false,
      }).uiStatus
    ).toBe('CHECKING');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'UNREACHABLE',
        isFirebaseConnected: false,
        isPiOnline: true,
        isFaceSessionVerified: false,
      }).uiStatus
    ).toBe('UNREACHABLE');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'ONLINE',
        isFirebaseConnected: true,
        isPiOnline: true,
        isFaceSessionVerified: false,
        isStopped: true,
      }).uiStatus
    ).toBe('OFFLINE');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'ONLINE',
        isFirebaseConnected: true,
        isPiOnline: false,
        isFaceSessionVerified: false,
      }).uiStatus
    ).toBe('OFFLINE');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'ONLINE',
        isFirebaseConnected: true,
        isPiOnline: true,
        isTelemetryFresh: false,
        isFaceSessionVerified: false,
      }).uiStatus
    ).toBe('ONLINE_WAIT_FACE');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'ONLINE',
        isFirebaseConnected: true,
        isPiOnline: true,
        isTelemetryFresh: false,
        isFaceSessionVerified: true,
      }).uiStatus
    ).toBe('ONLINE_STALE_TELEMETRY');

    expect(
      deriveSystemUiStatus({
        isSimulating: false,
        connectionStatus: 'ONLINE',
        isFirebaseConnected: true,
        isPiOnline: true,
        isTelemetryFresh: true,
        isFaceSessionVerified: true,
      }).uiStatus
    ).toBe('ONLINE_MONITORING');
  });

  it('Case 13: TopNav, Sidebar, and TimeCounters stay 100% consistent in CHECKING, OFFLINE/STOPPED, WAIT_FACE, STALE, and LIVE', () => {
    const commonTop = {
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
      supabaseConfig: supabaseCfg,
    };
    const commonSide = {
      activeTab: 'overview' as const,
      setActiveTab: () => {},
      currentUser: demoUser,
      isManager: false,
      pendingTasksCount: 0,
      totalLogsCount: 0,
      isConnected: true,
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
    };

    const topChecking = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonTop, deviceConnectionStatus: 'CHECKING', isPiOnline: false, isFaceSessionVerified: false })
    );
    const sideChecking = renderToStaticMarkup(
      React.createElement(Sidebar, { ...commonSide, deviceConnectionStatus: 'CHECKING', isPiOnline: false, isFaceSessionVerified: false })
    );
    const timersChecking = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: { ...EMPTY_TIME_STATS },
        thresholds,
        onResetTimers: () => {},
        isSimulating: false,
        isPiOnline: false,
        isTelemetryFresh: false,
        isFaceVerified: false,
        deviceConnectionStatus: 'CHECKING',
      })
    );
    expect(topChecking).toContain('Đang kiểm tra Pi 4...');
    expect(sideChecking).toContain('CHECKING');
    expect(timersChecking).toContain('Đang kiểm tra kết nối Raspberry Pi 4');

    const topStopped = renderToStaticMarkup(
      React.createElement(TopNav, { ...commonTop, deviceConnectionStatus: 'ONLINE', isPiOnline: true, isFaceSessionVerified: false, isStopped: true })
    );
    const sideStopped = renderToStaticMarkup(
      React.createElement(Sidebar, { ...commonSide, deviceConnectionStatus: 'ONLINE', isPiOnline: true, isFaceSessionVerified: false, isStopped: true })
    );
    expect(topStopped).toContain('Pi 4 Ngoại tuyến');
    expect(topStopped).not.toContain('Chờ khuôn mặt');
    expect(sideStopped).toContain('PI OFF');
  });

  it('Case 14: TelemetryDebugPanel renders listener, heartbeat reset, snapshot rx/ok/rej, and audio gate diagnostics', () => {
    const data: TelemetryDebugData = {
      uid: 'uid-alice',
      assignedDevice: 'pi4_node_1',
      isFirebaseConnected: true,
      deviceConnectionStatus: 'ONLINE',
      systemUiStatus: 'ONLINE_MONITORING',
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      faceSessionStatus: 'VERIFIED',
      piSessionId: 'sess-xyz',
      isPiCounterFresh: true,
      counterSource: 'PI',
      piOfflineTimeoutSec: 150,
      telemetryFreshnessSec: 15,
      lastPiHeartbeatMs: Date.now() - 2000,
      lastTelemetryPacketMs: Date.now() - 1000,
      lastPiCounterUpdatedMs: Date.now() - 1500,
      docPath: 'devices/pi4_node_1',
      rawPostureStatus: 0,
      normalizedPostureStatus: 0,
      rawTrackingActive: true,
      normalizedTrackingActive: true,
      inZone: true,
      longSittingAlert: false,
      currentVietnamDateKey: '2026-11-30',
      lastTimerTickMs: Date.now() - 1000,
      pauseReason: null,
      listenerInitCount: 1,
      listenerTeardownCount: 0,
      heartbeatResetCount: 1,
      lastHeartbeatResetReason: 'INITIAL_SCOPE',
      snapshotsReceived: 12,
      snapshotsAccepted: 11,
      snapshotsRejected: 1,
      lastRejectionReason: 'PI_STOPPED',
      lastAudioEvent: 'BLOCKED',
      lastAudioReason: 'PI_OFFLINE',
    };
    const html = renderToStaticMarkup(
      React.createElement(TelemetryDebugPanel, { data, isOpen: true, onToggle: () => {} })
    );
    expect(html).toContain('ONLINE / ONLINE_MONITORING');
    expect(html).toContain('sess-xyz');
    expect(html).toContain('1 / 0');
    expect(html).toContain('12 / 11 / 1');
    expect(html).toContain('PI_STOPPED');
    expect(html).toContain('BLOCKED (PI_OFFLINE)');
  });

  it('Case 15: Continuous 5s/60s/150s liveness progression keeps Pi ONLINE when 10s heartbeats arrive and flips OFFLINE cleanly after 150s silence', () => {
    const t0 = 1_750_000_000_000;
    let lastHb = t0;
    let lastTel = t0;

    // 5s mark
    expect(computePiOnlineStatus({ lastPiTimestampMs: lastHb, nowMs: t0 + 5_000, timeoutSec: 150 }).isPiOnline).toBe(true);
    expect(computeTelemetryFreshness({ lastTelemetryMs: lastTel, nowMs: t0 + 5_000, freshnessSec: 15 }).isTelemetryFresh).toBe(true);

    // Periodic 10s heartbeats up to 160s keep both Pi online and telemetry fresh
    for (let sec = 10; sec <= 160; sec += 10) {
      lastHb = t0 + sec * 1000;
      lastTel = t0 + sec * 1000;
      expect(computePiOnlineStatus({ lastPiTimestampMs: lastHb, nowMs: lastHb + 2000, timeoutSec: 150 }).isPiOnline).toBe(true);
      expect(computeTelemetryFreshness({ lastTelemetryMs: lastTel, nowMs: lastTel + 2000, freshnessSec: 15 }).isTelemetryFresh).toBe(true);
    }

    // Silence starting after t0+160s: >15s is stale telemetry, >150s is Pi offline
    expect(computeTelemetryFreshness({ lastTelemetryMs: lastTel, nowMs: lastTel + 16_000, freshnessSec: 15 }).isTelemetryFresh).toBe(false);
    expect(computePiOnlineStatus({ lastPiTimestampMs: lastHb, nowMs: lastHb + 16_000, timeoutSec: 150 }).isPiOnline).toBe(true);
    expect(computePiOnlineStatus({ lastPiTimestampMs: lastHb, nowMs: lastHb + 151_000, timeoutSec: 150 }).isPiOnline).toBe(false);
  });

  it('Case 16: Offline -> Online recovery works cleanly on fresh Pi heartbeat without stale doc rejection', () => {
    const t0 = 1_750_000_000_000;
    const offlineState = computePiOnlineStatus({ lastPiTimestampMs: t0, nowMs: t0 + 200_000, timeoutSec: 150 });
    expect(offlineState.isPiOnline).toBe(false);

    const tRecover = t0 + 205_000;
    const hb = extractPiHeartbeatMs(
      {
        session_status: 'VERIFIED',
        posture_status: 0,
        tracking_active: true,
        heartbeat_at: new Date(tRecover).toISOString(),
        timestamp: new Date(tRecover).toISOString(),
        cleared_at: null,
      },
      tRecover + 1000
    );
    expect(hb).toBe(tRecover);
    expect(computePiOnlineStatus({ lastPiTimestampMs: hb, nowMs: tRecover + 1000, timeoutSec: 150 }).isPiOnline).toBe(true);
    expect(computeTelemetryFreshness({ lastTelemetryMs: hb, nowMs: tRecover + 1000, freshnessSec: 15 }).isTelemetryFresh).toBe(true);
  });

  it('Case 17: evaluatePiTimeSnapshot rejects yesterday office_health_time doc for daily totals and freshness while preserving overnight continuous sitting', () => {
    const nowMs = Date.parse('2026-11-30T17:01:00.000Z'); // 2026-12-01 00:01 Asia/Ho_Chi_Minh
    const res = evaluatePiTimeSnapshot({
      snapshotUid: 'uid-alice',
      expectedUid: 'uid-alice',
      snapshotDeviceId: 'pi4_node_1',
      expectedDeviceId: 'pi4_node_1',
      snapshotDateKey: '2026-11-30',
      snapshotUpdatedAtMs: nowMs - 120_000,
      nowMs,
      offlineTimeoutSec: 150,
    });
    expect(res.accepted).toBe(true);
    expect(res.acceptDailyTotals).toBe(false);
    expect(res.waitingForTodayData).toBe(true);
    expect(res.isPiCounterFresh).toBe(false);
    expect(res.preserveContinuousCycleFromYesterday).toBe(true);
  });

  it('Case 18: All 4 activity timers (sitting, continuousSitting, standing, moving) advance properly in guarded WEB_FALLBACK', () => {
    let stats = { ...EMPTY_TIME_STATS };
    const opts = {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
      currentLongSittingAlert: false,
    };

    // 3s sitting
    for (let i = 0; i < 3; i++) {
      stats = advanceActivityTimeStats(stats, makeTelemetry({ postureStatus: 0, trackingActive: true, inZone: true }), thresholds, opts).nextStats;
    }
    expect(stats.sittingSeconds).toBe(3);
    expect(stats.continuousSittingSeconds).toBe(3);

    // 2s standing (brief < standingResetSec: pauses continuousSitting without resetting)
    for (let i = 0; i < 2; i++) {
      stats = advanceActivityTimeStats(stats, makeTelemetry({ postureStatus: 5, postureLabel: 'Tư thế ĐỨNG', trackingActive: true }), thresholds, opts).nextStats;
    }
    expect(stats.standingSeconds).toBe(2);
    expect(stats.continuousStandingSeconds).toBe(2);
    expect(stats.continuousSittingSeconds).toBe(3);

    // 2s moving/absent
    for (let i = 0; i < 2; i++) {
      stats = advanceActivityTimeStats(stats, makeTelemetry({ postureStatus: 2, postureLabel: 'NGOÀI VÙNG CAMERA', trackingActive: false, inZone: false }), thresholds, opts).nextStats;
    }
    expect(stats.movingSeconds).toBe(2);
    expect(stats.continuousStandingSeconds).toBe(0);
    expect(stats.continuousSittingSeconds).toBe(3);
  });

  it('Case 19: Brief standing pauses continuousSittingSeconds; sustained standing >= standingResetSec resets it and clears longSittingAlert', () => {
    const customThresh = { ...thresholds, longSittingSec: 10, standingTargetSec: 5, standingResetSec: 5 };
    let stats = { ...EMPTY_TIME_STATS, sittingSeconds: 10, continuousSittingSeconds: 10 };
    const opts = {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
      currentLongSittingAlert: true,
    };

    for (let i = 0; i < 4; i++) {
      const r = advanceActivityTimeStats(stats, makeTelemetry({ postureStatus: 5, postureLabel: 'Đứng' }), customThresh, opts);
      stats = r.nextStats;
      expect(r.shouldClearLongSittingAlert).toBe(false);
      expect(stats.continuousSittingSeconds).toBe(10);
    }

    const r5 = advanceActivityTimeStats(stats, makeTelemetry({ postureStatus: 5, postureLabel: 'Đứng' }), customThresh, opts);
    expect(r5.shouldClearLongSittingAlert).toBe(true);
    expect(r5.nextStats.continuousSittingSeconds).toBe(0);
    expect(r5.nextStats.standingSeconds).toBe(5);
  });

  it('Case 20: Midnight rollover resets daily counters to 0 while preserving continuousSittingSeconds & continuousStandingSeconds', () => {
    const rolled = applyMidnightRolloverToTimeStats({
      sittingSeconds: 5000,
      standingSeconds: 900,
      movingSeconds: 450,
      badPostureSeconds: 320,
      continuousSittingSeconds: 1800,
      continuousStandingSeconds: 45,
      continuousBadPostureSeconds: 12,
      nextStandReminderAt: '2026-12-01T00:05:00.000Z',
      nextStandReminderInSec: 240,
    });
    expect(rolled.sittingSeconds).toBe(0);
    expect(rolled.standingSeconds).toBe(0);
    expect(rolled.movingSeconds).toBe(0);
    expect(rolled.badPostureSeconds).toBe(0);
    expect(rolled.continuousSittingSeconds).toBe(1800);
    expect(rolled.continuousStandingSeconds).toBe(45);
    expect(rolled.nextStandReminderInSec).toBe(240);
  });

  it('Case 21: App.tsx telemetry subscription hook does not depend on piOfflineTimeoutSec or handleIncomingTelemetry', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
    const subBlockMatch = appSrc.match(/subscribeToFirebaseTelemetry\([\s\S]*?\},\s*\[([\s\S]*?)\]\);/);
    expect(subBlockMatch).toBeTruthy();
    const deps = subBlockMatch![1];
    expect(deps).not.toContain('piOfflineTimeoutSec');
    expect(deps).not.toContain('handleIncomingTelemetry');
    expect(deps).toContain('assignedDevice');
    expect(deps).toContain('isSimulating');
  });

  it('Case 22: App.tsx initializes isFaceSessionVerified fail-closed (never unconditional useState(true))', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
    expect(appSrc).not.toContain('useState<boolean>(true);');
    expect(appSrc).toContain('setIsFaceSessionVerified(false)');
  });

  it('Case 23: ver4/mainnew.py includes heartbeat_at, cleared_at=None, source, and STOPPED heartbeat_at=None', () => {
    const py = fs.readFileSync(path.resolve(__dirname, '../ver4/mainnew.py'), 'utf8');
    expect(py).toContain('"heartbeat_at": __import__(\'firebase_admin\').firestore.SERVER_TIMESTAMP');
    expect(py).toContain('"cleared_at": None');
    expect(py).toContain('"source": "Pi 4 - MainNew"');
    expect(py).toContain('"session_status": "STOPPED"');
    expect(py).toContain('"heartbeat_at": None');
  });

  it('Case 24: v4.0/main.py uses HEARTBEAT_SECONDS = 10.0, publishes heartbeat_at/cleared_at/session fields, and writes STOPPED on exit', () => {
    const py = fs.readFileSync(path.resolve(__dirname, '../v4.0/main.py'), 'utf8');
    expect(py).toContain('HEARTBEAT_SECONDS = 10.0');
    expect(py).toContain('"heartbeat_at": firestore.SERVER_TIMESTAMP');
    expect(py).toContain('"cleared_at": None');
    expect(py).toContain('"source": "Pi 4 - v4.0"');
    expect(py).toContain('"session_status": "STOPPED"');
  });

  it('Case 25: v4.0/face/face_controller.py publishes periodic 45s heartbeat_at and session_id', () => {
    const py = fs.readFileSync(path.resolve(__dirname, '../v4.0/face/face_controller.py'), 'utf8');
    expect(py).toContain('self.heartbeat_interval_seconds = 45.0');
    expect(py).toContain("'session_id':");
    expect(py).toContain("'heartbeat_at': None if is_stopped else firestore.SERVER_TIMESTAMP");
  });
});
