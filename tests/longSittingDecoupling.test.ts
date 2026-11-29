import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { evaluateTelemetryState } from '../src/domain/telemetryEvaluator';
import { normalizeTelemetry } from '../src/services/deviceTelemetry';
import { sanitizeThresholds, DEFAULT_PI_THRESHOLDS } from '../src/services/piSettingsService';
import { mapRawDataToTelemetryLogs, calculateStats } from '../src/services/supabaseService';
import { normalizeHistoryLog } from '../src/services/historyService';
import {
  getLogPostureDisplay,
  getLogAlertBadges,
  isRecordLongSitting,
} from '../src/components/HistoryLogs';
import { TimeCounters } from '../src/components/TimeCounters';
import { calculateOHPSFromLogs } from '../src/utils/ohpsCalculator';
import { aggregateTelemetryByHour } from '../src/utils/hourlyAggregation';
import { buildPredictiveAnalytics } from '../src/utils/predictiveAnalytics';
import { AlertThresholds, TelemetryLog, TimeCalculations } from '../src/types';

const baseThresholds: AlertThresholds = {
  ...DEFAULT_PI_THRESHOLDS,
  hrMin: 55,
  hrMax: 110,
  spo2Min: 95,
  incorrectPostureSec: 5,
  longIncorrectSec: 120,
  longSittingSec: 3600,
  standingTargetSec: 300,
  standingResetSec: 300,
  standReminderRepeatSec: 300,
};

function makeLog(overrides: Partial<TelemetryLog>): TelemetryLog {
  return {
    id: 'log-1',
    timestamp: '2026-11-29T09:15:00.000Z',
    timeFormatted: '09:15:00',
    dateFormatted: '29/11/2026',
    dateTimeFormatted: '29/11/2026 09:15:00',
    bpm: 74,
    spo2: 98,
    postureStatus: 0,
    postureLabel: 'Ngồi đúng',
    trackingActive: true,
    inZone: true,
    hasAlert: false,
    longSittingAlert: false,
    ...overrides,
  };
}

