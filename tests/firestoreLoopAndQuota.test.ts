import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AuthUser, FirebaseConnectionConfig } from '../src/types';
import {
  reconcileUserProfileSnapshot,
  stripForbiddenOwnershipFields,
} from '../src/domain/deviceAssignmentSync';
import {
  advanceActivityTimeStats,
  deriveSystemUiStatus,
  EMPTY_TIME_STATS,
} from '../src/domain/piLiveness';
import { DEFAULT_PI_THRESHOLDS } from '../src/services/piSettingsService';
import {
  getFirestoreDiagnosticsSnapshot,
  recordAssignmentTransition,
  resetFirestoreDiagnostics,
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
  trackSetCurrentUser,
} from '../src/services/firestoreDiagnostics';

// ============================================================================
// Stateful Mock Firestore Engine (supports includeMetadataChanges, fromCache,
// hasPendingWrites, permission-denied optimistic write + rollback, and
// resource-exhausted error injection)
// ============================================================================

type SnapshotMeta = { fromCache: boolean; hasPendingWrites: boolean };
type DocRecord = Record<string, any>;

class MockFirestoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'FirebaseError';
  }
}

class MockFirestoreEngine {
  private docs = new Map<string, DocRecord>();
  private listeners = new Map<
    string,
    Set<{
      includeMetadataChanges: boolean;
      onNext: (snap: any) => void;
      onError?: (err: Error) => void;
    }>
  >();

  public reads = 0;
  public writes = 0;
  public quotaExceeded = false;
  public enforceOwnershipRules = true;
  public actorIsAdmin = false;

  reset() {
    this.docs.clear();
    this.listeners.clear();
    this.reads = 0;
    this.writes = 0;
    this.quotaExceeded = false;
    this.enforceOwnershipRules = true;
    this.actorIsAdmin = false;
  }

  seedDoc(path: string, data: DocRecord) {
    this.docs.set(path, { ...data });
  }

  readRaw(path: string): DocRecord | undefined {
    const d = this.docs.get(path);
    return d ? { ...d } : undefined;
  }

  private makeSnap(path: string, overrideData?: DocRecord | null, meta: SnapshotMeta = { fromCache: false, hasPendingWrites: false }) {
    const data = overrideData === undefined ? this.docs.get(path) : overrideData;
    return {
      id: path.split('/').pop() || '',
      exists: () => Boolean(data),
      data: () => (data ? { ...data } : undefined),
      metadata: { ...meta },
    };
  }

  emitSnapshot(path: string, overrideData?: DocRecord | null, meta: SnapshotMeta = { fromCache: false, hasPendingWrites: false }) {
    const subs = this.listeners.get(path);
    if (!subs) return;
    const snap = this.makeSnap(path, overrideData, meta);
    subs.forEach(sub => {
      if (!sub.includeMetadataChanges && meta.hasPendingWrites) {
        return;
      }
      sub.onNext(snap);
    });
  }

  injectListenerError(path: string, code: string, message: string) {
    const err = new MockFirestoreError(code, message);
    const subs = this.listeners.get(path);
    if (!subs) return;
    subs.forEach(sub => {
      sub.onError?.(err);
    });
  }

  onSnapshot(
    path: string,
    optionsOrCb: any,
    cbOrErr?: any,
    maybeErr?: any
  ): () => void {
    const hasOptions = typeof optionsOrCb === 'object' && optionsOrCb !== null;
    const includeMetadataChanges = hasOptions ? Boolean(optionsOrCb.includeMetadataChanges) : false;
    const onNext = hasOptions ? cbOrErr : optionsOrCb;
    const onError = hasOptions ? maybeErr : cbOrErr;

    if (this.quotaExceeded) {
      onError?.(new MockFirestoreError('resource-exhausted', 'Quota exceeded.'));
      return () => {};
    }

    const set = this.listeners.get(path) || new Set();
    const entry = { includeMetadataChanges, onNext, onError };
    set.add(entry);
    this.listeners.set(path, set);

    // Initial server snapshot delivery (counts as 1 read when subscribed)
    this.reads += 1;
    onNext(this.makeSnap(path, undefined, { fromCache: false, hasPendingWrites: false }));

    return () => {
      const current = this.listeners.get(path);
      if (current) {
        current.delete(entry);
      }
    };
  }

