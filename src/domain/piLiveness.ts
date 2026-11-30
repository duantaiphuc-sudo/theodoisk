import type { AlertThresholds, HealthTelemetry, TimeCalculations } from '../types';

export const VIETNAM_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const DEFAULT_PI_OFFLINE_TIMEOUT_SEC = 150;
export const MIN_PI_OFFLINE_TIMEOUT_SEC = 10;
export const MAX_PI_OFFLINE_TIMEOUT_SEC = 3600;

export const DEFAULT_TELEMETRY_FRESHNESS_SEC = 15;
export const MIN_TELEMETRY_FRESHNESS_SEC = 5;
export const MAX_TELEMETRY_FRESHNESS_SEC = 300;

export const EMPTY_TIME_STATS: TimeCalculations = {
  sittingSeconds: 0,
  standingSeconds: 0,
  movingSeconds: 0,
  badPostureSeconds: 0,
  continuousSittingSeconds: 0,
  continuousStandingSeconds: 0,
  continuousBadPostureSeconds: 0,
  nextStandReminderAt: null,
  nextStandReminderInSec: null,
};

export function normalizePiOfflineTimeoutSec(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_PI_OFFLINE_TIMEOUT_SEC;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_PI_OFFLINE_TIMEOUT_SEC;
  }
  return Math.min(MAX_PI_OFFLINE_TIMEOUT_SEC, Math.max(MIN_PI_OFFLINE_TIMEOUT_SEC, Math.round(num)));
}

export function normalizeTelemetryFreshnessSec(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_TELEMETRY_FRESHNESS_SEC;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_TELEMETRY_FRESHNESS_SEC;
  }
  return Math.min(MAX_TELEMETRY_FRESHNESS_SEC, Math.max(MIN_TELEMETRY_FRESHNESS_SEC, Math.round(num)));
}

export function getVietnamDateKey(input?: number | Date | string | null): string {
  let date: Date;
  if (input instanceof Date) {
    date = isNaN(input.getTime()) ? new Date() : input;
  } else if (typeof input === 'number') {
    const ms = input > 1e11 ? input : input * 1000;
    const d = new Date(ms);
    date = isNaN(d.getTime()) ? new Date() : d;
  } else if (typeof input === 'string' && input.trim()) {
    const parsed = Date.parse(input);
    date = isNaN(parsed) ? new Date() : new Date(parsed);
  } else {
    date = new Date();
  }

  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: VIETNAM_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(date);
    const year = parts.find(p => p.type === 'year')?.value;
    const month = parts.find(p => p.type === 'month')?.value;
    const day = parts.find(p => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback below uses fixed UTC+7 offset (Vietnam does not observe DST)
  }

  const utcPlus7 = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const y = utcPlus7.getUTCFullYear();
  const m = String(utcPlus7.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utcPlus7.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parsePiTimestampMs(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;

  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) && t > 0 ? t : null;
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, any>;
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        if (d instanceof Date && Number.isFinite(d.getTime()) && d.getTime() > 0) {
          return d.getTime();
        }
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds) && obj.seconds > 0) {
      const nanoMs = typeof obj.nanoseconds === 'number' ? Math.floor(obj.nanoseconds / 1e6) : 0;
      return obj.seconds * 1000 + nanoMs;
    }
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw > 1e11 ? Math.floor(raw) : Math.floor(raw * 1000);
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      return num > 1e11 ? Math.floor(num) : Math.floor(num * 1000);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  return null;
}

/**
 * Extracts a genuine Pi-authored heartbeat/update timestamp in milliseconds.
 * Ignores Web-authored cleared_at placeholder timestamps when no newer Pi heartbeat exists.
 */
