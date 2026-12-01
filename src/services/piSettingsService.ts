import { getAuth, onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc, getDocFromServer, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import type { AlertThresholds, TimeCalculations } from '../types';
import {
  initializeFirebaseApp,
  getAppFirestore,
  getSavedFirebaseConfig,
  checkIsQuotaExceeded,
  markQuotaExceeded,
} from './firebase';
import {
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
} from './firestoreDiagnostics';
import {
  DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  DEFAULT_TELEMETRY_FRESHNESS_SEC,
  extractPiHeartbeatMs,
  normalizePiOfflineTimeoutSec,
  normalizeTelemetryFreshnessSec,
} from '../domain/piLiveness';

// These numbers map exactly to Python activity_settings.DEFAULTS.
export const DEFAULT_PI_THRESHOLDS: AlertThresholds = {
  hrMin: 50,
  hrMax: 110,
  spo2Min: 94,
  biometricReminderSec: 1800,
  incorrectPostureSec: 30,
  longIncorrectSec: 120,
  longSittingSec: 3600,
  standingTargetSec: 300,
  standingResetSec: 300,
  standReminderRepeatSec: 300,
  piOfflineTimeoutSec: DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  telemetryFreshnessSec: DEFAULT_TELEMETRY_FRESHNESS_SEC,
  soundEnabled: true,
  voiceAlertEnabled: true,
  browserNotificationEnabled: true,
  outOfZoneAlertEnabled: false,
};

const NUMERIC_KEYS: Array<keyof AlertThresholds> = [
  'hrMin',
  'hrMax',
  'spo2Min',
  'biometricReminderSec',
  'incorrectPostureSec',
  'longIncorrectSec',
  'longSittingSec',
  'standingTargetSec',
  'standingResetSec',
  'standReminderRepeatSec',
  'piOfflineTimeoutSec',
  'telemetryFreshnessSec',
];

const BOOLEAN_KEYS: Array<keyof AlertThresholds> = [
  'soundEnabled',
  'voiceAlertEnabled',
  'outOfZoneAlertEnabled',
  'browserNotificationEnabled',
];

const REQUIRED_SCHEMA_KEYS: Array<keyof AlertThresholds> = [...NUMERIC_KEYS, ...BOOLEAN_KEYS];
const backfilledDocKeys = new Set<string>();

export function sanitizeThresholds(input: Partial<AlertThresholds> | Record<string, any>): AlertThresholds {
  const clean: Record<string, any> = {};

  for (const key of NUMERIC_KEYS) {
    const raw = (input as any)?.[key];
    if (key === 'piOfflineTimeoutSec') {
      clean[key] = normalizePiOfflineTimeoutSec(raw);
      continue;
    }
    if (key === 'telemetryFreshnessSec') {
      clean[key] = normalizeTelemetryFreshnessSec(raw);
      continue;
    }
    const fallback = Number(DEFAULT_PI_THRESHOLDS[key] ?? 0);
    if (raw === undefined || raw === null || raw === '') {
      clean[key] = fallback;
    } else {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0) {
        clean[key] = key === 'standReminderRepeatSec' || key === 'longSittingSec' || key === 'standingTargetSec' || key === 'standingResetSec' || key === 'biometricReminderSec' || key === 'incorrectPostureSec' || key === 'longIncorrectSec'
          ? Math.round(num)
          : num;
      } else {
        clean[key] = fallback;
      }
    }
  }

  for (const key of BOOLEAN_KEYS) {
    const raw = (input as any)?.[key];
    const fallback = Boolean(DEFAULT_PI_THRESHOLDS[key]);
    clean[key] = raw === undefined || raw === null ? fallback : Boolean(raw);
  }

  clean.telemetryFreshnessSec = Math.min(clean.telemetryFreshnessSec, clean.piOfflineTimeoutSec);

  return clean as AlertThresholds;
}