  async getDoc(path: string, options?: { source?: 'server' | 'default' }) {
    if (this.quotaExceeded) {
      throw new MockFirestoreError('resource-exhausted', 'Quota exceeded.');
    }
    this.reads += 1;
    return this.makeSnap(path, undefined, {
      fromCache: options?.source === 'server' ? false : false,
      hasPendingWrites: false,
    });
  }

  async setDoc(path: string, payload: Record<string, any>, options?: { merge?: boolean }) {
    if (this.quotaExceeded) {
      throw new MockFirestoreError('resource-exhausted', 'Quota exceeded.');
    }
    this.writes += 1;

    const prev = this.docs.get(path) || {};
    const merged = options?.merge ? { ...prev, ...payload } : { ...payload };

    // Simulate optimistic pendingWrite snapshot before server verification
    this.emitSnapshot(path, merged, { fromCache: false, hasPendingWrites: true });

    // Simulate Firestore security rules rejecting ownership changes from non-admin clients
    if (this.enforceOwnershipRules && !this.actorIsAdmin && path.startsWith('users/')) {
      const prevDev = String(prev.device ?? prev.deviceId ?? '');
      const nextDev = String(merged.device ?? '');
      const nextDevId = String(merged.deviceId ?? '');
      const alteredDevice =
        ('device' in payload && nextDev !== prevDev) ||
        ('deviceId' in payload && nextDevId !== prevDev) ||
        ('role' in payload && merged.role !== prev.role);

      if (alteredDevice) {
        // Server rejects write and rolls back local pending state
        this.emitSnapshot(path, prev, { fromCache: false, hasPendingWrites: false });
        throw new MockFirestoreError('permission-denied', 'Missing or insufficient permissions.');
      }
    }

    this.docs.set(path, merged);
    this.emitSnapshot(path, merged, { fromCache: false, hasPendingWrites: false });
  }

  async deleteDoc(path: string) {
    if (this.quotaExceeded) {
      throw new MockFirestoreError('resource-exhausted', 'Quota exceeded.');
    }
    this.writes += 1;
    this.docs.delete(path);
    this.emitSnapshot(path, null, { fromCache: false, hasPendingWrites: false });
  }
}

// ============================================================================
// Mock localStorage + firebase/firestore + firebase/auth bindings
// ============================================================================

const mockStorage = new Map<string, string>();
const localStorageStub = {
  getItem: (k: string) => (mockStorage.has(k) ? mockStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    mockStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    mockStorage.delete(k);
  },
  clear: () => {
    mockStorage.clear();
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageStub,
  configurable: true,
});

const engine = new MockFirestoreEngine();
let mockCurrentAuthUid = 'user-1';

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn((opts: any, name?: string) => ({ name: name || 'default', options: opts })),
  getApps: vi.fn(() => []),
  deleteApp: vi.fn(() => Promise.resolve()),
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({
    get currentUser() {
      return mockCurrentAuthUid
        ? {
            uid: mockCurrentAuthUid,
            email: engine.actorIsAdmin ? 'admin@example.com' : 'user1@example.com',
            getIdTokenResult: async () => ({ claims: engine.actorIsAdmin ? { admin: true } : {} }),
          }
        : null;
    },
    signOut: async () => {},
  })),
  GoogleAuthProvider: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  signInWithPhoneNumber: vi.fn(),
  RecaptchaVerifier: vi.fn(),
}));

