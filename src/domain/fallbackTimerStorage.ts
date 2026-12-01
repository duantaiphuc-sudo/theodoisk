import type { TimeCalculations } from '../types';
import { EMPTY_TIME_STATS } from './piLiveness';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoredFallbackDailyTotals {
  version: 1;
  uid: string;
  deviceId: string;
  dateKey: string;
  sittingSeconds: number;
  standingSeconds: number;
  movingSeconds: number;
  dailyBadPostureSeconds: number;
  updatedAtMs: number;
}

export interface StoredFallbackCycleState {
  version: 1;
  uid: string;
  deviceId: string;
  sessionKey: string;
  continuousSittingSeconds: number;
  continuousStandingSeconds: number;
  badPostureSeconds: number;
  longSittingAlert: boolean;
  updatedAtMs: number;
}

const DAILY_PREFIX = 'theodoisk_fallback_daily_v1';
const CYCLE_PREFIX = 'theodoisk_fallback_cycle_v1';

function getBrowserStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) return override;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeNonNegInt(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    return null;
  }
  return Math.floor(val);
}

export function buildFallbackDailyKey(uid: string, deviceId: string, dateKey: string): string {
  return `${DAILY_PREFIX}:${uid}:${deviceId}:${dateKey}`;
}

export function buildFallbackCycleKey(uid: string, deviceId: string): string {
  return `${CYCLE_PREFIX}:${uid}:${deviceId}`;
}