export function extractPiHeartbeatMs(raw: Record<string, any> | null | undefined): number | null {
  if (!raw || typeof raw !== 'object') return null;

  const explicitHeartbeatMs = parsePiTimestampMs(
    raw.heartbeatAt ??
      raw.heartbeat_at ??
      raw.lastHeartbeatAt ??
      raw.last_heartbeat_at ??
      raw.piHeartbeatAt ??
      raw.pi_heartbeat_at
  );

  const clearedAtMs = parsePiTimestampMs(raw.cleared_at ?? raw.clearedAt);
  const isClientClearedPlaceholder =
    clearedAtMs !== null || String(raw.source || '').includes('Đã xóa dữ liệu trên Firebase');

  if (isClientClearedPlaceholder) {
    if (explicitHeartbeatMs !== null && (clearedAtMs === null || explicitHeartbeatMs > clearedAtMs)) {
      return explicitHeartbeatMs;
    }
    const docTsMs = parsePiTimestampMs(raw.updatedAt ?? raw.updated_at ?? raw.timestamp);
    if (docTsMs !== null && clearedAtMs !== null && docTsMs > clearedAtMs + 1000 && !String(raw.source || '').includes('Đã xóa')) {
      return docTsMs;
    }
    return null;
  }

  if (explicitHeartbeatMs !== null) {
    return explicitHeartbeatMs;
  }

  return parsePiTimestampMs(
    raw.updatedAt ??
      raw.updated_at ??
      raw.lastActiveAt ??
      raw.last_active_at ??
      raw.timestamp ??
      raw.lastActive ??
      raw.time ??
      raw.created_at
  );
}

export interface PiLivenessStatus {
  isPiOnline: boolean;
  isStale: boolean;
  ageSeconds: number | null;
  timeoutSeconds: number;
}