describe('Decoupled posture_status & long_sitting_alert suite', () => {
  it('1. posture_status = 0 + long_sitting_alert = true keeps posture Ngồi đúng and shows Ngồi quá lâu (never Bình thường)', () => {
    const telemetry = normalizeTelemetry(
      {
        posture_status: 0,
        posture_label: 'Ngồi đúng',
        long_sitting_alert: true,
        continuous_sitting_seconds: 3720,
        bpm: 74,
        spo2: 98,
        is_in_zone: true,
        tracking_active: true,
      },
      'Pi 4'
    );
    expect(telemetry.postureStatus).toBe(0);
    expect(telemetry.longSittingAlert).toBe(true);
    expect(telemetry.hasAlert).toBe(true);

    const evaluated = evaluateTelemetryState(telemetry, baseThresholds, 3720, 0);
    expect(evaluated.normalizedStatus).toBe(0);
    expect(evaluated.longSittingAlert).toBe(true);
    expect(evaluated.alertType).toBe('Ngồi quá lâu');

    const log = makeLog({
      postureStatus: 0,
      postureLabel: 'Ngồi đúng',
      longSittingAlert: true,
      hasAlert: true,
    });
    expect(getLogPostureDisplay(log).label).toBe('Ngồi đúng');
    const badges = getLogAlertBadges(log);
    expect(badges.map(b => b.label)).toContain('Ngồi quá lâu');
    expect(badges.map(b => b.label)).not.toContain('Bình thường');
  });

  it('2. posture_status = 1 + long_sitting_alert = true preserves bad posture (1) and includes Ngồi quá lâu badge', () => {
    const telemetry = normalizeTelemetry(
      {
        posture_status: 1,
        long_sitting_alert: true,
        bpm: 76,
        spo2: 98,
      },
      'Pi 4'
    );
    expect(telemetry.postureStatus).toBe(1);
    expect(telemetry.longSittingAlert).toBe(true);

    const log = makeLog({
      postureStatus: 1,
      postureLabel: 'Ngồi sai',
      longSittingAlert: true,
      hasAlert: true,
    });
    expect(getLogPostureDisplay(log).label).toBe('Ngồi sai');
    const badgeLabels = getLogAlertBadges(log).map(b => b.label);
    expect(badgeLabels).toContain('Sai tư thế');
    expect(badgeLabels).toContain('Ngồi quá lâu');
  });

  it('3. posture_status = 3 + long_sitting_alert = true displays BOTH Sai tư thế lâu and Ngồi quá lâu badges', () => {
    const evaluated = evaluateTelemetryState(
      { postureStatus: 3, longSittingAlert: true, bpm: 78, spo2: 97, inZone: true, trackingActive: true },
      baseThresholds,
      4000,
      180
    );
    expect(evaluated.normalizedStatus).toBe(3);
    expect(evaluated.longSittingAlert).toBe(true);
    expect(evaluated.alertType).toContain('Sai tư thế lâu');
    expect(evaluated.alertType).toContain('Ngồi quá lâu');

    const log = makeLog({
      postureStatus: 3,
      postureLabel: 'Sai tư thế lâu',
      longSittingAlert: true,
      hasAlert: true,
      alertType: 'Sai tư thế lâu • Ngồi quá lâu',
    });
    const badgeLabels = getLogAlertBadges(log).map(b => b.label);
    expect(badgeLabels).toContain('Sai tư thế lâu');
    expect(badgeLabels).toContain('Ngồi quá lâu');
  });

  it('4. posture_status = 5 + long_sitting_alert = true shows posture Đứng and alert Đang trong chu kỳ nghỉ', () => {
    const evaluated = evaluateTelemetryState(
      { postureStatus: 5, longSittingAlert: true, bpm: 80, spo2: 98, inZone: true, trackingActive: true },
      baseThresholds,
      3600,
      0
    );
    expect(evaluated.normalizedStatus).toBe(5);
    expect(evaluated.longSittingAlert).toBe(true);
    expect(evaluated.alertType).toBe('Đang trong chu kỳ nghỉ');

    const log = makeLog({
      postureStatus: 5,
      postureLabel: 'Đứng',
      longSittingAlert: true,
      hasAlert: true,
    });
    expect(getLogPostureDisplay(log).label).toBe('Đứng');
    expect(getLogAlertBadges(log).map(b => b.label)).toEqual(['Đang trong chu kỳ nghỉ']);
  });

  it('5. posture_status = 5 + long_sitting_alert = false shows posture Đứng with no prolonged sitting alert', () => {
    const evaluated = evaluateTelemetryState(
      { postureStatus: 5, longSittingAlert: false, bpm: 76, spo2: 98, inZone: true, trackingActive: true },
      baseThresholds,
      0,
      0
    );
    expect(evaluated.normalizedStatus).toBe(5);
    expect(evaluated.longSittingAlert).toBe(false);
    expect(evaluated.hasAlert).toBe(false);

    const log = makeLog({
      postureStatus: 5,
      postureLabel: 'Đứng',
      longSittingAlert: false,
      hasAlert: false,
    });
    expect(getLogPostureDisplay(log).label).toBe('Đứng');
    expect(getLogAlertBadges(log)).toEqual([]);
    expect(isRecordLongSitting(log)).toBe(false);
  });

  it('6. Legacy posture_status = 4 maps to Không xác định (dữ liệu cũ) + Ngồi quá lâu, not absent, and is excluded from posture denominators', () => {
    const telemetry = normalizeTelemetry({ posture_status: 4, bpm: 75, spo2: 98 }, 'Pi 4');
    expect(telemetry.postureStatus).toBe(4);
    expect(telemetry.postureLabel).toBe('Không xác định (dữ liệu cũ)');
    expect(telemetry.longSittingAlert).toBe(true);

    const evaluated = evaluateTelemetryState(telemetry, baseThresholds, 0, 0);
    expect(evaluated.normalizedStatus).toBe(4);
    expect(evaluated.isAway).toBe(false);
    expect(evaluated.longSittingAlert).toBe(true);
    expect(evaluated.label).toBe('Không xác định (dữ liệu cũ)');

    const legacyLog = makeLog({
      id: 'legacy-4',
      postureStatus: 4,
      postureLabel: 'Không xác định (dữ liệu cũ)',
      longSittingAlert: true,
      hasAlert: true,
    });
    const display = getLogPostureDisplay(legacyLog);
    expect(display.label).toBe('Không xác định (dữ liệu cũ)');
    expect(display.category).toBe('legacy_unknown');
    expect(getLogAlertBadges(legacyLog).map(b => b.label)).toContain('Ngồi quá lâu');

    // Excluded from good/bad ratio denominators across OHPS, hourly aggregation, Supabase stats, and predictive analytics
    const goodLog = makeLog({ id: 'g-1', postureStatus: 0, postureLabel: 'Ngồi đúng' });
    const badLog = makeLog({ id: 'b-1', postureStatus: 1, postureLabel: 'Ngồi sai', hasAlert: true });

    const ohps = calculateOHPSFromLogs(
      [
        { created_at: goodLog.timestamp, user_id: 'u1', bpm: 72, spo2: 98, posture_status: 0, posture_label: 'Ngồi đúng' },
        { created_at: badLog.timestamp, user_id: 'u1', bpm: 72, spo2: 98, posture_status: 1, posture_label: 'Ngồi sai' },
        { created_at: legacyLog.timestamp, user_id: 'u1', bpm: 72, spo2: 98, posture_status: 4, posture_label: 'Ngồi quá lâu' },
      ],
      [],
      4,
      4
    );
    expect(ohps.breakdown.S_posture).toBe(50);

    const hourly = aggregateTelemetryByHour([goodLog, badLog, legacyLog], 8, 18);
    const nonEmptyHour = hourly.find(h => h.sampleCount === 3);
    expect(nonEmptyHour).toBeDefined();
    expect(nonEmptyHour?.goodCount).toBe(1);
    expect(nonEmptyHour?.badCount).toBe(1);
    expect(nonEmptyHour?.absentCount).toBe(0);
    expect(nonEmptyHour?.goodRatio).toBe(50);

    const stats = calculateStats([goodLog, badLog, legacyLog]);
    expect(stats.sittingCount).toBe(2);
    expect(stats.goodPostureRatio).toBe(50);
    expect(stats.longSittingCount).toBe(1);

    const predictive = buildPredictiveAnalytics({
      history: [goodLog, badLog, legacyLog],
      timeStats: {
        sittingSeconds: 1200,
        standingSeconds: 300,
        movingSeconds: 0,
        badPostureSeconds: 600,
        continuousSittingSeconds: 1200,
        continuousStandingSeconds: 0,
      },
      thresholds: baseThresholds,
      currentUser: null,
    });
    expect(predictive.sittingSamples).toBe(2);
    expect(predictive.goodPostureRatio).toBe(50);
  });

  it('7. posture_status = 2 evaluates to Vắng / Away', () => {
    const telemetry = normalizeTelemetry(
      { posture_status: 2, posture_label: 'Ngoài vùng camera', is_in_zone: false, tracking_active: true },
      'Pi 4'
    );
    expect(telemetry.postureStatus).toBe(2);
    expect(telemetry.inZone).toBe(false);

    const evaluated = evaluateTelemetryState(telemetry, baseThresholds, 0, 0);
    expect(evaluated.normalizedStatus).toBe(2);
    expect(evaluated.isAway).toBe(true);

    const log = makeLog({ postureStatus: 2, postureLabel: 'Vắng' });
    expect(getLogPostureDisplay(log).label).toBe('Vắng');
  });

  it('8. Face Auth waiting (WAIT_LOGIN, -1) stays locked without false camera error alert', () => {
    const telemetry = normalizeTelemetry(
      {
        status: 'WAIT_LOGIN',
        posture_status: -1,
        posture_label: 'Chờ xác thực khuôn mặt',
        tracking_active: false,
        is_in_zone: false,
      },
      'Pi 4'
    );
    expect(telemetry.postureStatus).toBe(-1);
    expect(telemetry.postureLabel).toBe('Chờ xác thực khuôn mặt');
    expect(telemetry.hasAlert).toBe(false);

    const evaluated = evaluateTelemetryState(telemetry, baseThresholds, 0, 0);
    expect(evaluated.normalizedStatus).toBe(-1);
    expect(evaluated.hasAlert).toBe(false);
    expect(evaluated.isAway).toBe(true);
  });

  it('9. standReminderRepeatSec defaults to 300, preserves 0, and TimeCounters hides Pi countdown when standReminderRepeatSec = 0', () => {
    expect(sanitizeThresholds({}).standReminderRepeatSec).toBe(300);
    expect(sanitizeThresholds({ standReminderRepeatSec: 0 }).standReminderRepeatSec).toBe(0);
    expect(sanitizeThresholds({ standReminderRepeatSec: 180 }).standReminderRepeatSec).toBe(180);

    const stats: TimeCalculations = {
      sittingSeconds: 4000,
      standingSeconds: 0,
      movingSeconds: 0,
      badPostureSeconds: 0,
      continuousSittingSeconds: 3800,
      continuousStandingSeconds: 0,
      nextStandReminderInSec: 145,
      nextStandReminderAt: new Date(Date.now() + 145_000).toISOString(),
    };

    const htmlDisabled = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: stats,
        thresholds: { ...baseThresholds, standReminderRepeatSec: 0 },
        onResetTimers: () => {},
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 145,
        nextStandReminderAt: stats.nextStandReminderAt,
      })
    );
    expect(htmlDisabled).not.toContain('Nhắc lại sau:');
    expect(htmlDisabled).toContain('Đã tắt nhắc đứng lặp lại (0s)');

    const htmlEnabled = renderToStaticMarkup(
      React.createElement(TimeCounters, {
        timeStats: stats,
        thresholds: { ...baseThresholds, standReminderRepeatSec: 300 },
        onResetTimers: () => {},
        longSittingAlert: true,
        postureStatus: 0,
        nextStandReminderInSec: 145,
      })
    );
    expect(htmlEnabled).toContain('Nhắc lại sau: 02:25');
  });

  it('10. Supabase & history log mappers preserve decoupled longSittingAlert, continuousSittingSeconds, and legacy 4 labels', () => {
    const mapped = mapRawDataToTelemetryLogs([
      {
        id: 'row-sitting-long',
        created_at: '2026-11-29T10:00:00.000Z',
        bpm: 74,
        spo2: 98,
        posture_status: 0,
        posture_label: 'Ngồi đúng',
        long_sitting_alert: true,
        continuous_sitting_seconds: 3900,
      },
      {
        id: 'row-legacy-4',
        created_at: '2026-11-29T09:50:00.000Z',
        bpm: 73,
        spo2: 98,
        posture_status: 4,
      },
    ]);

    expect(mapped[0].postureStatus).toBe(0);
    expect(mapped[0].longSittingAlert).toBe(true);
    expect(mapped[0].continuousSittingSeconds).toBe(3900);
    expect(mapped[0].hasAlert).toBe(true);
    expect(mapped[0].alertType).toContain('Ngồi quá lâu');

    expect(mapped[1].postureStatus).toBe(4);
    expect(mapped[1].postureLabel).toBe('Không xác định (dữ liệu cũ)');
    expect(mapped[1].longSittingAlert).toBe(true);
    expect(mapped[1].alertType).toContain('Ngồi quá lâu');

    const normalizedStandingBreak = normalizeHistoryLog('fb-1', {
      timestamp: '2026-11-29T10:05:00.000Z',
      bpm: 78,
      spo2: 98,
      posture_status: 5,
      long_sitting_alert: true,
    });
    expect(normalizedStandingBreak.postureStatus).toBe(5);
    expect(normalizedStandingBreak.postureLabel).toBe('Đứng');
    expect(normalizedStandingBreak.longSittingAlert).toBe(true);
    expect(normalizedStandingBreak.alertType).toContain('Đang trong chu kỳ nghỉ');
    expect(getLogAlertBadges(normalizedStandingBreak).map(b => b.label)).toEqual(['Đang trong chu kỳ nghỉ']);
  });
});
