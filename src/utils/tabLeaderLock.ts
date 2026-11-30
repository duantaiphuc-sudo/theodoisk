import type { TimeCalculations } from '../types';

export interface FallbackTimerBroadcastPayload {
  type: 'TIME_SYNC';
  senderTabId: string;
  uid: string;
  deviceId: string;
  dateKey: string;
  sessionKey: string;
  timeStats: TimeCalculations;
  longSittingAlert: boolean;
  updatedAtMs: number;
}

export interface TabLeaderCoordinator {
  tabId: string;
  isLeader(): boolean;
  broadcastTimeSync(payload: Omit<FallbackTimerBroadcastPayload, 'type' | 'senderTabId'>): void;
  destroy(): void;
}

const LEADER_LEASE_TTL_MS = 4500;
const LEADER_HEARTBEAT_MS = 1500;

function makeTabId(): string {
  return `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

/**
 * Coordinates multi-tab Web fallback timers for the same (uid, deviceId)
 * with zero extra Firestore writes.
 *
 * Strategy:
 * 1. Uses Web Locks API (`navigator.locks.request`) when available so exactly one tab
 *    holds the exclusive leader lock at any time and releases immediately on close/crash.
 * 2. Falls back to an atomic-best-effort localStorage lease when `navigator.locks` is missing.
 * 3. Uses `BroadcastChannel` (with `storage` event fallback) to mirror leader ticks into follower tabs.
 */
export function createFallbackTabCoordinator(params: {
  uid: string;
  deviceId: string;
  onLeadershipChange?: (isLeader: boolean) => void;
  onRemoteTimeSync?: (payload: FallbackTimerBroadcastPayload) => void;
}): TabLeaderCoordinator {
  const tabId = makeTabId();
  const { uid, deviceId, onLeadershipChange, onRemoteTimeSync } = params;
  const scopeKey = `${uid}__${deviceId}`;
  const lockName = `theodoisk_fallback_leader_v1_${scopeKey}`;
  const channelName = `theodoisk_fallback_bc_v1_${scopeKey}`;
  const leaseStorageKey = `theodoisk_fallback_lease_v1_${scopeKey}`;
  const syncStorageKey = `theodoisk_fallback_sync_v1_${scopeKey}`;

  let destroyed = false;
  let leader = false;
  let releaseLockResolve: (() => void) | null = null;
  let leaseTimer: ReturnType<typeof setInterval> | null = null;
  let channel: BroadcastChannel | null = null;

  const setLeader = (next: boolean) => {
    if (destroyed || leader === next) return;
    leader = next;
    onLeadershipChange?.(next);
  };

  if (typeof window === 'undefined' || !uid || !deviceId) {
    return {
      tabId,
      isLeader: () => true,
      broadcastTimeSync: () => {},
      destroy: () => {},
    };
  }

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(channelName);
      channel.onmessage = ev => {
        if (destroyed) return;
        const msg = ev?.data as FallbackTimerBroadcastPayload | undefined;
        if (
          msg &&
          msg.type === 'TIME_SYNC' &&
          msg.senderTabId !== tabId &&
          msg.uid === uid &&
          msg.deviceId === deviceId
        ) {
          onRemoteTimeSync?.(msg);
        }
      };
    }
  } catch {
    channel = null;
  }

  const handleStorageEvent = (ev: StorageEvent) => {
    if (destroyed || !ev.newValue || ev.key !== syncStorageKey) return;
    try {
      const msg = JSON.parse(ev.newValue) as FallbackTimerBroadcastPayload;
      if (
        msg &&
        msg.type === 'TIME_SYNC' &&
        msg.senderTabId !== tabId &&
        msg.uid === uid &&
        msg.deviceId === deviceId
      ) {
        onRemoteTimeSync?.(msg);
      }
    } catch {
      // Ignore malformed cross-tab payloads
    }
  };
  window.addEventListener('storage', handleStorageEvent);

  const hasWebLocks = typeof navigator !== 'undefined' && Boolean((navigator as any).locks?.request);
  if (hasWebLocks) {
    try {
      (navigator as any).locks
        .request(lockName, { mode: 'exclusive' }, () => {
          if (destroyed) return Promise.resolve();
          setLeader(true);
          return new Promise<void>(resolve => {
            releaseLockResolve = resolve;
          });
        })
        .catch(() => {
          if (!destroyed) setLeader(true);
        });
    } catch {
      setLeader(true);
    }
  } else {
    const tryLease = () => {
      if (destroyed) return;
      const now = Date.now();
      try {
        const raw = window.localStorage.getItem(leaseStorageKey);
        const parsed = raw ? JSON.parse(raw) : null;
        const holder = parsed?.tabId;
        const expiresAt = Number(parsed?.expiresAt || 0);
        if (!holder || holder === tabId || expiresAt <= now) {
          window.localStorage.setItem(
            leaseStorageKey,
            JSON.stringify({ tabId, expiresAt: now + LEADER_LEASE_TTL_MS })
          );
          setLeader(true);
        } else {
          setLeader(false);
        }
      } catch {
        setLeader(true);
      }
    };
    tryLease();
    leaseTimer = setInterval(tryLease, LEADER_HEARTBEAT_MS);
  }

  return {
    tabId,
    isLeader: () => leader,
    broadcastTimeSync: payload => {
      if (destroyed || !leader) return;
      const msg: FallbackTimerBroadcastPayload = {
        ...payload,
        type: 'TIME_SYNC',
        senderTabId: tabId,
      };
      try {
        channel?.postMessage(msg);
      } catch {
        // Fallback to localStorage storage event if BroadcastChannel fails
      }
      if (!channel) {
        try {
          window.localStorage.setItem(syncStorageKey, JSON.stringify(msg));
        } catch {
          // Ignore storage quota errors
        }
      }
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener('storage', handleStorageEvent);
      if (leaseTimer) {
        clearInterval(leaseTimer);
        leaseTimer = null;
      }
      if (releaseLockResolve) {
        releaseLockResolve();
        releaseLockResolve = null;
      }
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore
        }
        channel = null;
      }
      try {
        const raw = window.localStorage.getItem(leaseStorageKey);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed?.tabId === tabId) {
          window.localStorage.removeItem(leaseStorageKey);
        }
      } catch {
        // Ignore
      }
      leader = false;
    },
  };
}