async function getAuthorizedDb(uid: string, allowAdminOverride = false) {
  const config = getSavedFirebaseConfig();
  const app = initializeFirebaseApp(config);
  const auth = getAuth(app);
  if (typeof (auth as any).authStateReady === 'function') {
    await (auth as any).authStateReady();
  }
  if (!uid || !auth.currentUser) {
    throw new Error('Phiên đăng nhập Firebase chưa sẵn sàng. Vui lòng đăng nhập lại.');
  }
  if (auth.currentUser.uid !== uid && !allowAdminOverride) {
    throw new Error('UID hiện tại chưa xác thực hoặc không khớp tài khoản.');
  }
  return getAppFirestore(app, config);
}

export interface PiSettingsServerMeta {
  settings: AlertThresholds;
  existsOnServer: boolean;
  missingKeys: string[];
  updatedAtIso?: string;
}

export async function fetchPiSettingsWithMeta(uid: string): Promise<PiSettingsServerMeta> {
  if (checkIsQuotaExceeded()) {
    return {
      settings: { ...DEFAULT_PI_THRESHOLDS },
      existsOnServer: false,
      missingKeys: [...REQUIRED_SCHEMA_KEYS],
    };
  }
  const config = getSavedFirebaseConfig();
  const app = initializeFirebaseApp(config);
  const auth = getAuth(app);
  if (typeof (auth as any).authStateReady === 'function') {
    await (auth as any).authStateReady();
  }
  if (!uid || !auth.currentUser) {
    return {
      settings: { ...DEFAULT_PI_THRESHOLDS },
      existsOnServer: false,
      missingKeys: [...REQUIRED_SCHEMA_KEYS],
    };
  }
  const db = getAppFirestore(app, config);
  const docRef = doc(db, 'users', uid, 'preferences', 'office_health');

  let snap;
  try {
    trackFirestoreOp('settings', 'getDoc');
    snap = await getDocFromServer(docRef);
  } catch (serverErr) {
    if (markQuotaExceeded(serverErr, 'settings')) {
      throw serverErr;
    }
    trackFirestoreOp('settings', 'getDoc');
    snap = await getDoc(docRef);
  }

  if (!snap.exists()) {
    return {
      settings: { ...DEFAULT_PI_THRESHOLDS },
      existsOnServer: false,
      missingKeys: [...REQUIRED_SCHEMA_KEYS],
    };
  }

  const rawData = snap.data() as Record<string, any>;
  const missingKeys = REQUIRED_SCHEMA_KEYS.filter(k => rawData[k] === undefined);

  let updatedAtIso: string | undefined;
  if (rawData.updatedAt && typeof rawData.updatedAt.toDate === 'function') {
    updatedAtIso = rawData.updatedAt.toDate().toISOString();
  } else if (typeof rawData.updatedAt === 'string') {
    updatedAtIso = rawData.updatedAt;
  }

  return {
    settings: sanitizeThresholds(rawData),
    existsOnServer: true,
    missingKeys,
    updatedAtIso,
  };
}

export async function fetchPiSettings(uid: string): Promise<AlertThresholds> {
  const meta = await fetchPiSettingsWithMeta(uid);
  return meta.settings;
}

export async function savePiSettings(uid: string, input: AlertThresholds, allowAdminOverride = false) {
  if (checkIsQuotaExceeded()) {
    throw new Error('Firebase đã vượt hạn mức — Tạm dừng đồng bộ');
  }
  const db = await getAuthorizedDb(uid, allowAdminOverride);
  const cleanPayload = sanitizeThresholds(input);
  const docRef = doc(db, 'users', uid, 'preferences', 'office_health');

  try {
    trackFirestoreOp('settings', 'setDoc');
    await setDoc(
      docRef,
      {
        ...cleanPayload,
        updatedAt: serverTimestamp(),
        schemaVersion: 1,
      },
      { merge: true }
    );
    backfilledDocKeys.add(uid);
  } catch (err: any) {
    markQuotaExceeded(err, 'settings');
    const code = err?.code || '';
    if (code === 'permission-denied') {
      throw new Error(
        `Firestore từ chối quyền ghi tại users/${uid}/preferences/office_health. Vui lòng kiểm tra tài khoản quản trị hoặc đăng nhập lại.`
      );
    }
    throw err;
  }
}

