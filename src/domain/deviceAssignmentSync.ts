import type { AssignmentVerificationState, AuthUser, MutationSource } from '../types';

export const FORBIDDEN_PRESENCE_AND_PROFILE_FIELDS = [
  'device',
  'deviceId',
  'assignment_id',
  'assignmentId',
  'role',
  'isAdmin',
  'uid',
  'id',
  'email',
  'createdAt',
] as const;

export function stripForbiddenOwnershipFields<T extends Record<string, any>>(payload: T): Record<string, any> {
  const forbidden = new Set<string>(FORBIDDEN_PRESENCE_AND_PROFILE_FIELDS);
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (v !== undefined && !forbidden.has(k)) {
      clean[k] = v;
    }
  }
  return clean;
}

export function resolveSnapshotMutationSource(metadata?: {
  hasPendingWrites?: boolean;
  fromCache?: boolean;
}): MutationSource {
  if (metadata?.hasPendingWrites) return 'PENDING_WRITE';
  if (metadata?.fromCache) return 'CACHE';
  return 'SERVER';
}

export interface AuthoritativeAssignmentRecord {
  deviceId: string;
  uid: string | null;
  assignmentId?: string | null;
  exists: boolean;
  fromCache?: boolean;
}

export interface ReconcileUserProfileInput {
  prevUser: AuthUser | null;
  authUid: string;
  snapshotExists: boolean;
  snapshotData: Record<string, any> | null;
  hasPendingWrites: boolean;
  fromCache: boolean;
  authoritativeAssignment?: AuthoritativeAssignmentRecord | null;
  quotaExceeded?: boolean;
  readError?: unknown;
}

export interface ReconcileUserProfileResult {
  nextUser: AuthUser | null;
  verificationState: AssignmentVerificationState;
  source: MutationSource;
  shouldVerifyAuthoritativeDevice: string | null;
  transitionReason: string;
  changedUserState: boolean;
  shouldUnlockMonitoring: boolean;
  beforeDevice: string;
  beforeDeviceId: string;
  afterDevice: string;
  afterDeviceId: string;
}

function cleanStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function buildUpdatedDisplayFields(prev: AuthUser, data: Record<string, any>): Partial<AuthUser> {
  const patch: Partial<AuthUser> = {};
  if (typeof data.fullName === 'string' && data.fullName.trim() && data.fullName.trim() !== prev.fullName) {
    patch.fullName = data.fullName.trim();
  }
  if (typeof data.department === 'string' && data.department !== prev.department) {
    patch.department = data.department;
  }
  if (typeof data.avatar === 'string' && data.avatar !== (prev.avatar || '')) {
    patch.avatar = data.avatar;
  }
  if (typeof data.phoneNumber === 'string' && data.phoneNumber !== (prev.phoneNumber || '')) {
    patch.phoneNumber = data.phoneNumber;
  }
  if (typeof data.healthNotes === 'string' && data.healthNotes !== (prev.healthNotes || '')) {
    patch.healthNotes = data.healthNotes;
  }
  if (Array.isArray(data.medicalConditions)) {
    const prevConds = JSON.stringify(prev.medicalConditions || []);
    const nextConds = JSON.stringify(data.medicalConditions);
    if (prevConds !== nextConds) {
      patch.medicalConditions = data.medicalConditions;
    }
  }
  if (data.age !== undefined && Number(data.age) > 0 && Number(data.age) !== prev.age) {
    patch.age = Number(data.age);
  }
  if (data.height !== undefined && Number(data.height) > 0 && Number(data.height) !== prev.height) {
    patch.height = Number(data.height);
  }
  if (data.weight !== undefined && Number(data.weight) > 0 && Number(data.weight) !== prev.weight) {
    patch.weight = Number(data.weight);
  }
  if (data.maxSittingHours !== undefined && Number(data.maxSittingHours) > 0 && Number(data.maxSittingHours) !== prev.maxSittingHours) {
    patch.maxSittingHours = Number(data.maxSittingHours);
  }
  if (data.gender === 'male' || data.gender === 'female' || data.gender === 'other') {
    if (data.gender !== prev.gender) {
      patch.gender = data.gender;
    }
  }
  if (data.status === 'active' || data.status === 'suspended') {
    if (data.status !== prev.status) {
      patch.status = data.status;
    }
  }
  return patch;
}

