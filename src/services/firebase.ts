import { initializeApp, getApps, deleteApp } from 'firebase/app';
import { 
  getFirestore, 
  doc, 
  onSnapshot, 
  collection, 
  query, 
  orderBy, 
  limit, 
  setDoc, 
  deleteDoc 
} from 'firebase/firestore';
import { getDatabase, ref, set } from 'firebase/database';
import { 
  FirebaseConnectionConfig, 
  HealthTelemetry, 
  UserTaskNotification, 
  TaskStatus, 
  AuthUser 
} from '../types';

import { normalizeTelemetry } from './deviceTelemetry';
import { stripForbiddenOwnershipFields } from '../domain/deviceAssignmentSync';
import {
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
  trackPresenceWrite,
  trackFirestoreError,
  trackQuotaHit,
  type FirestoreModuleName,
} from './firestoreDiagnostics';

export * from './deviceTelemetry';
export * from './historyService';

export const HEARTBEAT_WINDOW_MS = 75 * 1000; // 75 giây: khớp heartbeat 30s của Web + sai số trễ mạng/tab nền

export const DEFAULT_FIREBASE_CONFIG: FirebaseConnectionConfig = {
  projectId: 'theodoisk-66ddb',
  apiKey: 'AIzaSyAYVIfVEKOAtjGUcYfjib1WU2GjzHzXZpQ',
  databaseURL: 'https://theodoisk-66ddb-default-rtdb.firebaseio.com',
  collectionName: 'devices',
  documentId: 'pi4_node_1',
  useRealtimeDb: false,
  autoConnect: true,
};

export function getAppFirestore(app: any, _config?: FirebaseConnectionConfig) {
  return getFirestore(app);
}

let isQuotaExceeded = false;
let quotaExceededAtMs = 0;
let quotaRecoveryCooldownMs = 30_000;
let quotaRecoveryInFlight = false;
const quotaListeners: Array<(exceeded: boolean) => void> = [];

export function checkIsQuotaExceeded(): boolean {
  return isQuotaExceeded;
}

export function getQuotaStatusInfo() {
  return {
    isQuotaExceeded,
    quotaExceededAtMs,
    quotaRecoveryCooldownMs,
    nextRecoveryAllowedAtMs: quotaExceededAtMs ? quotaExceededAtMs + quotaRecoveryCooldownMs : 0,
  };
}

export function onQuotaExceededChange(callback: (exceeded: boolean) => void): () => void {
  quotaListeners.push(callback);
  callback(isQuotaExceeded);
  return () => {
    const idx = quotaListeners.indexOf(callback);
    if (idx !== -1) quotaListeners.splice(idx, 1);
  };
}

export function resetQuotaExceeded(): void {
  const wasExceeded = isQuotaExceeded;
  isQuotaExceeded = false;
  quotaExceededAtMs = 0;
  quotaRecoveryCooldownMs = 30_000;
  if (wasExceeded) {
    quotaListeners.forEach(cb => {
      try { cb(false); } catch {}
    });
  }
}

export function markQuotaExceeded(err?: any, module: FirestoreModuleName = 'devices'): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || err || '').toLowerCase();
  const isQuota =
    code === 'resource-exhausted' ||
    msg.includes('quota exceeded') ||
    msg.includes('resource-exhausted');

  if (err) {
    trackFirestoreError(module, err);
  }

  if (isQuota) {
    trackQuotaHit();
    quotaExceededAtMs = Date.now();
    if (!isQuotaExceeded) {
      isQuotaExceeded = true;
      quotaListeners.forEach(cb => {
        try { cb(true); } catch {}
      });
    }
    return true;
  }
  return false;
}

