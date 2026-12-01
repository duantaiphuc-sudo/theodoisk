import type { AssignmentVerificationState, MutationSource } from '../types';

export type FirestoreModuleName =
  | 'users'
  | 'devices'
  | 'session'
  | 'assignment'
  | 'notifications'
  | 'settings'
  | 'timeStats'
  | 'auth'
  | 'face'
  | 'tft'
  | 'history';

export type FirestoreOpName =
  | 'getDoc'
  | 'getDocs'
  | 'setDoc'
  | 'updateDoc'
  | 'deleteDoc'
  | 'addDoc'
  | 'transaction';

export interface ModuleOpCounts {
  getDoc: number;
  getDocs: number;
  setDoc: number;
  updateDoc: number;
  deleteDoc: number;
  addDoc: number;
  transaction: number;
}

export interface ModuleListenerCounts {
  active: number;
  init: number;
  teardown: number;
}

export interface AssignmentTransitionEvent {
  timestampMs: number;
  beforeDevice: string;
  beforeDeviceId: string;
  afterDevice: string;
  afterDeviceId: string;
  source: MutationSource;
  hasPendingWrites: boolean;
  fromCache: boolean;
  verificationState: AssignmentVerificationState;
  reason: string;
}

export interface FirestoreErrorEvent {
  module: FirestoreModuleName;
  code: string;
  message: string;
  timestampMs: number;
}

export interface FirestoreDiagnosticsSnapshot {
  setCurrentUserCount: number;
  presenceWriteCount: number;
  presenceSkippedCount: number;
  profileSyncCount: number;
  profileSyncSkippedCount: number;
  quotaExceededCount: number;
  listenerCounts: Record<FirestoreModuleName, ModuleListenerCounts>;
  opCounts: Record<FirestoreModuleName, ModuleOpCounts>;
  totalReads: number;
  totalWrites: number;
  lastFirestoreError: FirestoreErrorEvent | null;
  currentAssignmentMeta: {
    device: string;
    deviceId: string;
    source: MutationSource;
    hasPendingWrites: boolean;
    fromCache: boolean;
    verificationState: AssignmentVerificationState;
    reason: string;
    updatedAtMs: number;
  };
  assignmentHistory: AssignmentTransitionEvent[];
}

const MODULES: FirestoreModuleName[] = [
  'users',
  'devices',
  'session',
  'assignment',
  'notifications',
  'settings',
  'timeStats',
  'auth',
  'face',
  'tft',
  'history',
];

function createEmptyModuleOps(): ModuleOpCounts {
  return {
    getDoc: 0,
    getDocs: 0,
    setDoc: 0,
    updateDoc: 0,
    deleteDoc: 0,
    addDoc: 0,
    transaction: 0,
  };
}

function createInitialState(): FirestoreDiagnosticsSnapshot {
  const listenerCounts = {} as Record<FirestoreModuleName, ModuleListenerCounts>;
  const opCounts = {} as Record<FirestoreModuleName, ModuleOpCounts>;
  for (const mod of MODULES) {
    listenerCounts[mod] = { active: 0, init: 0, teardown: 0 };
    opCounts[mod] = createEmptyModuleOps();
  }
  return {
    setCurrentUserCount: 0,
    presenceWriteCount: 0,
    presenceSkippedCount: 0,
    profileSyncCount: 0,
    profileSyncSkippedCount: 0,
    quotaExceededCount: 0,
    listenerCounts,
    opCounts,
    totalReads: 0,
    totalWrites: 0,
    lastFirestoreError: null,
    currentAssignmentMeta: {
      device: '',
      deviceId: '',
      source: 'LOCAL_STORAGE',
      hasPendingWrites: false,
      fromCache: false,
      verificationState: 'CHECKING',
      reason: 'INITIAL_STATE',
      updatedAtMs: 0,
    },
    assignmentHistory: [],
  };
}

let state: FirestoreDiagnosticsSnapshot = createInitialState();
const listeners = new Set<(snap: FirestoreDiagnosticsSnapshot) => void>();

function cloneSnapshot(): FirestoreDiagnosticsSnapshot {
  const listenerCounts = {} as Record<FirestoreModuleName, ModuleListenerCounts>;
  const opCounts = {} as Record<FirestoreModuleName, ModuleOpCounts>;
  for (const mod of MODULES) {
    listenerCounts[mod] = { ...state.listenerCounts[mod] };
    opCounts[mod] = { ...state.opCounts[mod] };
  }
  return {
    ...state,
    listenerCounts,
    opCounts,
    lastFirestoreError: state.lastFirestoreError ? { ...state.lastFirestoreError } : null,
    currentAssignmentMeta: { ...state.currentAssignmentMeta },
    assignmentHistory: state.assignmentHistory.map(item => ({ ...item })),
  };
}