export function loadFallbackDailyTotals(
  uid: string,
  deviceId: string,
  dateKey: string,
  storageOverride?: StorageLike | null
): StoredFallbackDailyTotals | null {
  const storage = getBrowserStorage(storageOverride);
  if (!storage || !uid || !deviceId || !dateKey) return null;

  try {
    const raw = storage.getItem(buildFallbackDailyKey(uid, deviceId, dateKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    if (parsed.uid !== uid || parsed.deviceId !== deviceId || parsed.dateKey !== dateKey) {
      return null;
    }

    const sittingSeconds = sanitizeNonNegInt(parsed.sittingSeconds);
    const standingSeconds = sanitizeNonNegInt(parsed.standingSeconds);
    const movingSeconds = sanitizeNonNegInt(parsed.movingSeconds);
    const dailyBadPostureSeconds =
      parsed.dailyBadPostureSeconds === undefined ? 0 : sanitizeNonNegInt(parsed.dailyBadPostureSeconds);
    const updatedAtMs = sanitizeNonNegInt(parsed.updatedAtMs);

    if (
      sittingSeconds === null ||
      standingSeconds === null ||
      movingSeconds === null ||
      dailyBadPostureSeconds === null ||
      updatedAtMs === null
    ) {
      return null;
    }

    return {
      version: 1,
      uid,
      deviceId,
      dateKey,
      sittingSeconds,
      standingSeconds,
      movingSeconds,
      dailyBadPostureSeconds,
      updatedAtMs,
    };
  } catch {
    return null;
  }
}

export function saveFallbackDailyTotals(
  record: Omit<StoredFallbackDailyTotals, 'version'>,
  storageOverride?: StorageLike | null
): boolean {
  const storage = getBrowserStorage(storageOverride);
  if (!storage || !record.uid || !record.deviceId || !record.dateKey) return false;

  const payload: StoredFallbackDailyTotals = {
    version: 1,
    uid: record.uid,
    deviceId: record.deviceId,
    dateKey: record.dateKey,
    sittingSeconds: Math.max(0, Math.floor(record.sittingSeconds || 0)),
    standingSeconds: Math.max(0, Math.floor(record.standingSeconds || 0)),
    movingSeconds: Math.max(0, Math.floor(record.movingSeconds || 0)),
    dailyBadPostureSeconds: Math.max(0, Math.floor(record.dailyBadPostureSeconds || 0)),
    updatedAtMs: Math.max(0, Math.floor(record.updatedAtMs || Date.now())),
  };

  try {
    storage.setItem(buildFallbackDailyKey(record.uid, record.deviceId, record.dateKey), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadFallbackCycleState(
  uid: string,
  deviceId: string,
  expectedSessionKey?: string | null,
  storageOverride?: StorageLike | null
): StoredFallbackCycleState | null {
  const storage = getBrowserStorage(storageOverride);
  if (!storage || !uid || !deviceId) return null;

  try {
    const raw = storage.getItem(buildFallbackCycleKey(uid, deviceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    if (parsed.uid !== uid || parsed.deviceId !== deviceId) return null;
    if (typeof parsed.sessionKey !== 'string') return null;

    // If a distinct verified session ID is active and doesn't match the stored one, do not carry stale cycle state across sessions.
    const normalizedExpected = (expectedSessionKey || '').trim();
    const normalizedStored = parsed.sessionKey.trim();
    if (
      normalizedExpected &&
      normalizedStored &&
      normalizedExpected !== 'default' &&
      normalizedStored !== 'default' &&
      normalizedExpected !== normalizedStored
    ) {
      return null;
    }

    const continuousSittingSeconds = sanitizeNonNegInt(parsed.continuousSittingSeconds);
    const continuousStandingSeconds = sanitizeNonNegInt(parsed.continuousStandingSeconds);
    const badPostureSeconds = sanitizeNonNegInt(parsed.badPostureSeconds);
    const updatedAtMs = sanitizeNonNegInt(parsed.updatedAtMs);

    if (
      continuousSittingSeconds === null ||
      continuousStandingSeconds === null ||
      badPostureSeconds === null ||
      updatedAtMs === null ||
      typeof parsed.longSittingAlert !== 'boolean'
    ) {
      return null;
    }

    return {
      version: 1,
      uid,
      deviceId,
      sessionKey: normalizedStored || 'default',
      continuousSittingSeconds,
      continuousStandingSeconds,
      badPostureSeconds,
      longSittingAlert: parsed.longSittingAlert,
      updatedAtMs,
    };
  } catch {
    return null;
  }
}

export function saveFallbackCycleState(
  record: Omit<StoredFallbackCycleState, 'version'>,
  storageOverride?: StorageLike | null
): boolean {
  const storage = getBrowserStorage(storageOverride);
  if (!storage || !record.uid || !record.deviceId) return false;

  const payload: StoredFallbackCycleState = {
    version: 1,
    uid: record.uid,
    deviceId: record.deviceId,
    sessionKey: (record.sessionKey || 'default').trim() || 'default',
    continuousSittingSeconds: Math.max(0, Math.floor(record.continuousSittingSeconds || 0)),
    continuousStandingSeconds: Math.max(0, Math.floor(record.continuousStandingSeconds || 0)),
    badPostureSeconds: Math.max(0, Math.floor(record.badPostureSeconds || 0)),
    longSittingAlert: Boolean(record.longSittingAlert),
    updatedAtMs: Math.max(0, Math.floor(record.updatedAtMs || Date.now())),
  };

  try {
    storage.setItem(buildFallbackCycleKey(record.uid, record.deviceId), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearFallbackStateForUserDevice(
  uid: string,
  deviceId: string,
  dateKey?: string,
  storageOverride?: StorageLike | null
): void {
  const storage = getBrowserStorage(storageOverride);
  if (!storage || !uid || !deviceId) return;
  try {
    if (dateKey) {
      storage.removeItem(buildFallbackDailyKey(uid, deviceId, dateKey));
    }
    storage.removeItem(buildFallbackCycleKey(uid, deviceId));
  } catch {
    // Ignore storage access errors
  }
}

export interface RestoredFallbackState {
  timeStats: TimeCalculations;
  longSittingAlert: boolean;
  hasRestoredDailyData: boolean;
  hasRestoredCycleData: boolean;
  lastUpdatedAtMs: number | null;
}

export function restoreCombinedFallbackTimeStats(params: {
  uid: string;
  deviceId: string;
  dateKey: string;
  expectedSessionKey?: string | null;
  storage?: StorageLike | null;
}): RestoredFallbackState {
  const daily = loadFallbackDailyTotals(params.uid, params.deviceId, params.dateKey, params.storage);
  const cycle = loadFallbackCycleState(
    params.uid,
    params.deviceId,
    params.expectedSessionKey,
    params.storage
  );

  const timeStats: TimeCalculations = {
    ...EMPTY_TIME_STATS,
    sittingSeconds: daily?.sittingSeconds ?? 0,
    standingSeconds: daily?.standingSeconds ?? 0,
    movingSeconds: daily?.movingSeconds ?? 0,
    dailyBadPostureSeconds: daily?.dailyBadPostureSeconds ?? 0,
    continuousSittingSeconds: cycle?.continuousSittingSeconds ?? 0,
    continuousStandingSeconds: cycle?.continuousStandingSeconds ?? 0,
    badPostureSeconds: cycle?.badPostureSeconds ?? 0,
    continuousBadPostureSeconds: cycle?.badPostureSeconds ?? 0,
  };

  const candidates = [daily?.updatedAtMs ?? 0, cycle?.updatedAtMs ?? 0].filter(v => v > 0);
  const lastUpdatedAtMs = candidates.length > 0 ? Math.max(...candidates) : null;

  return {
    timeStats,
    longSittingAlert: cycle?.longSittingAlert ?? false,
    hasRestoredDailyData: daily !== null,
    hasRestoredCycleData: cycle !== null,
    lastUpdatedAtMs,
  };
}