export async function attemptQuotaRecovery(
  probeFn: () => Promise<void>,
  options?: { bypassCooldown?: boolean }
): Promise<{ recovered: boolean; reason: string }> {
  if (!isQuotaExceeded) {
    return { recovered: true, reason: 'NOT_EXCEEDED' };
  }
  if (quotaRecoveryInFlight) {
    return { recovered: false, reason: 'PROBE_IN_FLIGHT' };
  }
  const now = Date.now();
  if (!options?.bypassCooldown && quotaExceededAtMs > 0 && now - quotaExceededAtMs < quotaRecoveryCooldownMs) {
    const remainSec = Math.ceil((quotaRecoveryCooldownMs - (now - quotaExceededAtMs)) / 1000);
    return { recovered: false, reason: `COOLDOWN_${remainSec}S` };
  }

  quotaRecoveryInFlight = true;
  try {
    await probeFn();
    resetQuotaExceeded();
    return { recovered: true, reason: 'PROBE_SUCCEEDED' };
  } catch (err) {
    const hitQuota = markQuotaExceeded(err, 'users');
    if (hitQuota) {
      quotaRecoveryCooldownMs = Math.min(300_000, quotaRecoveryCooldownMs * 2);
      return { recovered: false, reason: 'STILL_QUOTA_EXCEEDED' };
    }
    // Non-quota network/permission error should not leave quota stuck forever if another error occurred,
    // wait for explicit retry.
    return { recovered: false, reason: 'PROBE_ERROR' };
  } finally {
    quotaRecoveryInFlight = false;
  }
}

export function getHistoryCollectionName(config: FirebaseConnectionConfig): string {
  const base = config.collectionName || 'theodoisk';
  return `${base}_history`;
}

export function getSavedFirebaseConfig(): FirebaseConnectionConfig {
  try {
    const saved = localStorage.getItem('theodoisk_firebase_config');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.projectId === 'theodoisk') {
        parsed.projectId = 'theodoisk-66ddb';
      }
      if (!parsed.apiKey) {
        parsed.apiKey = 'AIzaSyAYVIfVEKOAtjGUcYfjib1WU2GjzHzXZpQ';
      }
      if (!parsed.collectionName || parsed.collectionName === 'theodoisk') {
        parsed.collectionName = 'devices';
      }
      if (!parsed.documentId || parsed.documentId === 'live') {
        parsed.documentId = 'pi4_node_1';
      }
      delete parsed.firestoreDatabaseId;
      return { 
        ...DEFAULT_FIREBASE_CONFIG, 
        ...parsed
      };
    }
  } catch (e) {
    console.error('Error loading Firebase config:', e);
  }
  return DEFAULT_FIREBASE_CONFIG;
}

export function saveFirebaseConfig(config: FirebaseConnectionConfig) {
  try {
    const cleanConfig = { ...config };
    delete (cleanConfig as any).firestoreDatabaseId;
    localStorage.setItem('theodoisk_firebase_config', JSON.stringify(cleanConfig));
  } catch (e) {
    console.error('Error saving Firebase config:', e);
  }
}

export function initializeFirebaseApp(config: FirebaseConnectionConfig) {
  const appName = 'theodoiskApp';
  const existingApps = getApps();
  const found = existingApps.find(a => a.name === appName);

  const effectiveProjectId = config.projectId || 'theodoisk-66ddb';
  const effectiveApiKey = config.apiKey || 'AIzaSyAYVIfVEKOAtjGUcYfjib1WU2GjzHzXZpQ';
  const appId = '1:591309225754:web:b4c57256f26247781b76a3';

  if (found) {
    if (found.options.projectId !== effectiveProjectId || found.options.apiKey !== effectiveApiKey) {
      deleteApp(found).catch(() => {});
      return initializeApp({
        projectId: effectiveProjectId,
        apiKey: effectiveApiKey,
        authDomain: `${effectiveProjectId}.firebaseapp.com`,
        appId: appId,
        storageBucket: `${effectiveProjectId}.firebasestorage.app`,
      }, appName);
    }
    return found;
  }

  const firebaseOptions: Record<string, string> = {
    projectId: effectiveProjectId,
    apiKey: effectiveApiKey,
    authDomain: `${effectiveProjectId}.firebaseapp.com`,
    appId: appId,
    storageBucket: `${effectiveProjectId}.firebasestorage.app`,
  };
  if (config.databaseURL) {
    firebaseOptions.databaseURL = config.databaseURL;
  }
  return initializeApp(firebaseOptions, appName);
}