export function watchPiSettings(
  uid: string,
  onData: (settings: Partial<AlertThresholds>) => void,
  onError: (error: Error) => void,
) {
  if (!uid || checkIsQuotaExceeded()) return () => {};
  const cfg = getSavedFirebaseConfig();
  const app = initializeFirebaseApp(cfg);
  const auth = getAuth(app);
  let unwatch: (() => void) | null = null;
  let listenerTracked = false;
  const cleanupSettingsWatch = () => {
    if (unwatch) {
      unwatch();
      unwatch = null;
    }
    if (listenerTracked) {
      listenerTracked = false;
      trackListenerTeardown('settings');
    }
  };
  const unwatchAuth = onAuthStateChanged(
    auth,
    user => {
      cleanupSettingsWatch();
      if (user?.uid !== uid || checkIsQuotaExceeded()) return;
      const db = getAppFirestore(app, cfg);
      const docRef = doc(db, 'users', uid, 'preferences', 'office_health');
      trackListenerInit('settings');
      listenerTracked = true;

      unwatch = onSnapshot(
        docRef,
        { includeMetadataChanges: true },
        snap => {
          if (snap.metadata?.hasPendingWrites) return;
          const fromCache = Boolean(snap.metadata?.fromCache);
          if (!snap.exists()) {
            onData({ ...DEFAULT_PI_THRESHOLDS });
            if (!fromCache && !backfilledDocKeys.has(uid) && !checkIsQuotaExceeded()) {
              backfilledDocKeys.add(uid);
              trackFirestoreOp('settings', 'setDoc');
              setDoc(
                docRef,
                {
                  ...DEFAULT_PI_THRESHOLDS,
                  updatedAt: serverTimestamp(),
                  schemaVersion: 1,
                },
                { merge: true }
              ).catch(err => {
                markQuotaExceeded(err, 'settings');
                backfilledDocKeys.delete(uid);
                console.warn('[PI SETTINGS] Auto-init Firestore office_health skipped:', err?.message || err);
              });
            }
            return;
          }

          const rawData = snap.data() as Record<string, any>;
          const missingPatch: Record<string, any> = {};
          for (const key of REQUIRED_SCHEMA_KEYS) {
            if (rawData[key] === undefined) {
              missingPatch[key] = DEFAULT_PI_THRESHOLDS[key];
            }
          }

          // Tự động bổ sung các field mới (vd: biometricReminderSec) lên Firestore để Pi đọc được ngay
          if (
            !fromCache &&
            Object.keys(missingPatch).length > 0 &&
            !backfilledDocKeys.has(uid) &&
            !checkIsQuotaExceeded()
          ) {
            backfilledDocKeys.add(uid);
            trackFirestoreOp('settings', 'setDoc');
            setDoc(
              docRef,
              {
                ...missingPatch,
                updatedAt: serverTimestamp(),
                schemaVersion: 1,
              },
              { merge: true }
            ).catch(err => {
              markQuotaExceeded(err, 'settings');
              backfilledDocKeys.delete(uid);
              console.warn('[PI SETTINGS] Auto-backfill Firestore office_health skipped:', err?.message || err);
            });
          }

          onData(sanitizeThresholds(rawData));
        },
        err => {
          markQuotaExceeded(err, 'settings');
          onError(err);
        }
      );
    },
    err => {
      markQuotaExceeded(err, 'settings');
      onError(err);
    }
  );
  return () => {
    cleanupSettingsWatch();
    unwatchAuth();
  };
}

export interface PiTimeSnapshot {
  uid: string;
  deviceId: string;
  dateKey: string;
  updatedAtMs: number | null;
  sessionId?: string | null;
  longSittingAlert?: boolean;
  counters: TimeCalculations;
}