export function reconcileUserProfileSnapshot(input: ReconcileUserProfileInput): ReconcileUserProfileResult {
  const { prevUser, authUid, snapshotExists, snapshotData, hasPendingWrites, fromCache, authoritativeAssignment, quotaExceeded, readError } = input;
  const beforeDevice = cleanStr(prevUser?.device);
  const beforeDeviceId = cleanStr(prevUser?.deviceId);

  if (quotaExceeded || readError) {
    return {
      nextUser: prevUser,
      verificationState: 'UNVERIFIED_ERROR',
      source: 'QUOTA_GUARD',
      shouldVerifyAuthoritativeDevice: null,
      transitionReason: quotaExceeded ? 'QUOTA_EXCEEDED_PRESERVE_ASSIGNMENT' : 'FIRESTORE_READ_ERROR_PRESERVE_ASSIGNMENT',
      changedUserState: false,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: beforeDevice,
      afterDeviceId: beforeDeviceId,
    };
  }

  if (!prevUser || !authUid || prevUser.id !== authUid) {
    return {
      nextUser: prevUser,
      verificationState: 'UNVERIFIED_ERROR',
      source: resolveSnapshotMutationSource({ hasPendingWrites, fromCache }),
      shouldVerifyAuthoritativeDevice: null,
      transitionReason: 'NO_ACTIVE_MATCHING_USER',
      changedUserState: false,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: beforeDevice,
      afterDeviceId: beforeDeviceId,
    };
  }

  // Rule B: NEVER treat snapshots with hasPendingWrites as basis to assign/revoke device
  if (hasPendingWrites) {
    return {
      nextUser: prevUser,
      verificationState: beforeDeviceId || beforeDevice ? 'UNVERIFIED_CACHE' : 'CHECKING',
      source: 'PENDING_WRITE',
      shouldVerifyAuthoritativeDevice: null,
      transitionReason: 'IGNORED_PENDING_WRITE_SNAPSHOT',
      changedUserState: false,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: beforeDevice,
      afterDeviceId: beforeDeviceId,
    };
  }

  const source: MutationSource = fromCache ? 'CACHE' : 'SERVER';

  if (!snapshotExists || !snapshotData) {
    if (fromCache) {
      // Cache miss must NEVER revoke an existing assignment or mark UNASSIGNED
      return {
        nextUser: prevUser,
        verificationState: 'UNVERIFIED_CACHE',
        source: 'CACHE',
        shouldVerifyAuthoritativeDevice: null,
        transitionReason: 'CACHE_DOC_MISSING_WAIT_SERVER',
        changedUserState: false,
        shouldUnlockMonitoring: false,
        beforeDevice,
        beforeDeviceId,
        afterDevice: beforeDevice,
        afterDeviceId: beforeDeviceId,
      };
    }

    const hadDevice = Boolean(beforeDevice || beforeDeviceId);
    const nextUser = hadDevice ? { ...prevUser, device: '', deviceId: '' } : prevUser;
    return {
      nextUser,
      verificationState: 'UNASSIGNED',
      source: 'SERVER',
      shouldVerifyAuthoritativeDevice: null,
      transitionReason: 'SERVER_DOC_MISSING_UNASSIGNED',
      changedUserState: hadDevice,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: '',
      afterDeviceId: '',
    };
  }

  const rawDevice = cleanStr(snapshotData.device);
  const rawDeviceId = cleanStr(snapshotData.deviceId);
  const hasFieldConflict = rawDevice !== rawDeviceId;
  const candidateDevice = rawDeviceId || rawDevice;

  // Rule B: Cached snapshot can update display metadata only, NEVER grant monitoring or overwrite verified assignment
  if (fromCache) {
    const displayPatch = buildUpdatedDisplayFields(prevUser, snapshotData);
    const hasDisplayChanges = Object.keys(displayPatch).length > 0;
    const nextUser = hasDisplayChanges ? { ...prevUser, ...displayPatch } : prevUser;
    return {
      nextUser,
      verificationState: 'UNVERIFIED_CACHE',
      source: 'CACHE',
      shouldVerifyAuthoritativeDevice: null,
      transitionReason:
        candidateDevice !== (beforeDeviceId || beforeDevice)
          ? 'CACHE_DEVICE_DIFFERS_NO_OVERWRITE_WAIT_SERVER'
          : 'CACHE_DISPLAY_ONLY_UNVERIFIED',
      changedUserState: hasDisplayChanges,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: cleanStr(nextUser.device),
      afterDeviceId: cleanStr(nextUser.deviceId),
    };
  }

  // Server-confirmed snapshot (!fromCache && !hasPendingWrites)
  let resolvedDevice = candidateDevice;
  let shouldVerifyAuthoritativeDevice: string | null = null;
  let reason = candidateDevice ? 'SERVER_PROFILE_VERIFIED' : 'SERVER_CONFIRMED_UNASSIGNED';

  if (hasFieldConflict && candidateDevice) {
    if (authoritativeAssignment && authoritativeAssignment.deviceId === candidateDevice) {
      if (authoritativeAssignment.exists && authoritativeAssignment.uid === authUid) {
        resolvedDevice = candidateDevice;
        reason = 'CONFLICT_RESOLVED_AUTHORITATIVE_ASSIGNMENT_VALID';
      } else if (!authoritativeAssignment.fromCache) {
        resolvedDevice = '';
        reason = 'CONFLICT_RESOLVED_AUTHORITATIVE_REVOKED_OR_OTHER_UID';
      }
    } else {
      shouldVerifyAuthoritativeDevice = candidateDevice;
      // Hold existing display device until authoritative assignment check returns, or keep candidate if none
      resolvedDevice = beforeDeviceId || beforeDevice || candidateDevice;
      reason = 'DEVICE_FIELD_CONFLICT_NEEDS_AUTHORITATIVE_CHECK';
    }
  } else if (authoritativeAssignment && candidateDevice && authoritativeAssignment.deviceId === candidateDevice && !authoritativeAssignment.fromCache) {
    if (!authoritativeAssignment.exists || authoritativeAssignment.uid !== authUid) {
      resolvedDevice = '';
      reason = 'SERVER_ASSIGNMENT_DOC_REVOKED';
    }
  }

  const displayPatch = buildUpdatedDisplayFields(prevUser, snapshotData);
  const serverRole =
    snapshotData.role === 'admin' || snapshotData.role === 'manager' || snapshotData.role === 'employee'
      ? snapshotData.role
      : prevUser.role;
  const roleChanged = serverRole !== prevUser.role;

  // Never downgrade/mutate device state while awaiting authoritative conflict resolution unless conflict is cleared
  const deviceChanged =
    !shouldVerifyAuthoritativeDevice &&
    (resolvedDevice !== beforeDevice || resolvedDevice !== beforeDeviceId);

  const hasChanges = deviceChanged || roleChanged || Object.keys(displayPatch).length > 0;
  const nextUser: AuthUser = hasChanges
    ? {
        ...prevUser,
        ...displayPatch,
        role: serverRole,
        device: deviceChanged ? resolvedDevice : prevUser.device,
        deviceId: deviceChanged ? resolvedDevice : prevUser.deviceId,
      }
    : prevUser;

  if (shouldVerifyAuthoritativeDevice) {
    return {
      nextUser,
      verificationState: 'CHECKING',
      source: 'SERVER',
      shouldVerifyAuthoritativeDevice,
      transitionReason: reason,
      changedUserState: hasChanges,
      shouldUnlockMonitoring: false,
      beforeDevice,
      beforeDeviceId,
      afterDevice: cleanStr(nextUser.device),
      afterDeviceId: cleanStr(nextUser.deviceId),
    };
  }

  const finalVerification: AssignmentVerificationState = resolvedDevice ? 'VERIFIED' : 'UNASSIGNED';

  return {
    nextUser,
    verificationState: finalVerification,
    source: 'SERVER',
    shouldVerifyAuthoritativeDevice: null,
    transitionReason: reason,
    changedUserState: hasChanges,
    shouldUnlockMonitoring: finalVerification === 'VERIFIED',
    beforeDevice,
    beforeDeviceId,
    afterDevice: cleanStr(nextUser.device),
    afterDeviceId: cleanStr(nextUser.deviceId),
  };
}