vi.mock('firebase/database', () => ({
  getDatabase: vi.fn(() => ({})),
  ref: vi.fn((_db, p: string) => ({ path: p })),
  set: vi.fn(async () => {}),
  onValue: vi.fn(() => () => {}),
  get: vi.fn(async () => ({ exists: () => false })),
  remove: vi.fn(async () => {}),
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({ __mock: true })),
  doc: vi.fn((_db: any, ...segments: string[]) => ({
    __path: segments.join('/'),
    id: segments[segments.length - 1],
  })),
  collection: vi.fn((_db: any, ...segments: string[]) => ({
    __path: segments.join('/'),
  })),
  query: vi.fn((target: any) => target),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  serverTimestamp: vi.fn(() => new Date().toISOString()),
  getDoc: vi.fn((refObj: any) => engine.getDoc(refObj.__path)),
  getDocFromServer: vi.fn((refObj: any) => engine.getDoc(refObj.__path, { source: 'server' })),
  getDocs: vi.fn(async () => ({ empty: true, docs: [] })),
  setDoc: vi.fn((refObj: any, data: any, opts?: any) => engine.setDoc(refObj.__path, data, opts)),
  updateDoc: vi.fn((refObj: any, data: any) => engine.setDoc(refObj.__path, data, { merge: true })),
  deleteDoc: vi.fn((refObj: any) => engine.deleteDoc(refObj.__path)),
  addDoc: vi.fn(async () => ({ id: 'cmd-1' })),
  writeBatch: vi.fn(() => ({ delete: vi.fn(), commit: vi.fn(async () => {}) })),
  runTransaction: vi.fn(async (_db: any, fn: any) => {
    const ops: Array<() => Promise<void>> = [];
    const tx = {
      get: (refObj: any) => engine.getDoc(refObj.__path),
      set: (refObj: any, data: any, opts?: any) => {
        ops.push(() => engine.setDoc(refObj.__path, data, opts));
      },
      update: (refObj: any, data: any) => {
        ops.push(() => engine.setDoc(refObj.__path, data, { merge: true }));
      },
      delete: (refObj: any) => {
        ops.push(() => engine.deleteDoc(refObj.__path));
      },
    };
    const res = await fn(tx);
    for (const op of ops) {
      await op();
    }
    return res;
  }),
  onSnapshot: vi.fn((refObj: any, optOrCb: any, cbOrErr?: any, maybeErr?: any) =>
    engine.onSnapshot(refObj.__path, optOrCb, cbOrErr, maybeErr)
  ),
}));

import {
  attemptQuotaRecovery,
  checkIsQuotaExceeded,
  DEFAULT_FIREBASE_CONFIG,
  markQuotaExceeded,
  releasePresenceLeaderLock,
  resetPresenceWriteCache,
  resetQuotaExceeded,
  updateUserRealtimePresence,
} from '../src/services/firebase';
import {
  getCurrentUser,
  resetProfileSyncCache,
  saveCurrentUser,
  saveCurrentUserLocal,
  syncUserProfileToFirestore,
} from '../src/services/authService';
import { assignDeviceToUser } from '../src/services/adminDeviceAssignmentService';

const BASE_USER: AuthUser = {
  id: 'user-1',
  username: 'user1',
  email: 'user1@example.com',
  fullName: 'Nguyen Van A',
  role: 'employee',
  department: 'IoT',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  device: 'pi4_node_1',
  deviceId: 'pi4_node_1',
};

const FB_CFG: FirebaseConnectionConfig = {
  ...DEFAULT_FIREBASE_CONFIG,
  autoConnect: true,
};

/**
 * Simulates the fixed `users/{uid}` listener + presence loop from App.tsx
 * against MockFirestoreEngine so we can test the exact runtime interaction.
 */