export function watchPiTimeStats(
  uid: string,
  onData: (snap: PiTimeSnapshot | null) => void,
  onError: (error: Error) => void
) {
  if (!uid || checkIsQuotaExceeded()) return () => {};
  const cfg = getSavedFirebaseConfig();
  const app = initializeFirebaseApp(cfg);
  const auth = getAuth(app);
  let unwatch: (() => void) | null = null;
  let listenerTracked = false;
  const cleanupTimeWatch = () => {
    if (unwatch) {
      unwatch();
      unwatch = null;
    }
    if (listenerTracked) {
      listenerTracked = false;
      trackListenerTeardown('timeStats');
    }
  };
  const unwatchAuth = onAuthStateChanged(
    auth,
    user => {
      cleanupTimeWatch();
      if (user?.uid !== uid || checkIsQuotaExceeded()) return;
      const db = getAppFirestore(app, cfg);
      trackListenerInit('timeStats');
      listenerTracked = true;
      unwatch = onSnapshot(
        doc(db, 'office_health_time', uid),
        { includeMetadataChanges: true },
        snap => {
          if (snap.metadata?.hasPendingWrites) return;
          const fromCache = Boolean(snap.metadata?.fromCache);
          if (!snap.exists()) {
            if (!fromCache) {
              onData(null);
            }
            return;
          }
          const d = snap.data() as Record<string, any>;
          const nested = (d.counters && typeof d.counters === 'object') ? (d.counters as Record<string, any>) : {};
          const pick = (camel: string, snake: string) =>
            nested[camel] ?? nested[snake] ?? d[camel] ?? d[snake];
          const clean = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
          const updatedAtMs = extractPiHeartbeatMs(d);
          const sessionIdRaw = d.sessionId ?? d.session_id ?? null;
          const rawNextAt = pick('nextStandReminderAt', 'next_stand_reminder_at') ?? null;
          let nextStandReminderAt: string | number | null = null;
          if (rawNextAt !== undefined && rawNextAt !== null) {
            if (typeof rawNextAt === 'object' && typeof rawNextAt.toDate === 'function') {
              nextStandReminderAt = rawNextAt.toDate().toISOString();
            } else if (typeof rawNextAt === 'string' || typeof rawNextAt === 'number') {
              nextStandReminderAt = rawNextAt;
            }
          }
          const rawNextIn = pick('nextStandReminderInSec', 'next_stand_reminder_in_sec') ?? null;
          const nextStandReminderInSec =
            rawNextIn !== undefined && rawNextIn !== null && !isNaN(Number(rawNextIn))
              ? Math.max(0, Math.floor(Number(rawNextIn)))
              : null;

          onData({
            uid: String(d.uid || d.userId || d.user_id || uid),
            deviceId: String(d.deviceId || d.device_id || ''),
            dateKey: String(d.dateKey || d.date_key || ''),
            updatedAtMs,
            sessionId: sessionIdRaw ? String(sessionIdRaw) : null,
            longSittingAlert:
              d.longSittingAlert !== undefined || d.long_sitting_alert !== undefined
                ? Boolean(d.longSittingAlert ?? d.long_sitting_alert)
                : undefined,
            counters: {
              sittingSeconds: clean(pick('sittingSeconds', 'sitting_seconds')),
              standingSeconds: clean(pick('standingSeconds', 'standing_seconds')),
              movingSeconds: clean(pick('movingSeconds', 'moving_seconds')),
              badPostureSeconds: clean(pick('badPostureSeconds', 'bad_posture_seconds')),
              continuousSittingSeconds: clean(pick('continuousSittingSeconds', 'continuous_sitting_seconds')),
              continuousStandingSeconds: clean(pick('continuousStandingSeconds', 'continuous_standing_seconds')),
              continuousBadPostureSeconds: clean(pick('continuousBadPostureSeconds', 'continuous_bad_posture_seconds')),
              nextStandReminderAt,
              nextStandReminderInSec,
            },
          });
        },
        err => {
          markQuotaExceeded(err, 'timeStats');
          onError(err);
        }
      );
    },
    err => {
      markQuotaExceeded(err, 'timeStats');
      onError(err);
    }
  );
  return () => {
    cleanupTimeWatch();
    unwatchAuth();
  };
}