export async function clearFirebaseTelemetry(config: FirebaseConnectionConfig): Promise<void> {
  const app = initializeFirebaseApp(config);
  const targetCol = config.collectionName || 'devices';
  const targetDoc = config.documentId || 'pi4_node_1';

  const emptyPayload = {
    heart_rate: 0,
    bpm: 0,
    spo2: 0,
    posture_status: -1,
    posture_label: 'Chưa có dữ liệu',
    tracking_active: false,
    is_in_zone: false,
    timestamp: new Date().toISOString(),
    cleared_at: new Date().toISOString(),
    image: null,
    source: 'Đã xóa dữ liệu trên Firebase',
    note: 'Đặt lại về trạng thái chờ kết nối thực tế'
  };

  if (checkIsQuotaExceeded() && !config.useRealtimeDb) {
    throw new Error('Firebase đã vượt hạn mức — Tạm dừng đồng bộ');
  }
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Hết thời gian chờ (Timeout 7s)')), 7000)
  );

  const clearOperation = (async () => {
    if (config.useRealtimeDb && config.databaseURL) {
      const rtdb = getDatabase(app);
      const dataRef = ref(rtdb, targetCol);
      await set(dataRef, emptyPayload);
    } else {
      const db = getAppFirestore(app, config);
      const docRef = doc(db, targetCol, targetDoc);
      trackFirestoreOp('devices', 'setDoc');
      try {
        await setDoc(docRef, emptyPayload);
      } catch (err) {
        markQuotaExceeded(err, 'devices');
        throw err;
      }
    }
  })();

  await Promise.race([clearOperation, timeoutPromise]);
}

export async function pushMockTelemetryToFirebase(config: FirebaseConnectionConfig, data: Partial<HealthTelemetry>) {
  if (checkIsQuotaExceeded() && !config.useRealtimeDb) return;
  const app = initializeFirebaseApp(config);
  const targetCol = config.collectionName || 'devices';
  const targetDoc = config.documentId || 'pi4_node_1';

  const nowIso = new Date().toISOString();
  const payload = {
    bpm: data.bpm ?? 76,
    spo2: data.spo2 ?? 98.5,
    heart_rate: data.bpm ?? 76,
    posture_status: data.postureStatus ?? 0,
    tracking_active: data.trackingActive ?? true,
    is_in_zone: data.inZone ?? true,
    timestamp: nowIso,
    device: 'Raspberry Pi 4 Model B (Test)',
    image: data.image ?? null,
    note: 'Sent from Web Health Monitor console'
  };

  if (config.useRealtimeDb && config.databaseURL) {
    const rtdb = getDatabase(app);
    const dataRef = ref(rtdb, targetCol);
    await set(dataRef, payload);
  } else {
    const db = getAppFirestore(app, config);
    const docRef = doc(db, targetCol, targetDoc);
    trackFirestoreOp('devices', 'setDoc');
    try {
      await setDoc(docRef, payload, { merge: true });
    } catch (err) {
      markQuotaExceeded(err, 'devices');
      throw err;
    }
  }
}