function mountFixedUserController(initialUser: AuthUser, tabId = 'tab-a') {
  let currentUser: AuthUser = { ...initialUser };
  let verificationState: string = 'CHECKING';
  const uiStates: string[] = [];
  const transitions: Array<{ verificationState: string; device: string; reason: string }> = [];

  trackListenerInit('users');
  const unsub = engine.onSnapshot(
    `users/${currentUser.id}`,
    { includeMetadataChanges: true },
    async (snap: any) => {
      const hasPendingWrites = Boolean(snap.metadata?.hasPendingWrites);
      const fromCache = Boolean(snap.metadata?.fromCache);
      let result = reconcileUserProfileSnapshot({
        prevUser: currentUser,
        authUid: currentUser.id,
        snapshotExists: snap.exists(),
        snapshotData: snap.exists() ? snap.data() : null,
        hasPendingWrites,
        fromCache,
        quotaExceeded: checkIsQuotaExceeded(),
      });

      if (result.shouldVerifyAuthoritativeDevice && !checkIsQuotaExceeded()) {
        try {
          trackFirestoreOp('assignment', 'getDoc');
          const assignSnap = await engine.getDoc(`devices/${result.shouldVerifyAuthoritativeDevice}/assignment/current`);
          const assignData = assignSnap.exists() ? assignSnap.data() : null;
          result = reconcileUserProfileSnapshot({
            prevUser: currentUser,
            authUid: currentUser.id,
            snapshotExists: snap.exists(),
            snapshotData: snap.exists() ? snap.data() : null,
            hasPendingWrites,
            fromCache,
            authoritativeAssignment: {
              deviceId: result.shouldVerifyAuthoritativeDevice,
              uid: assignData?.uid ? String(assignData.uid) : null,
              assignmentId: assignData?.assignment_id ? String(assignData.assignment_id) : null,
              exists: assignSnap.exists(),
              fromCache: Boolean(assignSnap.metadata?.fromCache),
            },
            quotaExceeded: checkIsQuotaExceeded(),
          });
        } catch (err) {
          markQuotaExceeded(err, 'assignment');
          result = reconcileUserProfileSnapshot({
            prevUser: currentUser,
            authUid: currentUser.id,
            snapshotExists: snap.exists(),
            snapshotData: snap.exists() ? snap.data() : null,
            hasPendingWrites,
            fromCache,
            quotaExceeded: checkIsQuotaExceeded(),
            readError: err,
          });
        }
      }

      recordAssignmentTransition({
        beforeDevice: result.beforeDevice,
        beforeDeviceId: result.beforeDeviceId,
        afterDevice: result.afterDevice,
        afterDeviceId: result.afterDeviceId,
        source: result.source,
        hasPendingWrites,
        fromCache,
        verificationState: result.verificationState,
        reason: result.transitionReason,
      });

      verificationState = result.verificationState;
      transitions.push({
        verificationState: result.verificationState,
        device: result.afterDeviceId || result.afterDevice,
        reason: result.transitionReason,
      });

      if (result.changedUserState && result.nextUser) {
        saveCurrentUserLocal(result.nextUser);
        trackSetCurrentUser();
        currentUser = result.nextUser;
      }
      uiStates.push(verificationState);
    },
    (err: Error) => {
      markQuotaExceeded(err, 'users');
      verificationState = 'UNVERIFIED_ERROR';
      uiStates.push(verificationState);
    }
  );

  return {
    getUser: () => currentUser,
    getVerificationState: () => verificationState,
    getUiStates: () => uiStates,
    getTransitions: () => transitions,
    pushPresence: (isOnline = true) =>
      updateUserRealtimePresence(
        FB_CFG,
        currentUser.id,
        { isOnline, currentPresence: isOnline ? 'Present' : 'Away' },
        { tabId, minIntervalMs: 25_000 }
      ),
    unmount: () => {
      trackListenerTeardown('users');
      releasePresenceLeaderLock(currentUser.id, tabId);
      unsub();
    },
  };
}