export function computePiOnlineStatus(params: {
  lastPiTimestampMs: number | null;
  nowMs?: number;
  timeoutSec?: number;
  isSimulating?: boolean;
}): PiLivenessStatus {
  const timeoutSeconds = normalizePiOfflineTimeoutSec(params.timeoutSec);
  if (params.isSimulating) {
    return {
      isPiOnline: true,
      isStale: false,
      ageSeconds: 0,
      timeoutSeconds,
    };
  }

  const ts = params.lastPiTimestampMs;
  if (ts === null || !Number.isFinite(ts) || ts <= 0) {
    return {
      isPiOnline: false,
      isStale: true,
      ageSeconds: null,
      timeoutSeconds,
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const ageSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  const isPiOnline = ageSeconds <= timeoutSeconds;

  return {
    isPiOnline,
    isStale: !isPiOnline,
    ageSeconds,
    timeoutSeconds,
  };
}

export interface TelemetryFreshnessStatus {
  isTelemetryFresh: boolean;
  ageSeconds: number | null;
  freshnessSeconds: number;
}

export function computeTelemetryFreshness(params: {
  lastTelemetryMs: number | null;
  nowMs?: number;
  freshnessSec?: number;
  isSimulating?: boolean;
}): TelemetryFreshnessStatus {
  const freshnessSeconds = normalizeTelemetryFreshnessSec(params.freshnessSec);
  if (params.isSimulating) {
    return {
      isTelemetryFresh: true,
      ageSeconds: 0,
      freshnessSeconds,
    };
  }

  const ts = params.lastTelemetryMs;
  if (ts === null || !Number.isFinite(ts) || ts <= 0) {
    return {
      isTelemetryFresh: false,
      ageSeconds: null,
      freshnessSeconds,
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const ageSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  return {
    isTelemetryFresh: ageSeconds <= freshnessSeconds,
    ageSeconds,
    freshnessSeconds,
  };
}

/**
 * Midnight rollover rule (00:00 Asia/Ho_Chi_Minh):
 * - Resets daily totals (sittingSeconds, standingSeconds, movingSeconds, badPostureSeconds).
 * - Preserves ongoing sitting break cycle (continuousSittingSeconds, continuousStandingSeconds, reminder timestamps).
 * - Never resets longSittingAlert just because 00:00 passed.
 */
export function applyMidnightRolloverToTimeStats(prevStats: TimeCalculations): TimeCalculations {
  return {
    sittingSeconds: 0,
    standingSeconds: 0,
    movingSeconds: 0,
    badPostureSeconds: 0,
    continuousSittingSeconds: Math.max(0, Math.floor(prevStats.continuousSittingSeconds || 0)),
    continuousStandingSeconds: Math.max(0, Math.floor(prevStats.continuousStandingSeconds || 0)),
    continuousBadPostureSeconds: Math.max(0, Math.floor(prevStats.continuousBadPostureSeconds ?? 0)),
    nextStandReminderAt: prevStats.nextStandReminderAt ?? null,
    nextStandReminderInSec: prevStats.nextStandReminderInSec ?? null,
  };
}

export interface PiTimeDocumentEvaluation {
  acceptDailyTotals: boolean;
  waitingForTodayData: boolean;
  hasTodayPiData: boolean;
  preserveContinuousCycleFromYesterday: boolean;
}

export function evaluatePiTimeSnapshotForDay(params: {
  snapshotDateKey: string;
  snapshotUpdatedAtMs: number | null;
  nowMs?: number;
}): PiTimeDocumentEvaluation {
  const nowMs = params.nowMs ?? Date.now();
  const todayKey = getVietnamDateKey(nowMs);
  const yesterdayKey = getVietnamDateKey(nowMs - 24 * 60 * 60 * 1000);
  const snapKey = (params.snapshotDateKey || '').trim();

  if (snapKey && snapKey === todayKey) {
    return {
      acceptDailyTotals: true,
      waitingForTodayData: false,
      hasTodayPiData: true,
      preserveContinuousCycleFromYesterday: false,
    };
  }

  const isYesterdayDoc = Boolean(snapKey && snapKey === yesterdayKey);
  const isUpdatedWithinReasonableOvernightWindow =
    params.snapshotUpdatedAtMs !== null &&
    nowMs - params.snapshotUpdatedAtMs <= 12 * 60 * 60 * 1000;

  return {
    acceptDailyTotals: false,
    waitingForTodayData: true,
    hasTodayPiData: false,
    preserveContinuousCycleFromYesterday: isYesterdayDoc && isUpdatedWithinReasonableOvernightWindow,
  };
}

export interface PiTimeSnapshotValidation extends PiTimeDocumentEvaluation {
  accepted: boolean;
  isPiCounterFresh: boolean;
  rejectionReason: string | null;
  ageSeconds: number | null;
}

export function evaluatePiTimeSnapshot(params: {
  snapshotUid?: string | null;
  expectedUid?: string | null;
  snapshotDeviceId?: string | null;
  expectedDeviceId?: string | null;
  snapshotDateKey: string;
  snapshotUpdatedAtMs: number | null;
  snapshotSessionId?: string | null;
  expectedSessionId?: string | null;
  nowMs?: number;
  offlineTimeoutSec?: number;
}): PiTimeSnapshotValidation {
  const nowMs = params.nowMs ?? Date.now();
  const snapUid = (params.snapshotUid || '').trim();
  const expUid = (params.expectedUid || '').trim();
  if (expUid && snapUid && snapUid !== expUid) {
    return {
      accepted: false,
      isPiCounterFresh: false,
      rejectionReason: 'UID_MISMATCH',
      ageSeconds: null,
      acceptDailyTotals: false,
      waitingForTodayData: false,
      hasTodayPiData: false,
      preserveContinuousCycleFromYesterday: false,
    };
  }

  const snapDev = (params.snapshotDeviceId || '').trim();
  const expDev = (params.expectedDeviceId || '').trim();
  if (!snapDev || (expDev && snapDev !== expDev)) {
    return {
      accepted: false,
      isPiCounterFresh: false,
      rejectionReason: 'DEVICE_MISMATCH',
      ageSeconds: null,
      acceptDailyTotals: false,
      waitingForTodayData: false,
      hasTodayPiData: false,
      preserveContinuousCycleFromYesterday: false,
    };
  }

  const snapSess = (params.snapshotSessionId || '').trim();
  const expSess = (params.expectedSessionId || '').trim();
  if (expSess && snapSess && snapSess !== expSess) {
    return {
      accepted: false,
      isPiCounterFresh: false,
      rejectionReason: 'SESSION_MISMATCH',
      ageSeconds: null,
      acceptDailyTotals: false,
      waitingForTodayData: false,
      hasTodayPiData: false,
      preserveContinuousCycleFromYesterday: false,
    };
  }

  const dayEval = evaluatePiTimeSnapshotForDay({
    snapshotDateKey: params.snapshotDateKey,
    snapshotUpdatedAtMs: params.snapshotUpdatedAtMs,
    nowMs,
  });

  const liveness = computePiOnlineStatus({
    lastPiTimestampMs: params.snapshotUpdatedAtMs,
    nowMs,
    timeoutSec: params.offlineTimeoutSec,
    isSimulating: false,
  });

  const isPiCounterFresh = dayEval.acceptDailyTotals && liveness.isPiOnline;

  return {
    ...dayEval,
    accepted: true,
    isPiCounterFresh,
    rejectionReason: null,
    ageSeconds: liveness.ageSeconds,
  };
}

export interface AdvanceTimeStatsOptions {
  isSimulating: boolean;
  isPiOnline: boolean;
  isTelemetryFresh: boolean;
  isFaceVerified: boolean;
  isCameraError: boolean;
  piCounterAuthoritativeActive: boolean;
  currentLongSittingAlert?: boolean;
  nowMs?: number;
}

export interface AdvanceTimeStatsResult {
  nextStats: TimeCalculations;
  didAdvance: boolean;
  reachedBadPostureThreshold: boolean;
  reachedLongSittingThreshold: boolean;
  reachedStandingGoalThreshold: boolean;
  shouldSetLongSittingAlert: boolean;
  shouldClearLongSittingAlert: boolean;
}

/**
 * Pure deterministic 1-second timer engine shared by Simulation mode and guarded Web fallback mode.
 *
 * Rules:
 * - In real Pi mode (`!isSimulating`), NEVER advances when Pi is offline, telemetry is stale (>15s default),
 *   face session is unverified, camera is in error, verifying (-1), or Pi `office_health_time/{uid}` is authoritative.
 * - `ABSENT` (`postureStatus === 2` or `!inZone` when not standing/verifying) counts `movingSeconds` even when `trackingActive === false`.
 * - Brief standing (`continuousStandingSeconds < standingResetSec`) PAUSES `continuousSittingSeconds` instead of resetting it to 0.
 *   Only resets `continuousSittingSeconds` (and longSittingAlert) once `continuousStandingSeconds >= standingResetSec`.
 * - Tracks daily `badPostureSeconds` (cumulative within day) and `continuousBadPostureSeconds` (resets on upright/stand/absent).
 */
export function advanceActivityTimeStats(
  prev: TimeCalculations,
  telemetry: Pick<HealthTelemetry, 'postureStatus' | 'trackingActive' | 'inZone' | 'postureLabel'>,
  thresholds: Pick<
    AlertThresholds,
    'incorrectPostureSec' | 'longSittingSec' | 'standingTargetSec' | 'standingResetSec' | 'standReminderRepeatSec'
  >,
  options: AdvanceTimeStatsOptions
): AdvanceTimeStatsResult {
  const noChange = (nextStats: TimeCalculations = prev): AdvanceTimeStatsResult => ({
    nextStats,
    didAdvance: false,
    reachedBadPostureThreshold: false,
    reachedLongSittingThreshold: false,
    reachedStandingGoalThreshold: false,
    shouldSetLongSittingAlert: false,
    shouldClearLongSittingAlert: false,
  });

  if (options.isCameraError) {
    return noChange();
  }

  if (!options.isSimulating) {
    if (options.piCounterAuthoritativeActive) {
      return noChange();
    }
    if (!options.isPiOnline || !options.isTelemetryFresh || !options.isFaceVerified) {
      return noChange();
    }
  }

  const pStatus = Number(telemetry.postureStatus ?? -1);
  if (pStatus === -1) {
    return noChange();
  }

  const labelLower = String(telemetry.postureLabel || '').toLowerCase();
  const isStanding = pStatus === 5 || (pStatus !== 2 && labelLower.includes('đứng'));
  const isMoving = !isStanding && (pStatus === 2 || telemetry.inZone === false);
  const isSeatedCandidate = !isStanding && !isMoving && (pStatus === 0 || pStatus === 1 || pStatus === 3 || pStatus === 4);
  const isSeated = isSeatedCandidate && Boolean(telemetry.trackingActive);

  if (!isStanding && !isMoving && !isSeated) {
    return noChange();
  }

  const isBad = isSeated && (pStatus === 1 || pStatus === 3);

  const newSitting = isSeated ? (prev.sittingSeconds || 0) + 1 : (prev.sittingSeconds || 0);
  const newStanding = isStanding ? (prev.standingSeconds || 0) + 1 : (prev.standingSeconds || 0);
  const newMoving = isMoving ? (prev.movingSeconds || 0) + 1 : (prev.movingSeconds || 0);
  const newDailyBad = isBad ? (prev.badPostureSeconds || 0) + 1 : (prev.badPostureSeconds || 0);
  const prevContinuousBad = prev.continuousBadPostureSeconds ?? 0;
  const newContinuousBad = isBad ? prevContinuousBad + 1 : 0;

  const targetStandingSec = Math.max(1, Number(thresholds.standingTargetSec || 300));
  const resetStandingSec = Math.max(1, Number(thresholds.standingResetSec ?? targetStandingSec));
  const longSittingSec = Math.max(1, Number(thresholds.longSittingSec || 3600));
  const incorrectPostureSec = Math.max(1, Number(thresholds.incorrectPostureSec || 30));
  const repeatSec = Math.max(0, Number(thresholds.standReminderRepeatSec ?? 300));

  const newContinuousStanding = isStanding ? (prev.continuousStandingSeconds || 0) + 1 : 0;

  let newContinuousSitting = prev.continuousSittingSeconds || 0;
  let shouldSetLongSittingAlert = false;
  let shouldClearLongSittingAlert = false;

  if (isSeated) {
    newContinuousSitting += 1;
    if (newContinuousSitting >= longSittingSec && !options.currentLongSittingAlert) {
      shouldSetLongSittingAlert = true;
    }
  } else if (isStanding) {
    // Pause continuous sitting while standing briefly; reset only after standingResetSec
    if (newContinuousStanding >= resetStandingSec) {
      newContinuousSitting = 0;
      if (options.currentLongSittingAlert) {
        shouldClearLongSittingAlert = true;
      }
    }
  }
  // When isMoving (brief ABSENT), pause continuousSittingSeconds rather than resetting to 0 prematurely

  const isLongSittingNow =
    !shouldClearLongSittingAlert &&
    (Boolean(options.currentLongSittingAlert) || shouldSetLongSittingAlert || newContinuousSitting >= longSittingSec);

  let nextStandReminderInSec = prev.nextStandReminderInSec ?? null;
  let nextStandReminderAt = prev.nextStandReminderAt ?? null;
  const nowMs = options.nowMs ?? Date.now();

  if (repeatSec === 0 || !isLongSittingNow) {
    nextStandReminderInSec = null;
    nextStandReminderAt = null;
  } else if (isSeated || isStanding) {
    if (typeof nextStandReminderInSec === 'number' && Number.isFinite(nextStandReminderInSec)) {
      const dec = nextStandReminderInSec - 1;
      nextStandReminderInSec = dec <= 0 ? repeatSec : dec;
    } else {
      nextStandReminderInSec = repeatSec;
    }
    nextStandReminderAt = new Date(nowMs + nextStandReminderInSec * 1000).toISOString();
  }

  return {
    nextStats: {
      sittingSeconds: newSitting,
      standingSeconds: newStanding,
      movingSeconds: newMoving,
      badPostureSeconds: newDailyBad,
      continuousSittingSeconds: newContinuousSitting,
      continuousStandingSeconds: newContinuousStanding,
      continuousBadPostureSeconds: newContinuousBad,
      nextStandReminderAt,
      nextStandReminderInSec,
    },
    didAdvance: true,
    reachedBadPostureThreshold: isBad && newContinuousBad === incorrectPostureSec,
    reachedLongSittingThreshold: isSeated && newContinuousSitting === longSittingSec,
    reachedStandingGoalThreshold: isStanding && newContinuousStanding === targetStandingSec,
    shouldSetLongSittingAlert,
    shouldClearLongSittingAlert,
  };
}

// ============================================================================
// Same-day UID-scoped Web fallback persistence & multi-tab leader lease
// ============================================================================

export function buildFallbackStorageKey(uid: string, deviceId: string, dateKey: string): string {
  return `theodoisk_fallback_time_${uid}_${deviceId}_${dateKey}`;
}

export interface StoredFallbackTimePayload {
  uid: string;
  deviceId: string;
  dateKey: string;
  updatedAtMs: number;
  longSittingAlert?: boolean;
  counters: TimeCalculations;
}

export function loadSameDayFallbackStats(
  uid: string,
  deviceId: string,
  dateKey: string
): StoredFallbackTimePayload | null {
  if (!uid || !deviceId || !dateKey || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(buildFallbackStorageKey(uid, deviceId, dateKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredFallbackTimePayload;
    if (!parsed || parsed.uid !== uid || parsed.deviceId !== deviceId || parsed.dateKey !== dateKey) {
      return null;
    }
    const c = parsed.counters || ({} as TimeCalculations);
    return {
      uid,
      deviceId,
      dateKey,
      updatedAtMs: Number(parsed.updatedAtMs) || 0,
      longSittingAlert: Boolean(parsed.longSittingAlert),
      counters: {
        sittingSeconds: Math.max(0, Math.floor(Number(c.sittingSeconds) || 0)),
        standingSeconds: Math.max(0, Math.floor(Number(c.standingSeconds) || 0)),
        movingSeconds: Math.max(0, Math.floor(Number(c.movingSeconds) || 0)),
        badPostureSeconds: Math.max(0, Math.floor(Number(c.badPostureSeconds) || 0)),
        continuousSittingSeconds: Math.max(0, Math.floor(Number(c.continuousSittingSeconds) || 0)),
        continuousStandingSeconds: Math.max(0, Math.floor(Number(c.continuousStandingSeconds) || 0)),
        continuousBadPostureSeconds: Math.max(0, Math.floor(Number(c.continuousBadPostureSeconds) || 0)),
        nextStandReminderAt: c.nextStandReminderAt ?? null,
        nextStandReminderInSec:
          c.nextStandReminderInSec !== undefined && c.nextStandReminderInSec !== null
            ? Math.max(0, Math.floor(Number(c.nextStandReminderInSec)))
            : null,
      },
    };
  } catch {
    return null;
  }
}

export function saveSameDayFallbackStats(
  uid: string,
  deviceId: string,
  dateKey: string,
  counters: TimeCalculations,
  longSittingAlert = false,
  nowMs = Date.now()
): void {
  if (!uid || !deviceId || !dateKey || typeof localStorage === 'undefined') return;
  try {
    const payload: StoredFallbackTimePayload = {
      uid,
      deviceId,
      dateKey,
      updatedAtMs: nowMs,
      longSittingAlert: Boolean(longSittingAlert),
      counters: {
        sittingSeconds: Math.max(0, Math.floor(counters.sittingSeconds || 0)),
        standingSeconds: Math.max(0, Math.floor(counters.standingSeconds || 0)),
        movingSeconds: Math.max(0, Math.floor(counters.movingSeconds || 0)),
        badPostureSeconds: Math.max(0, Math.floor(counters.badPostureSeconds || 0)),
        continuousSittingSeconds: Math.max(0, Math.floor(counters.continuousSittingSeconds || 0)),
        continuousStandingSeconds: Math.max(0, Math.floor(counters.continuousStandingSeconds || 0)),
        continuousBadPostureSeconds: Math.max(0, Math.floor(counters.continuousBadPostureSeconds || 0)),
        nextStandReminderAt: counters.nextStandReminderAt ?? null,
        nextStandReminderInSec: counters.nextStandReminderInSec ?? null,
      },
    };
    localStorage.setItem(buildFallbackStorageKey(uid, deviceId, dateKey), JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSameDayFallbackStats(uid: string, deviceId: string, dateKey: string): void {
  if (!uid || !deviceId || !dateKey || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(buildFallbackStorageKey(uid, deviceId, dateKey));
  } catch {
    // Ignore
  }
}

export function buildFallbackLeaderKey(uid: string, deviceId: string): string {
  return `theodoisk_fallback_leader_${uid}_${deviceId}`;
}

/**
 * Prevents multiple open browser tabs of the same UID+device from double-incrementing Web fallback counters.
 */
export function tryAcquireFallbackTickLock(
  uid: string,
  deviceId: string,
  tabId: string,
  nowMs = Date.now(),
  ttlMs = 3500
): boolean {
  if (!uid || !deviceId || !tabId) return true;
  if (typeof localStorage === 'undefined') return true;
  try {
    const key = buildFallbackLeaderKey(uid, deviceId);
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as { tabId?: string; expiresAtMs?: number };
      if (parsed.tabId && parsed.tabId !== tabId && Number(parsed.expiresAtMs || 0) > nowMs) {
        return false;
      }
    }
    localStorage.setItem(key, JSON.stringify({ tabId, expiresAtMs: nowMs + ttlMs }));
    return true;
  } catch {
    return true;
  }
}

export function releaseFallbackTickLock(uid: string, deviceId: string, tabId: string): void {
  if (!uid || !deviceId || !tabId || typeof localStorage === 'undefined') return;
  try {
    const key = buildFallbackLeaderKey(uid, deviceId);
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { tabId?: string };
    if (parsed.tabId === tabId) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore
  }
}