function notify() {
  if (listeners.size === 0) return;
  const snap = cloneSnapshot();
  listeners.forEach(cb => {
    try {
      cb(snap);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function trackFirestoreOp(module: FirestoreModuleName, op: FirestoreOpName, count = 1): void {
  const entry = state.opCounts[module] || createEmptyModuleOps();
  entry[op] = (entry[op] || 0) + count;
  state.opCounts[module] = entry;
  if (op === 'getDoc' || op === 'getDocs') {
    state.totalReads += count;
  } else {
    state.totalWrites += count;
  }
  notify();
}

export function trackListenerInit(module: FirestoreModuleName): void {
  const entry = state.listenerCounts[module] || { active: 0, init: 0, teardown: 0 };
  entry.init += 1;
  entry.active += 1;
  state.listenerCounts[module] = entry;
  notify();
}

export function trackListenerTeardown(module: FirestoreModuleName): void {
  const entry = state.listenerCounts[module] || { active: 0, init: 0, teardown: 0 };
  entry.teardown += 1;
  entry.active = Math.max(0, entry.active - 1);
  state.listenerCounts[module] = entry;
  notify();
}

export function trackSetCurrentUser(): void {
  state.setCurrentUserCount += 1;
  notify();
}

export function trackPresenceWrite(skipped = false): void {
  if (skipped) {
    state.presenceSkippedCount += 1;
  } else {
    state.presenceWriteCount += 1;
  }
  notify();
}

export function trackProfileSync(skipped = false): void {
  if (skipped) {
    state.profileSyncSkippedCount += 1;
  } else {
    state.profileSyncCount += 1;
  }
  notify();
}

export function trackQuotaHit(): void {
  state.quotaExceededCount += 1;
  notify();
}

export function trackFirestoreError(module: FirestoreModuleName, err: unknown): void {
  const errObj = err as Record<string, any> | null | undefined;
  const code = String(errObj?.code || 'unknown');
  const message = String(errObj?.message || err || 'Unknown Firestore error');
  state.lastFirestoreError = {
    module,
    code,
    message,
    timestampMs: Date.now(),
  };
  if (typeof console !== 'undefined' && console.warn) {
    console.warn(`[FIRESTORE ERROR] module=${module} code=${code}`, message);
  }
  notify();
}

export function recordAssignmentTransition(event: Omit<AssignmentTransitionEvent, 'timestampMs'> & { timestampMs?: number }): void {
  const ts = event.timestampMs ?? Date.now();
  const fullEvent: AssignmentTransitionEvent = {
    timestampMs: ts,
    beforeDevice: event.beforeDevice,
    beforeDeviceId: event.beforeDeviceId,
    afterDevice: event.afterDevice,
    afterDeviceId: event.afterDeviceId,
    source: event.source,
    hasPendingWrites: event.hasPendingWrites,
    fromCache: event.fromCache,
    verificationState: event.verificationState,
    reason: event.reason,
  };

  state.currentAssignmentMeta = {
    device: fullEvent.afterDevice,
    deviceId: fullEvent.afterDeviceId,
    source: fullEvent.source,
    hasPendingWrites: fullEvent.hasPendingWrites,
    fromCache: fullEvent.fromCache,
    verificationState: fullEvent.verificationState,
    reason: fullEvent.reason,
    updatedAtMs: ts,
  };

  const prev = state.assignmentHistory[0];
  const isDuplicateSameState =
    prev &&
    prev.beforeDevice === fullEvent.beforeDevice &&
    prev.beforeDeviceId === fullEvent.beforeDeviceId &&
    prev.afterDevice === fullEvent.afterDevice &&
    prev.afterDeviceId === fullEvent.afterDeviceId &&
    prev.source === fullEvent.source &&
    prev.verificationState === fullEvent.verificationState &&
    prev.reason === fullEvent.reason;

  if (!isDuplicateSameState) {
    state.assignmentHistory = [fullEvent, ...state.assignmentHistory.slice(0, 29)];
    if (typeof console !== 'undefined' && console.info) {
      console.info(
        `[ASSIGNMENT AUDIT] source=${fullEvent.source} state=${fullEvent.verificationState} ` +
          `device=${fullEvent.beforeDevice || '""'}->${fullEvent.afterDevice || '""'} ` +
          `deviceId=${fullEvent.beforeDeviceId || '""'}->${fullEvent.afterDeviceId || '""'} ` +
          `pending=${fullEvent.hasPendingWrites} cache=${fullEvent.fromCache} reason=${fullEvent.reason}`
      );
    }
  }
  notify();
}

export function getFirestoreDiagnosticsSnapshot(): FirestoreDiagnosticsSnapshot {
  return cloneSnapshot();
}

export function subscribeFirestoreDiagnostics(
  callback: (snap: FirestoreDiagnosticsSnapshot) => void
): () => void {
  listeners.add(callback);
  callback(cloneSnapshot());
  return () => {
    listeners.delete(callback);
  };
}

export function resetFirestoreDiagnostics(): void {
  state = createInitialState();
  notify();
}