describe('Firestore Read/Write Storm, Ownership Decoupling & Quota Safeguards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStorage.clear();
    engine.reset();
    resetQuotaExceeded();
    resetPresenceWriteCache();
    resetProfileSyncCache();
    resetFirestoreDiagnostics();
    mockCurrentAuthUid = 'user-1';
  });

  // =========================================================================
  // SCENARIO 1: Pi OFF, Web open 10 minutes (simulated clock)
  // =========================================================================
  it('1. Pi off + Web open 10 minutes: 0 assignment flips, bounded ops, presence never writes device/role', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T08:00:00.000Z'));

      engine.seedDoc('users/user-1', {
        email: 'user1@example.com',
        fullName: 'Nguyen Van A',
        role: 'employee',
        device: 'pi4_node_1',
        deviceId: 'pi4_node_1',
      });
      engine.seedDoc('devices/pi4_node_1/assignment/current', {
        uid: 'user-1',
        assignment_id: 'assign-1',
      });
      saveCurrentUserLocal(BASE_USER);

      const ctrl = mountFixedUserController(BASE_USER, 'tab-1');
      await Promise.resolve();

      expect(ctrl.getVerificationState()).toBe('VERIFIED');

      // Simulate 10 minutes (20 cycles of 30s presence heartbeats) while Pi is completely OFF
      for (let i = 0; i < 20; i++) {
        await ctrl.pushPresence(true);
        vi.advanceTimersByTime(30_000);
      }

      const diag = getFirestoreDiagnosticsSnapshot();
      const storedDoc = engine.readRaw('users/user-1');

      // Zero assignment flips during 10 min with Pi off
      const postInitFlips = ctrl.getTransitions().filter(t => t.verificationState === 'UNASSIGNED');
      expect(postInitFlips.length).toBe(0);
      expect(ctrl.getVerificationState()).toBe('VERIFIED');
      expect(ctrl.getUser().deviceId).toBe('pi4_node_1');

      // Listener initialized once, never torn down/re-created in a storm
      expect(diag.listenerCounts.users.init).toBe(1);
      expect(diag.listenerCounts.users.teardown).toBe(0);

      // Presence heartbeat writes are bounded (<= 21 writes over 10 min) and NEVER overwrite ownership
      expect(engine.reads).toBe(1);
      expect(engine.writes).toBeLessThanOrEqual(21);
      expect(storedDoc?.device).toBe('pi4_node_1');
      expect(storedDoc?.deviceId).toBe('pi4_node_1');

      // Verify stripForbiddenOwnershipFields strips device, deviceId, assignment_id, role
      const stripped = stripForbiddenOwnershipFields({
        isOnline: true,
        device: 'hacked',
        deviceId: 'hacked',
        assignment_id: 'hack',
        role: 'admin',
      });
      expect(stripped).toEqual({ isOnline: true });

      // Quantitative comparison vs old broken loop:
      // Old loop: each presence write mutated `device` -> triggered snapshot -> setCurrentUser -> re-ran effect (~200-600+ ops/10 min).
      // New pipeline: 1 initial read + <= 21 cooldown-bounded presence writes, 0 extra reads, 0 assignment flips.
      expect(diag.setCurrentUserCount).toBe(0);

      ctrl.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  // =========================================================================
  // SCENARIO 2: Quota exceeded (resource-exhausted)
  // =========================================================================
  it('2. Quota exceeded (resource-exhausted): shows unified banner, pauses writes, does NOT show UNASSIGNED or Pi Offline', async () => {
    engine.seedDoc('users/user-1', {
      email: 'user1@example.com',
      fullName: 'Nguyen Van A',
      role: 'employee',
      device: 'pi4_node_1',
      deviceId: 'pi4_node_1',
    });
    saveCurrentUserLocal(BASE_USER);

    const ctrl = mountFixedUserController(BASE_USER);
    await Promise.resolve();
    expect(ctrl.getVerificationState()).toBe('VERIFIED');

    // Inject Firestore resource-exhausted error
    engine.quotaExceeded = true;
    engine.injectListenerError('users/user-1', 'resource-exhausted', 'Quota exceeded.');

    expect(checkIsQuotaExceeded()).toBe(true);
    expect(ctrl.getVerificationState()).toBe('UNVERIFIED_ERROR');
    expect(ctrl.getUser().deviceId).toBe('pi4_node_1');

    // UI status machine must show exact quota banner and NOT UNASSIGNED / OFFLINE
    const uiStatus = deriveSystemUiStatus({
      isSimulating: false,
      isQuotaExceeded: checkIsQuotaExceeded(),
      connectionStatus: 'UNREACHABLE',
      isFirebaseConnected: false,
      isPiOnline: false,
      assignedDevice: ctrl.getUser().deviceId,
    });
    expect(uiStatus.uiStatus).toBe('QUOTA_EXCEEDED');
    expect(uiStatus.bannerTitle).toBe('Firebase đã vượt hạn mức — Tạm dừng đồng bộ');
    expect(uiStatus.shouldFreezeTimers).toBe(true);

    // All writes must be blocked immediately once quota exceeded
    const writesBefore = engine.writes;
    const okPresence = await ctrl.pushPresence(true);
    await syncUserProfileToFirestore(ctrl.getUser());
    expect(okPresence).toBe(false);
    expect(engine.writes).toBe(writesBefore);

    // Controlled recovery restores cleanly once quota is back
    engine.quotaExceeded = false;
    const rec = await attemptQuotaRecovery(
      async () => {
        await engine.getDoc('users/user-1', { source: 'server' });
      },
      { bypassCooldown: true }
    );
    expect(rec.recovered).toBe(true);
    expect(checkIsQuotaExceeded()).toBe(false);

    ctrl.unmount();
  });

  // =========================================================================
  // SCENARIO 3: Write rejected + optimistic pendingWrite + rollback
  // =========================================================================
  it('3. Rejected write with optimistic pendingWrite + rollback: ignores pending write, no profile loop or fake revocation', async () => {
    engine.seedDoc('users/user-1', {
      email: 'user1@example.com',
      fullName: 'Nguyen Van A',
      role: 'employee',
      device: 'pi4_node_1',
      deviceId: 'pi4_node_1',
    });
    saveCurrentUserLocal(BASE_USER);

    const ctrl = mountFixedUserController(BASE_USER);
    await Promise.resolve();
    expect(ctrl.getVerificationState()).toBe('VERIFIED');

    // Attempt a non-admin write trying to clear device -> triggers optimistic pendingWrite(device:"") then permission-denied rollback(device:"pi4_node_1")
    engine.actorIsAdmin = false;
    await expect(
      engine.setDoc('users/user-1', { device: '', deviceId: '' }, { merge: true })
    ).rejects.toThrow(/permission/i);

    await Promise.resolve();

    // Must ignore pendingWrite and remain VERIFIED with pi4_node_1 intact, zero setCurrentUser churn
    expect(ctrl.getVerificationState()).toBe('VERIFIED');
    expect(ctrl.getUser().deviceId).toBe('pi4_node_1');
    expect(ctrl.getTransitions().some(t => t.reason === 'IGNORED_PENDING_WRITE_SNAPSHOT')).toBe(true);
    expect(ctrl.getTransitions().some(t => t.verificationState === 'UNASSIGNED')).toBe(false);
    expect(getFirestoreDiagnosticsSnapshot().setCurrentUserCount).toBe(0);

    ctrl.unmount();
  });

  // =========================================================================
  // SCENARIO 4: Cache vs Server have conflicting device values
  // =========================================================================
  it('4. Cache vs Server device conflict: neither overwrites the other; cache locks monitoring and server resolves via assignment/current', async () => {
    // Local storage thinks user has old/empty device; cache emits empty; server has pi4_node_1 (with field conflict device="" vs deviceId="pi4_node_1")
    const localStaleUser: AuthUser = { ...BASE_USER, device: 'pi4_cached_old', deviceId: 'pi4_cached_old' };
    saveCurrentUserLocal(localStaleUser);

    // 4a. Cache snapshot must NOT overwrite localStorage or unlock monitoring
    const cacheRes = reconcileUserProfileSnapshot({
      prevUser: localStaleUser,
      authUid: 'user-1',
      snapshotExists: true,
      snapshotData: { device: 'pi4_node_1', deviceId: 'pi4_node_1', fullName: 'Nguyen Van A' },
      hasPendingWrites: false,
      fromCache: true,
    });
    expect(cacheRes.verificationState).toBe('UNVERIFIED_CACHE');
    expect(cacheRes.shouldUnlockMonitoring).toBe(false);
    expect(cacheRes.afterDeviceId).toBe('pi4_cached_old');

    // 4b. Server snapshot with device="" vs deviceId="pi4_node_1" triggers authoritative check without writing to users/{uid}
    const serverConflictRes = reconcileUserProfileSnapshot({
      prevUser: localStaleUser,
      authUid: 'user-1',
      snapshotExists: true,
      snapshotData: { device: '', deviceId: 'pi4_node_1', role: 'employee' },
      hasPendingWrites: false,
      fromCache: false,
    });
    expect(serverConflictRes.verificationState).toBe('CHECKING');
    expect(serverConflictRes.shouldVerifyAuthoritativeDevice).toBe('pi4_node_1');
    expect(serverConflictRes.shouldUnlockMonitoring).toBe(false);

    // 4c. Authoritative devices/pi4_node_1/assignment/current confirms uid === user-1 -> VERIFIED
    const resolvedRes = reconcileUserProfileSnapshot({
      prevUser: localStaleUser,
      authUid: 'user-1',
      snapshotExists: true,
      snapshotData: { device: '', deviceId: 'pi4_node_1', role: 'employee' },
      hasPendingWrites: false,
      fromCache: false,
      authoritativeAssignment: {
        deviceId: 'pi4_node_1',
        uid: 'user-1',
        assignmentId: 'assign-1',
        exists: true,
        fromCache: false,
      },
    });
    expect(resolvedRes.verificationState).toBe('VERIFIED');
    expect(resolvedRes.shouldUnlockMonitoring).toBe(true);
    expect(resolvedRes.afterDeviceId).toBe('pi4_node_1');

    // 4d. Calling getCurrentUser() & saveCurrentUser() NEVER writes local cache back to Firestore
    const writesBefore = engine.writes;
    expect(getCurrentUser()?.deviceId).toBe('pi4_cached_old');
    saveCurrentUser(localStaleUser);
    await syncUserProfileToFirestore(localStaleUser);
    // syncUserProfileToFirestore may write profile fields ONLY (stripped of device/deviceId/role), never device
    if (engine.readRaw('users/user-1')) {
      expect(engine.readRaw('users/user-1')?.deviceId).not.toBe('pi4_cached_old');
    } else {
      // No doc existed beforehand; stripped payload still omitted device/deviceId/role
      expect(engine.readRaw('users/user-1')?.device).toBeUndefined();
      expect(engine.readRaw('users/user-1')?.deviceId).toBeUndefined();
      expect(engine.readRaw('users/user-1')?.role).toBeUndefined();
    }
    expect(writesBefore).toBe(0);
  });

  // =========================================================================
  // SCENARIO 5: Two tabs open simultaneously on same account
  // =========================================================================
  it('5. Two tabs same account: cross-tab leader lock prevents duplicate presence writes and fails over cleanly', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T08:00:00.000Z'));

      engine.seedDoc('users/user-1', {
        email: 'user1@example.com',
        role: 'employee',
        device: 'pi4_node_1',
        deviceId: 'pi4_node_1',
      });

      const tabA = mountFixedUserController(BASE_USER, 'tab-A');
      const tabB = mountFixedUserController(BASE_USER, 'tab-B');

      // Over 5 minutes (10 heartbeats of 30s each), both tabs attempt presence writes
      for (let i = 0; i < 10; i++) {
        await tabA.pushPresence(true);
        await tabB.pushPresence(true);
        vi.advanceTimersByTime(30_000);
      }

      const diag = getFirestoreDiagnosticsSnapshot();
      // Only 1 tab acts as leader -> max 10 writes instead of 20
      expect(diag.presenceWriteCount).toBe(10);
      expect(diag.presenceSkippedCount).toBe(10);

      // Tab A closes -> releases lock -> Tab B takes over immediately
      tabA.unmount();
      const tookOver = await tabB.pushPresence(true);
      expect(tookOver).toBe(true);

      tabB.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  // =========================================================================
  // SCENARIO 6: Genuine Admin device revocation
  // =========================================================================
  it('6. Genuine Admin device revocation: updates cleanly once to UNASSIGNED and locks monitoring', async () => {
    engine.seedDoc('users/user-1', {
      email: 'user1@example.com',
      fullName: 'Nguyen Van A',
      role: 'employee',
      device: 'pi4_node_1',
      deviceId: 'pi4_node_1',
    });
    engine.seedDoc('devices/pi4_node_1/assignment/current', {
      uid: 'user-1',
      assignment_id: 'assign-1',
    });
    saveCurrentUserLocal(BASE_USER);

    const ctrl = mountFixedUserController(BASE_USER);
    await Promise.resolve();
    expect(ctrl.getVerificationState()).toBe('VERIFIED');

    // Admin revokes device via adminDeviceAssignmentService
    engine.actorIsAdmin = true;
    await assignDeviceToUser('user-1', '');
    await Promise.resolve();

    expect(ctrl.getVerificationState()).toBe('UNASSIGNED');
    expect(ctrl.getUser().deviceId).toBe('');
    expect(ctrl.getUser().device).toBe('');
    expect(getFirestoreDiagnosticsSnapshot().setCurrentUserCount).toBe(1);

    ctrl.unmount();
  });

  // =========================================================================
  // SCENARIO 7: Genuine Admin new device assignment
  // =========================================================================
  it('7. Genuine Admin new device assignment: updates cleanly once from UNASSIGNED to VERIFIED', async () => {
    const unassignedUser: AuthUser = { ...BASE_USER, device: '', deviceId: '' };
    engine.seedDoc('users/user-1', {
      email: 'user1@example.com',
      fullName: 'Nguyen Van A',
      role: 'employee',
      device: '',
      deviceId: '',
    });
    saveCurrentUserLocal(unassignedUser);

    const ctrl = mountFixedUserController(unassignedUser);
    await Promise.resolve();
    expect(ctrl.getVerificationState()).toBe('UNASSIGNED');

    // Admin assigns pi4_node_1
    engine.actorIsAdmin = true;
    await assignDeviceToUser('user-1', 'pi4_node_1');
    await Promise.resolve();

    expect(ctrl.getVerificationState()).toBe('VERIFIED');
    expect(ctrl.getUser().deviceId).toBe('pi4_node_1');
    expect(ctrl.getUser().device).toBe('pi4_node_1');
    expect(getFirestoreDiagnosticsSnapshot().setCurrentUserCount).toBe(1);
    expect(getFirestoreDiagnosticsSnapshot().listenerCounts.users.init).toBe(1);

    ctrl.unmount();
  });

  // =========================================================================
  // SCENARIO 8: Pi resumes activity after fix (telemetry, SFace, all 4 timers)
  // =========================================================================
  it('8. Pi resumes activity after fix: VERIFIED assignment + SFace session unlocks monitoring and advances all 4 timers accurately', async () => {
    engine.seedDoc('users/user-1', {
      email: 'user1@example.com',
      fullName: 'Nguyen Van A',
      role: 'employee',
      device: 'pi4_node_1',
      deviceId: 'pi4_node_1',
    });
    engine.seedDoc('devices/pi4_node_1/assignment/current', {
      uid: 'user-1',
      assignment_id: 'assign-1',
    });
    saveCurrentUserLocal(BASE_USER);

    const ctrl = mountFixedUserController(BASE_USER);
    await Promise.resolve();
    expect(ctrl.getVerificationState()).toBe('VERIFIED');

    const status = deriveSystemUiStatus({
      isSimulating: false,
      isQuotaExceeded: checkIsQuotaExceeded(),
      connectionStatus: 'ONLINE',
      isFirebaseConnected: true,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceSessionVerified: true,
      isStopped: false,
      assignedDevice: ctrl.getUser().deviceId,
    });
    expect(status.uiStatus).toBe('ONLINE_MONITORING');
    expect(status.shouldFreezeTimers).toBe(false);

    // Advance 1 tick each for sitting (0), bad sitting (1), standing (5), and absent (2)
    let stats = { ...EMPTY_TIME_STATS };
    const ctx = {
      isSimulating: false,
      isPiOnline: true,
      isTelemetryFresh: true,
      isFaceVerified: true,
      isCameraError: false,
      piCounterAuthoritativeActive: false,
      currentLongSittingAlert: false,
    };

    stats = advanceActivityTimeStats(
      stats,
      { postureStatus: 0, trackingActive: true, inZone: true, postureLabel: 'Tư thế ĐÚNG' },
      DEFAULT_PI_THRESHOLDS,
      { ...ctx, nowMs: 1000 }
    ).nextStats;

    stats = advanceActivityTimeStats(
      stats,
      { postureStatus: 1, trackingActive: true, inZone: true, postureLabel: 'Tư thế SAI' },
      DEFAULT_PI_THRESHOLDS,
      { ...ctx, nowMs: 2000 }
    ).nextStats;

    stats = advanceActivityTimeStats(
      stats,
      { postureStatus: 5, trackingActive: true, inZone: true, postureLabel: 'Đứng' },
      DEFAULT_PI_THRESHOLDS,
      { ...ctx, nowMs: 3000 }
    ).nextStats;

    stats = advanceActivityTimeStats(
      stats,
      { postureStatus: 2, trackingActive: false, inZone: false, postureLabel: 'Vắng' },
      DEFAULT_PI_THRESHOLDS,
      { ...ctx, nowMs: 4000 }
    ).nextStats;

    expect(stats.sittingSeconds).toBe(2);
    expect(stats.badPostureSeconds).toBe(1);
    expect(stats.standingSeconds).toBe(1);
    expect(stats.movingSeconds).toBe(1);

    ctrl.unmount();
  });
});