export async function sendTaskNotificationToFirebase(
  config: FirebaseConnectionConfig,
  notif: Omit<UserTaskNotification, 'id' | 'createdAt' | 'status'>
): Promise<UserTaskNotification> {
  const now = new Date();
  const id = `task_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  const fullNotif: UserTaskNotification = {
    ...notif,
    id,
    status: 'pending',
    createdAt: now.toISOString(),
  };

  if (!checkIsQuotaExceeded()) {
    try {
      const app = initializeFirebaseApp(config);
      const db = getAppFirestore(app, config);
      trackFirestoreOp('notifications', 'setDoc');
      await setDoc(doc(db, 'notifications', id), fullNotif);
    } catch (err) {
      markQuotaExceeded(err, 'notifications');
      console.warn('Lỗi lưu thông báo vào Firestore:', err);
    }
  }

  try {
    const saved = localStorage.getItem('theodoisk_task_notifications');
    const list: UserTaskNotification[] = saved ? JSON.parse(saved) : [];
    localStorage.setItem('theodoisk_task_notifications', JSON.stringify([fullNotif, ...list.slice(0, 99)]));
  } catch {}

  return fullNotif;
}

export function subscribeToTaskNotifications(
  config: FirebaseConnectionConfig,
  _currentUserId: string,
  onUpdate: (notifications: UserTaskNotification[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (checkIsQuotaExceeded()) return () => {};
  try {
    const app = initializeFirebaseApp(config);
    const db = getAppFirestore(app, config);
    const collRef = collection(db, 'notifications');
    const q = query(collRef, orderBy('createdAt', 'desc'), limit(60));
    trackListenerInit('notifications');

    let tornDown = false;
    const unsub = onSnapshot(
      q,
      snap => {
        const seen = new Set<string>();
        const notifs: UserTaskNotification[] = [];
        
        for (const d of snap.docs) {
          if (seen.has(d.id)) continue;
          seen.add(d.id);
          const data = d.data();
          const isPersonal = Boolean(
            data.isPersonal || 
            data.is_personal || 
            (data.senderId && data.targetUserId && data.senderId === data.targetUserId)
          );

          notifs.push({
            id: d.id,
            targetUserId: data.targetUserId || 'all',
            targetUserName: data.targetUserName || '',
            senderId: data.senderId || (isPersonal ? (data.targetUserId || 'self') : 'Admin'),
            senderName: data.senderName || (isPersonal ? 'Cá nhân' : 'Quản trị viên'),
            type: data.type || 'task',
            title: data.title || '',
            content: data.content || '',
            priority: data.priority || 'normal',
            status: data.status || 'pending',
            deadline: data.deadline,
            createdAt: data.createdAt || new Date().toISOString(),
            acknowledgedAt: data.acknowledgedAt,
            completedAt: data.completedAt,
            isPersonal,
          });
        }
        onUpdate(notifs);
      },
      err => {
        markQuotaExceeded(err, 'notifications');
        onError?.(err);
      }
    );

    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('notifications');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'notifications');
    onError?.(err as Error);
    return () => {};
  }
}

export async function updateTaskStatusInFirebase(
  config: FirebaseConnectionConfig,
  taskId: string,
  newStatus: TaskStatus
): Promise<void> {
  if (!checkIsQuotaExceeded()) {
    try {
      const app = initializeFirebaseApp(config);
      const db = getAppFirestore(app, config);
      const updateData: any = { status: newStatus };
      if (newStatus === 'acknowledged') {
        updateData.acknowledgedAt = new Date().toISOString();
      } else if (newStatus === 'completed') {
        updateData.completedAt = new Date().toISOString();
      }
      trackFirestoreOp('notifications', 'setDoc');
      await setDoc(doc(db, 'notifications', taskId), updateData, { merge: true });
    } catch (err) {
      markQuotaExceeded(err, 'notifications');
      console.warn('Lỗi cập nhật trạng thái thông báo/task:', err);
    }
  }

  try {
    const saved = localStorage.getItem('theodoisk_task_notifications');
    if (saved) {
      const list: UserTaskNotification[] = JSON.parse(saved);
      const updated = list.map(item => {
        if (item.id === taskId) {
          return {
            ...item,
            status: newStatus,
            acknowledgedAt: newStatus === 'acknowledged' ? new Date().toISOString() : item.acknowledgedAt,
            completedAt: newStatus === 'completed' ? new Date().toISOString() : item.completedAt,
          };
        }
        return item;
      });
      localStorage.setItem('theodoisk_task_notifications', JSON.stringify(updated));
    }
  } catch {}
}

export async function deleteTaskFromFirebase(
  config: FirebaseConnectionConfig,
  taskId: string
): Promise<void> {
  if (!checkIsQuotaExceeded()) {
    try {
      const app = initializeFirebaseApp(config);
      const db = getAppFirestore(app, config);
      trackFirestoreOp('notifications', 'deleteDoc');
      await deleteDoc(doc(db, 'notifications', taskId));
    } catch (err) {
      markQuotaExceeded(err, 'notifications');
      console.warn('Lỗi xóa task từ Firebase:', err);
    }
  }

  try {
    const saved = localStorage.getItem('theodoisk_task_notifications');
    if (saved) {
      const list: UserTaskNotification[] = JSON.parse(saved);
      localStorage.setItem('theodoisk_task_notifications', JSON.stringify(list.filter(t => t.id !== taskId)));
    }
  } catch {}
}

export function subscribeToUsers(
  config: FirebaseConnectionConfig,
  onUsers: (users: AuthUser[]) => void,
  onTelemetryMap?: (map: Record<string, HealthTelemetry>) => void
): () => void {
  if (checkIsQuotaExceeded()) return () => {};
  try {
    const app = initializeFirebaseApp(config);
    const db = getAppFirestore(app, config);
    const usersColl = collection(db, 'users');
    trackListenerInit('auth');
    let tornDown = false;
    const unsub = onSnapshot(usersColl, { includeMetadataChanges: true }, (snap) => {
      if (snap.metadata?.hasPendingWrites) {
        return;
      }
      if (!snap.empty) {
        const now = Date.now();
        const telemetryMap: Record<string, HealthTelemetry> = {};

        const firestoreUsers: AuthUser[] = snap.docs
          .filter(d => {
            if (d.id === 'usr-admin-01' || d.id === 'usr-employee-01') return false;
            const data = d.data();
            const email = data.email ? String(data.email).trim() : '';
            return Boolean(email && email.includes('@') && !email.endsWith('@theodoisk.com'));
          })
          .map(d => {
            const data = d.data();
            const email = String(data.email).trim();
            const username = data.username || email.split('@')[0] || d.id;
            const isAdmin = data.role === 'admin' || data.role === 'manager';

            if (onTelemetryMap) {
              const norm = normalizeTelemetry(data, data.device || `Tài khoản ${d.id}`);
              telemetryMap[d.id] = norm;
              if (data.id) telemetryMap[data.id] = norm;
              if (data.userId) telemetryMap[data.userId] = norm;
              telemetryMap[email.toLowerCase()] = norm;
            }

            const lastActiveTime = data.lastActive ? new Date(data.lastActive).getTime() : 0;
            const isRecentPing = lastActiveTime > 0 ? (Math.abs(now - lastActiveTime) < HEARTBEAT_WINDOW_MS) : false;
            const isLiveHeartbeatActive = Boolean(data.isOnline) && isRecentPing;

            const rawPostureText = data.currentPostureText || '';
            const hasPostureSignal = Boolean(
              isLiveHeartbeatActive &&
              rawPostureText &&
              !rawPostureText.includes('Chờ') &&
              !rawPostureText.includes('chưa') &&
              !rawPostureText.includes('Offline') &&
              data.currentPosture &&
              data.currentPosture !== 'waiting'
            );

            let postureText = '– Chờ kết nối';
            let posture: 'correct' | 'incorrect' | 'absent' | 'waiting' | 'standing' = 'waiting';

            if (hasPostureSignal) {
              if (data.currentPosture === 'standing' || rawPostureText.includes('Đứng')) {
                posture = 'standing';
                postureText = '↑ Đứng';
              } else if (data.currentPosture === 'incorrect' || rawPostureText.includes('Sai')) {
                posture = 'incorrect';
                postureText = '⚠ Sai';
              } else if (data.currentPosture === 'absent' || rawPostureText.includes('Vắng') || rawPostureText.includes('Ngoài vùng')) {
                posture = 'absent';
                postureText = '– Ngoài vùng';
              } else {
                posture = 'correct';
                postureText = '✓ Đúng';
              }
            }

            return {
              id: d.id,
              username,
              email,
              fullName: data.fullName || (isAdmin ? 'Quản Trị Viên' : 'Thành Viên'),
              role: isAdmin ? 'admin' : 'employee',
              department: data.department || (isAdmin ? 'Ban Điều Hành & An Toàn Lao Động' : 'Văn Phòng IoT'),
              avatar: data.avatar || '',
              phoneNumber: data.phoneNumber || '',
              age: Number(data.age) || 28,
              gender: data.gender || 'male',
              height: Number(data.height) || 170,
              weight: Number(data.weight) || 65,
              maxSittingHours: Number(data.maxSittingHours) || 6,
              healthNotes: data.healthNotes || '',
              status: data.status || 'active',
              lastLogin: data.lastLogin || data.updatedAt || '',
              createdAt: data.createdAt || data.updatedAt || '',
              device: String(data.deviceId || data.device || '').trim(),
              deviceId: String(data.deviceId || data.device || '').trim(),
              isOnline: isLiveHeartbeatActive,
              lastActive: data.lastActive || '',
              currentPresence: isLiveHeartbeatActive ? 'Present' : 'Away',
              currentPosture: posture,
              currentPostureText: postureText,
              hasAlert: isLiveHeartbeatActive && posture === 'incorrect',
              alertReason: isLiveHeartbeatActive && posture === 'incorrect' ? (data.alertReason || 'Cột sống đang bị gù hoặc cúi cổ') : '',
              sittingMinutes: isLiveHeartbeatActive ? Number(data.sittingMinutes || 0) : 0,
              bpm: hasPostureSignal && posture !== 'absent' ? Number(data.bpm || 0) : 0,
              spo2: hasPostureSignal && posture !== 'absent' ? Number(data.spo2 || 0) : 0
            };
          });
        onUsers(firestoreUsers);
        if (onTelemetryMap) {
          onTelemetryMap(telemetryMap);
        }
      }
    }, err => {
      markQuotaExceeded(err, 'auth');
    });
    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('auth');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'auth');
    return () => {};
  }
}

export function buildPresenceLeaderKey(uid: string): string {
  return `theodoisk_presence_leader_${uid}`;
}

export function tryAcquirePresenceLeaderLock(
  uid: string,
  tabId: string,
  nowMs = Date.now(),
  ttlMs = 35_000
): boolean {
  if (!uid || !tabId || typeof localStorage === 'undefined') return true;
  try {
    const key = buildPresenceLeaderKey(uid);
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

export function releasePresenceLeaderLock(uid: string, tabId: string): void {
  if (!uid || !tabId || typeof localStorage === 'undefined') return;
  try {
    const key = buildPresenceLeaderKey(uid);
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { tabId?: string };
    if (parsed.tabId === tabId) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

const lastPresenceWrittenByUser = new Map<string, { fingerprint: string; writtenAtMs: number }>();

export function resetPresenceWriteCache(userId?: string): void {
  if (userId) {
    lastPresenceWrittenByUser.delete(userId);
  } else {
    lastPresenceWrittenByUser.clear();
  }
}

export interface PresenceWriteOptions {
  tabId?: string;
  force?: boolean;
  minIntervalMs?: number;
}

export async function updateUserRealtimePresence(
  config: FirebaseConnectionConfig,
  userId: string,
  presenceData: Partial<AuthUser> & Record<string, any>,
  options?: PresenceWriteOptions
): Promise<boolean> {
  if (!userId || checkIsQuotaExceeded()) {
    trackPresenceWrite(true);
    return false;
  }

  const nowMs = Date.now();
  if (options?.tabId && !options.force) {
    const isLeader = tryAcquirePresenceLeaderLock(userId, options.tabId, nowMs);
    if (!isLeader) {
      trackPresenceWrite(true);
      return false;
    }
  }

  // Rule A: Presence MUST NEVER write ownership/authorization fields (device, deviceId, assignment_id, role, isAdmin)
  const cleanPresence = stripForbiddenOwnershipFields(presenceData);
  const stableForFingerprint = { ...cleanPresence };
  delete stableForFingerprint.lastActive;
  delete stableForFingerprint.updatedAt;
  delete stableForFingerprint.timestamp;

  const fingerprint = JSON.stringify(
    Object.keys(stableForFingerprint)
      .sort()
      .reduce((acc, k) => {
        acc[k] = stableForFingerprint[k];
        return acc;
      }, {} as Record<string, any>)
  );

  const prev = lastPresenceWrittenByUser.get(userId);
  const minInterval = options?.minIntervalMs ?? 25_000;
  if (!options?.force && prev && prev.fingerprint === fingerprint && nowMs - prev.writtenAtMs < minInterval) {
    trackPresenceWrite(true);
    return false;
  }

  try {
    const app = initializeFirebaseApp(config);
    const db = getAppFirestore(app, config);
    const userRef = doc(db, 'users', userId);
    const nowIso = new Date(nowMs).toISOString();

    trackFirestoreOp('users', 'setDoc');
    trackPresenceWrite(false);

    await setDoc(userRef, {
      ...cleanPresence,
      lastActive: nowIso,
      updatedAt: nowIso
    }, { merge: true });

    lastPresenceWrittenByUser.set(userId, { fingerprint, writtenAtMs: nowMs });
    return true;
  } catch (err) {
    markQuotaExceeded(err, 'users');
    return false;
  }
}

export async function clearUserTelemetryFromFirebase(
  config: FirebaseConnectionConfig,
  userId: string
): Promise<void> {
  if (!userId || checkIsQuotaExceeded()) return;
  try {
    const app = initializeFirebaseApp(config);
    const db = getAppFirestore(app, config);
    const userRef = doc(db, 'users', userId);
    trackFirestoreOp('users', 'setDoc');
    await setDoc(userRef, {
      bpm: 0,
      spo2: 0,
      posture_status: -1,
      postureStatus: -1,
      posture_label: 'Chưa có dữ liệu',
      postureLabel: 'Chưa có dữ liệu',
      tracking_active: false,
      trackingActive: false,
      inZone: false,
      hasAlert: false,
      cleared_at: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    markQuotaExceeded(err, 'users');
    console.warn('Lỗi clearUserTelemetryFromFirebase:', err);
  }
}

export async function clearAllTelemetryDataFromFirebase(
  config: FirebaseConnectionConfig
): Promise<void> {
  await clearFirebaseTelemetry(config);
}