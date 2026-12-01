import { 
  getFirestore, 
  doc, 
  onSnapshot, 
  collection, 
  query, 
  orderBy, 
  limit 
} from 'firebase/firestore';
import { getDatabase, ref, onValue } from 'firebase/database';
import { getAuth } from 'firebase/auth';
import { FirebaseConnectionConfig, HealthTelemetry } from '../types';
import { initializeFirebaseApp, markQuotaExceeded, checkIsQuotaExceeded, getAppFirestore } from './firebase';
import {
  trackListenerInit,
  trackListenerTeardown,
} from './firestoreDiagnostics';
import {
  DEFAULT_PI_OFFLINE_TIMEOUT_SEC,
  extractPiHeartbeatMs,
  isPiStoppedSignal,
  normalizePiOfflineTimeoutSec,
  parsePiTimestampMs,
} from '../domain/piLiveness';

export const TELEMETRY_STALE_THRESHOLD_SECONDS = DEFAULT_PI_OFFLINE_TIMEOUT_SEC;

export function normalizeTelemetry(
  raw: any,
  sourceName: string,
  timeoutSec: number = TELEMETRY_STALE_THRESHOLD_SECONDS
): HealthTelemetry {
  const isStopped = isPiStoppedSignal(raw);
  let bpm = isStopped ? 0 : Number(raw.bpm || raw.heart_rate || raw.hr || 0);
  let spo2 = isStopped ? 0 : Number(raw.spo2 || raw.oxygen || raw.spO2 || 0);

  const rawLongSittingVal = raw.long_sitting_alert ?? raw.longSittingAlert;
  let longSittingAlert =
    !isStopped &&
    (typeof rawLongSittingVal === 'boolean'
      ? rawLongSittingVal
      : rawLongSittingVal === 'true' || rawLongSittingVal === 1 || rawLongSittingVal === '1');

  let postureStatus = isStopped ? -1 : 0;
  const rawStatusVal =
    raw.posture_status ??
    raw.postureStatus ??
    raw.currentPosture ??
    raw.current_posture ??
    raw.posture ??
    raw.status ??
    raw.Status ??
    raw.raw_pred ??
    raw.pred;

  const hasExplicitNumericStatus =
    rawStatusVal !== undefined &&
    rawStatusVal !== null &&
    rawStatusVal !== '' &&
    !isNaN(Number(rawStatusVal)) &&
    typeof rawStatusVal !== 'boolean';
  const explicitNumericStatus = hasExplicitNumericStatus ? Number(rawStatusVal) : null;

  if (isStopped || rawStatusVal === -1 || rawStatusVal === '-1') {
    postureStatus = -1;
  } else if (rawStatusVal !== undefined && rawStatusVal !== null) {
    if (typeof rawStatusVal === 'string') {
      const p = rawStatusVal.toLowerCase().trim();
      if (p.includes('chưa có') || p.includes('chua co') || p.includes('none') || p.includes('waiting') || p.includes('chờ') || p === '--') {
        postureStatus = -1;
      } else if (p.includes('sai lâu') || p.includes('long_incorrect')) {
        postureStatus = 3;
      } else if (p === '4' || p.includes('ngồi lâu') || p.includes('ngoi lau') || p.includes('long_sitting')) {
        postureStatus = 4;
        longSittingAlert = true;
      } else if (p.includes('sai') || p.includes('bad') || p.includes('incorrect') || p.includes('cui') || p.includes('gu') || p === '1') {
        postureStatus = 1;
      } else if (p.includes('vắng') || p.includes('vang') || p.includes('absent') || p.includes('away') || p === '2') {
        postureStatus = 2;
      } else if (p.includes('đứng') || p.includes('dung_day') || p.includes('stand') || p.includes('standing') || p === '5') {
        postureStatus = 5;
      } else if (p.includes('dung') || p.includes('đúng') || p.includes('correct') || p.includes('good') || p.includes('normal') || p === '0') {
        postureStatus = 0;
      } else {
        postureStatus = 0;
      }
    } else {
      postureStatus = Number(rawStatusVal);
      if (isNaN(postureStatus)) postureStatus = 0;
    }
  }

  if (postureStatus === 4 && !isStopped) {
    longSittingAlert = true;
  }

  const rawLabelStr = String(raw.posture_label || raw.postureLabel || raw.label || '').toLowerCase();
  const rawStatusName = String(raw.session_status || raw.sessionStatus || raw.status || raw.Status || '').toUpperCase();

  const isFaceAuthWaiting =
    !isStopped &&
    (rawStatusName === 'WAIT_LOGIN' ||
      rawLabelStr.includes('xác thực') ||
      rawLabelStr.includes('xac thuc') ||
      rawLabelStr.includes('chưa verified') ||
      rawLabelStr.includes('chua verified') ||
      rawLabelStr.includes('khuôn mặt') ||
      rawLabelStr.includes('wait_login'));

  const isExplicitCameraErrorText =
    !isStopped &&
    (rawStatusName === 'ERROR' ||
      rawLabelStr.includes('lỗi') ||
      rawLabelStr.includes('loi ') ||
      rawLabelStr.includes('error') ||
      rawLabelStr.includes('mất camera') ||
      rawLabelStr.includes('ngắt kết nối'));

  const isCameraError =
    isExplicitCameraErrorText ||
    (!isStopped &&
      rawStatusVal === -1 &&
      raw.tracking_active === false &&
      !isFaceAuthWaiting &&
      rawLabelStr !== '' &&
      rawLabelStr !== 'chưa có dữ liệu');

  if (isStopped || rawStatusVal === -1 || rawStatusVal === '-1' || isFaceAuthWaiting || isCameraError) {
    postureStatus = -1;
  } else if (rawStatusName === 'STAND' || rawLabelStr.includes('đứng') || rawLabelStr.includes('dung /') || rawLabelStr.includes('stand')) {
    postureStatus = 5;
  } else if (rawLabelStr.includes('ngoài vùng') || rawLabelStr.includes('ngoai vung')) {
    postureStatus = 2;
  } else if (rawLabelStr.includes('vắng') || rawLabelStr.includes('vang') || rawLabelStr.includes('absent')) {
    postureStatus = 2;
  } else if (explicitNumericStatus === 4) {
    // Legacy posture_status = 4 only; never coerce numeric 0/1/3/5 to 4
    postureStatus = 4;
    longSittingAlert = true;
  } else if (
    !hasExplicitNumericStatus &&
    (rawLabelStr.includes('ngồi lâu') || rawLabelStr.includes('ngoi lau') || rawLabelStr.includes('long_sitting'))
  ) {
    postureStatus = 4;
    longSittingAlert = true;
  } else if (explicitNumericStatus === 3 || (!hasExplicitNumericStatus && (rawLabelStr.includes('sai lâu') || rawLabelStr.includes('long_incorrect')))) {
    postureStatus = 3;
  } else if (
    explicitNumericStatus === 1 ||
    (!hasExplicitNumericStatus &&
      (rawLabelStr.includes('sai') || rawLabelStr.includes('bad') || rawLabelStr.includes('incorrect') || rawLabelStr.includes('cui') || rawLabelStr.includes('gu')))
  ) {
    postureStatus = 1;
  } else if (explicitNumericStatus !== null) {
    postureStatus = explicitNumericStatus;
  }

  if (isStopped || isFaceAuthWaiting) {
    bpm = 0;
    spo2 = 0;
  }

  const postureLabels: Record<number, string> = {
    [-1]: isStopped
      ? 'Đã kết thúc phiên'
      : isCameraError
      ? 'Lỗi kết nối Camera'
      : isFaceAuthWaiting
      ? 'Chờ xác thực khuôn mặt'
      : 'Đang xác nhận tư thế',
    0: 'Tư thế ĐÚNG',
    1: 'Tư thế SAI (Cúi gù)',
    2: 'NGOÀI VÙNG CAMERA',
    3: 'SAI TƯ THẾ LÂU',
    4: 'Không xác định (dữ liệu cũ)',
    5: 'Tư thế ĐỨNG (Làm việc)',
  };

  const inZone = isStopped || isFaceAuthWaiting
    ? false
    : Boolean(
        raw.is_in_zone !== undefined
          ? raw.is_in_zone
          : raw.in_zone !== undefined
          ? raw.in_zone
          : raw.inZone !== undefined
          ? raw.inZone
          : postureStatus !== 2 && postureStatus !== -1
      );

  const rawTracking =
    raw.tracking_active !== undefined
      ? raw.tracking_active
      : raw.trackingActive;

  const trackingActive = isStopped || isFaceAuthWaiting
    ? false
    : Boolean(
        rawTracking !== undefined
          ? rawTracking
          : (postureStatus === 0 || postureStatus === 1 || postureStatus === 3 || postureStatus === 4 || postureStatus === 5 || (inZone && postureStatus !== -1))
      );

  const rawPiMs = extractPiHeartbeatMs(raw);
  const clearedAtMs = parsePiTimestampMs(raw.cleared_at ?? raw.clearedAt);
  const rawSourceStr = String(raw.source || '');
  const effectiveTimeoutSec = normalizePiOfflineTimeoutSec(timeoutSec);
  const timestampStr = rawPiMs !== null ? new Date(rawPiMs).toISOString() : '';
  const packetAgeSeconds = rawPiMs !== null ? Math.max(0, Math.floor((Date.now() - rawPiMs) / 1000)) : undefined;
  const isStale = isStopped || rawPiMs === null || (packetAgeSeconds !== undefined && packetAgeSeconds > effectiveTimeoutSec);

  let image: string | undefined = undefined;
  const rawImage = raw.image || raw.image_base64 || raw.camera_frame || raw.frame || raw.image_url || raw.snapshot;
  if (!isStopped && typeof rawImage === 'string' && rawImage.trim().length > 0) {
    const trimmed = rawImage.trim();
    if (trimmed.startsWith('data:image') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      image = trimmed;
    } else if (trimmed.length > 50) {
      image = `data:image/jpeg;base64,${trimmed}`;
    }
  }

  const isExplicitlyCleared =
    !isStopped &&
    !isCameraError &&
    ((clearedAtMs !== null && rawPiMs === null) ||
      (rawSourceStr.includes('Đã xóa') && rawPiMs === null) ||
      (postureStatus === -1 &&
        String(raw.posture_label || raw.postureLabel || '') === 'Chưa có dữ liệu' &&
        bpm === 0 &&
        spo2 === 0 &&
        !trackingActive &&
        !image));

  let resolvedLabel =
    isStopped
      ? 'Đã kết thúc phiên'
      : postureStatus === 4
      ? 'Không xác định (dữ liệu cũ)'
      : raw.posture_label ||
        raw.postureLabel ||
        raw.currentPostureText ||
        postureLabels[postureStatus] ||
        (typeof raw.posture_status === 'string' ? raw.posture_status : 'Tư thế ĐÚNG');

  if (isCameraError) {
    if (!resolvedLabel || resolvedLabel.toLowerCase() === 'lỗi ai' || resolvedLabel.toLowerCase() === 'lỗi' || resolvedLabel.toLowerCase() === 'error') {
      resolvedLabel = 'Lỗi kết nối Camera';
    }
  }

  const rawContinuousSitting = raw.continuous_sitting_seconds ?? raw.continuousSittingSeconds;
  const continuousSittingSeconds =
    rawContinuousSitting !== undefined && rawContinuousSitting !== null && !isNaN(Number(rawContinuousSitting))
      ? Math.max(0, Math.floor(Number(rawContinuousSitting)))
      : undefined;

  const rawNextReminderAt = raw.next_stand_reminder_at ?? raw.nextStandReminderAt ?? null;
  let nextStandReminderAt: string | number | null = null;
  if (rawNextReminderAt !== undefined && rawNextReminderAt !== null) {
    if (typeof rawNextReminderAt === 'object' && typeof rawNextReminderAt.toDate === 'function') {
      nextStandReminderAt = rawNextReminderAt.toDate().toISOString();
    } else if (typeof rawNextReminderAt === 'string' || typeof rawNextReminderAt === 'number') {
      nextStandReminderAt = rawNextReminderAt;
    }
  }

  const rawNextReminderInSec = raw.next_stand_reminder_in_sec ?? raw.nextStandReminderInSec ?? null;
  const nextStandReminderInSec =
    rawNextReminderInSec !== undefined && rawNextReminderInSec !== null && !isNaN(Number(rawNextReminderInSec))
      ? Math.max(0, Math.floor(Number(rawNextReminderInSec)))
      : null;

  return {
    bpm: Math.round(bpm),
    spo2: Number(spo2.toFixed(1)),
    postureStatus,
    postureLabel: resolvedLabel,
    trackingActive,
    inZone,
    timestamp: timestampStr,
    source: sourceName,
    confidence: raw.confidence ? Number(raw.confidence) : 95,
    angleNeck: raw.angle_neck !== undefined ? Number(raw.angle_neck) : undefined,
    postureWarning: raw.posture_warning || raw.postureWarning || (postureStatus === 1 ? 'Cột sống đang bị gù hoặc cúi cổ' : undefined),
    hasAlert:
      !isStopped &&
      Boolean(
        raw.hasAlert ||
          raw.has_alert ||
          raw.hr_alert ||
          raw.spo2_alert ||
          raw.bad_posture_alert ||
          longSittingAlert ||
          postureStatus === 1 ||
          postureStatus === 3 ||
          postureStatus === 4
      ),
    longSittingAlert,
    continuousSittingSeconds,
    nextStandReminderAt,
    nextStandReminderInSec,
    isSimulating: Boolean(raw.isSimulating || raw.is_simulating),
    isStale,
    packetAgeSeconds,
    image,
    userId: (raw.userId || raw.user_id || raw.uid) ? String(raw.userId || raw.user_id || raw.uid) : undefined,
    faceVerified: !isStopped && !isFaceAuthWaiting && Boolean(raw.face_verified || raw.faceVerified || raw.session_status === 'VERIFIED'),
    piHeartbeatAt: timestampStr || null,
    piTimestampValid: !isStopped && rawPiMs !== null,
    piSessionId: (raw.sessionId || raw.session_id) ? String(raw.sessionId || raw.session_id) : null,
    piSessionStatus: isStopped
      ? 'STOPPED'
      : (raw.session_status || raw.sessionStatus || raw.status)
      ? String(raw.session_status || raw.sessionStatus || raw.status)
      : null,
    rawPostureStatus: explicitNumericStatus !== null ? explicitNumericStatus : postureStatus,
    rawTrackingActive: rawTracking !== undefined ? Boolean(rawTracking) : trackingActive,
    isStopped,
    isExplicitlyCleared,
    clearedAtMs,
  };
}

let activeTelemetryUnsub: (() => void) | null = null;

export interface PiHeartbeatEvent {
  heartbeatAtMs: number | null;
  telemetryTimestampMs?: number | null;
  sessionStatus?: string;
  sessionId?: string | null;
  source?: string;
  isStopped?: boolean;
}

export function subscribeToFirebaseTelemetry(
  config: FirebaseConnectionConfig,
  onData: (data: HealthTelemetry) => void,
  onError: (err: Error) => void,
  targetDeviceDoc?: string,
  onPiHeartbeat?: (event: PiHeartbeatEvent) => void,
  offlineTimeoutSec: number = TELEMETRY_STALE_THRESHOLD_SECONDS
): () => void {
  if (activeTelemetryUnsub) {
    activeTelemetryUnsub();
    activeTelemetryUnsub = null;
  }

  const effectiveDoc = (targetDeviceDoc !== undefined ? targetDeviceDoc : config.documentId)?.trim();
  if (!effectiveDoc || checkIsQuotaExceeded()) {
    // Không có thiết bị được gán hoặc đã chạm hạn mức Firestore
    return () => {};
  }

  const effectiveTimeout = normalizePiOfflineTimeoutSec(offlineTimeoutSec);

  try {
    const app = initializeFirebaseApp(config);

    if (config.useRealtimeDb && config.databaseURL) {
      const rtdb = getDatabase(app);
      const dataRef = ref(rtdb, config.collectionName || 'theodoisk');

      const unsubRtdb = onValue(
        dataRef,
        snapshot => {
          if (snapshot.exists()) {
            const raw = snapshot.val();
            const hbMs = extractPiHeartbeatMs(raw);
            onPiHeartbeat?.({ heartbeatAtMs: hbMs, source: 'Pi 4 - Firebase RTDB' });
            const telemetry = normalizeTelemetry(raw, 'Pi 4 - Firebase RTDB', effectiveTimeout);
            onData(telemetry);
          }
        },
        err => {
          onError(err);
        }
      );

      activeTelemetryUnsub = () => unsubRtdb();
      return activeTelemetryUnsub;
    } else {
      const db = getAppFirestore(app, config);
      const auth = getAuth(app);
      const targetCol = config.collectionName || 'devices';
      const docRef = doc(db, targetCol, effectiveDoc);

      // Keep latest raw snapshots so session transitions or assignment changes don't spoof timestamps
      let assignedUid: string | null = null;
      let sessionStatus = 'WAIT_LOGIN';
      let sessionUid: string | null = null;
      let sessionHeartbeatMs: number | null = null;
      let sessionId: string | null = null;
      let isSessionStopped = false;
      let sessionStoppedAtMs: number | null = null;
      let lastRawDoc: Record<string, any> | null = null;

      const buildLockedTelemetry = (
        label: string,
        rawDoc: Record<string, any> | null,
        stoppedOverride = false
      ): HealthTelemetry => {
        const docStopped = stoppedOverride || isPiStoppedSignal(rawDoc);
        const docTsMs = docStopped ? null : extractPiHeartbeatMs(rawDoc);
        const effectiveSessionHb = isSessionStopped ? null : sessionHeartbeatMs;
        const candidates = [docTsMs, effectiveSessionHb].filter((v): v is number => v !== null && v > 0);
        const bestPiMs = docStopped ? null : (candidates.length > 0 ? Math.max(...candidates) : null);
        const docTimestampIso = docTsMs !== null ? new Date(docTsMs).toISOString() : '';
        const piHeartbeatIso = bestPiMs !== null ? new Date(bestPiMs).toISOString() : null;
        const ageSec = bestPiMs !== null ? Math.max(0, Math.floor((Date.now() - bestPiMs) / 1000)) : undefined;
        const isStale = docStopped || bestPiMs === null || (ageSec !== undefined && ageSec > effectiveTimeout);

        return {
          bpm: 0,
          spo2: 0,
          postureStatus: -1,
          postureLabel: label,
          trackingActive: false,
          inZone: false,
          hasAlert: false,
          longSittingAlert: false,
          faceVerified: false,
          timestamp: docTimestampIso,
          piHeartbeatAt: piHeartbeatIso,
          piTimestampValid: !docStopped && bestPiMs !== null,
          piSessionId: docStopped ? null : sessionId,
          piSessionStatus: docStopped ? 'STOPPED' : sessionStatus,
          isStale,
          isStopped: docStopped,
          packetAgeSeconds: ageSec,
          source: `Pi 4 - ${effectiveDoc}`,
          confidence: 0,
        };
      };

      const emitEvaluatedDoc = (raw: Record<string, any>) => {
        const currentAuthUid = auth.currentUser?.uid;
        const docStopped = isPiStoppedSignal(raw);
        const rawPiMs = extractPiHeartbeatMs(raw);

        if (!docStopped && rawPiMs !== null && isSessionStopped && sessionStoppedAtMs !== null && rawPiMs > sessionStoppedAtMs + 2000) {
          isSessionStopped = false;
          sessionStoppedAtMs = null;
        }

        const effectiveStopped =
          docStopped ||
          (isSessionStopped && (rawPiMs === null || sessionStoppedAtMs === null || rawPiMs <= sessionStoppedAtMs + 2000));

        if (effectiveStopped) {
          onPiHeartbeat?.({
            heartbeatAtMs: null,
            telemetryTimestampMs: null,
            sessionStatus: 'STOPPED',
            sessionId: null,
            source: `Pi 4 - ${effectiveDoc}`,
            isStopped: true,
          });
          onData(buildLockedTelemetry('Đã kết thúc phiên trên Raspberry Pi 4', raw, true));
          return;
        }

        const effectiveSessionHb = isSessionStopped ? null : sessionHeartbeatMs;
        const candidates = [rawPiMs, effectiveSessionHb].filter((v): v is number => v !== null && v > 0);
        const bestPiMs = candidates.length > 0 ? Math.max(...candidates) : null;
        const rawSessionId = (raw.sessionId || raw.session_id || sessionId || null) as string | null;

        // Always report genuine hardware heartbeat (even during WAIT_LOGIN or unassigned payload)
        onPiHeartbeat?.({
          heartbeatAtMs: bestPiMs,
          telemetryTimestampMs: rawPiMs,
          sessionStatus,
          sessionId: rawSessionId,
          source: `Pi 4 - ${effectiveDoc}`,
          isStopped: false,
        });

        // A. Nếu trạm đã phân công cho UID khác -> tước quyền hiển thị sinh hiệu
        if (assignedUid && currentAuthUid && assignedUid !== currentAuthUid) {
          onData(buildLockedTelemetry('Thiết bị đã được phân công cho tài khoản khác', raw));
          return;
        }

        // B. Nếu payload telemetry chỉ định cụ thể userId khác UID đăng nhập -> không nạp sinh hiệu
        if (raw.userId && currentAuthUid && raw.userId !== currentAuthUid) {
          return;
        }

        // C. Chỉ hiển thị dữ liệu sinh trắc học khi trạm gán đúng UID và phiên SFace đã VERIFIED
        const isAssignedToCurrent = !assignedUid || !currentAuthUid || assignedUid === currentAuthUid;
        const isVerifiedForCurrent =
          sessionStatus === 'VERIFIED' && (!sessionUid || !currentAuthUid || sessionUid === currentAuthUid);
        const isPayloadForCurrent = !raw.userId || !currentAuthUid || raw.userId === currentAuthUid;

        const isVerified = isAssignedToCurrent && isVerifiedForCurrent && isPayloadForCurrent;

        if (!isVerified) {
          const label = !isAssignedToCurrent
            ? 'Thiết bị đã được phân công cho tài khoản khác'
            : 'Chờ xác thực khuôn mặt SFace (Chưa VERIFIED)';
          onData(buildLockedTelemetry(label, raw));
          return;
        }

        const telemetry = normalizeTelemetry(raw, `Pi 4 - ${effectiveDoc}`, effectiveTimeout);
        // Keep telemetry.timestamp strictly bound to devices/{doc} writes; reflect fresher session heartbeat only on piHeartbeatAt
        if (bestPiMs !== null && (!rawPiMs || bestPiMs > rawPiMs)) {
          const hbAgeSec = Math.max(0, Math.floor((Date.now() - bestPiMs) / 1000));
          telemetry.piHeartbeatAt = new Date(bestPiMs).toISOString();
          telemetry.piTimestampValid = true;
          telemetry.packetAgeSeconds = rawPiMs !== null ? Math.max(0, Math.floor((Date.now() - rawPiMs) / 1000)) : hbAgeSec;
        }
        telemetry.piSessionStatus = sessionStatus;
        if (!telemetry.piSessionId && sessionId) {
          telemetry.piSessionId = sessionId;
        }
        onData(telemetry);
      };

      // 1. Theo dõi bản ghi phân công quyền sở hữu độc quyền của trạm (Assignment)
      const assignmentRef = doc(db, 'devices', effectiveDoc, 'assignment', 'current');
      trackListenerInit('assignment');
      const unsubAssignment = onSnapshot(
        assignmentRef,
        { includeMetadataChanges: true },
        snap => {
          if (snap.metadata?.hasPendingWrites) {
            return;
          }
          const fromCache = Boolean(snap.metadata?.fromCache);
          if (snap.exists()) {
            const aData = snap.data();
            assignedUid = (aData.uid as string) || null;
          } else if (!fromCache) {
            assignedUid = null;
          }

          const currentAuthUid = auth.currentUser?.uid;
          if (assignedUid && currentAuthUid && assignedUid !== currentAuthUid) {
            onData(buildLockedTelemetry('Thiết bị đã được phân công cho tài khoản khác', lastRawDoc));
          } else if (lastRawDoc) {
            emitEvaluatedDoc(lastRawDoc);
          }
        },
        err => {
          markQuotaExceeded(err, 'assignment');
          if ((err as any)?.code === 'unavailable' || (err as any)?.code === 'resource-exhausted') {
            onError(err);
          }
        }
      );

      // 2. Theo dõi trạng thái phiên xác thực khuôn mặt SFace của trạm Pi (bao gồm heartbeat khi WAIT_LOGIN)
      const sessionRef = doc(db, 'devices', effectiveDoc, 'session', 'current');
      trackListenerInit('session');
      const unsubSession = onSnapshot(
        sessionRef,
        { includeMetadataChanges: true },
        snap => {
          if (snap.metadata?.hasPendingWrites) {
            return;
          }
          const fromCache = Boolean(snap.metadata?.fromCache);
          if (snap.exists()) {
            const sData = snap.data();
            const stopped = isPiStoppedSignal(sData);
            isSessionStopped = stopped;
            if (stopped) {
              sessionStoppedAtMs =
                parsePiTimestampMs(sData.updated_at ?? sData.heartbeat_at ?? sData.timestamp) ?? Date.now();
              sessionStatus = 'STOPPED';
              sessionUid = null;
              sessionHeartbeatMs = null;
              sessionId = null;
            } else {
              sessionStoppedAtMs = null;
              sessionStatus = String(sData.status || 'WAIT_LOGIN');
              sessionUid = (sData.uid as string) || null;
              sessionHeartbeatMs = extractPiHeartbeatMs(sData);
              sessionId = sData.sessionId || sData.session_id ? String(sData.sessionId || sData.session_id) : null;
            }
          } else if (!fromCache) {
            isSessionStopped = false;
            sessionStoppedAtMs = null;
            sessionStatus = 'WAIT_LOGIN';
            sessionUid = null;
            sessionHeartbeatMs = null;
            sessionId = null;
          }

          const rawDocHeartbeat = extractPiHeartbeatMs(lastRawDoc);
          const docStopped = isPiStoppedSignal(lastRawDoc);

          if (isSessionStopped && (!rawDocHeartbeat || docStopped || !sessionStoppedAtMs || rawDocHeartbeat <= sessionStoppedAtMs + 2000)) {
            onPiHeartbeat?.({
              heartbeatAtMs: null,
              telemetryTimestampMs: null,
              sessionStatus: 'STOPPED',
              sessionId: null,
              source: `Pi 4 - ${effectiveDoc}/session`,
              isStopped: true,
            });
            onData(buildLockedTelemetry('Đã kết thúc phiên trên Raspberry Pi 4', lastRawDoc, true));
            return;
          }

          const candidates = [rawDocHeartbeat, sessionHeartbeatMs].filter((v): v is number => v !== null && v > 0);
          const bestPiMs = candidates.length > 0 ? Math.max(...candidates) : null;

          onPiHeartbeat?.({
            heartbeatAtMs: bestPiMs,
            telemetryTimestampMs: rawDocHeartbeat,
            sessionStatus,
            sessionId,
            source: `Pi 4 - ${effectiveDoc}/session`,
            isStopped: false,
          });

          if (lastRawDoc) {
            emitEvaluatedDoc(lastRawDoc);
          } else if (sessionHeartbeatMs !== null) {
            onData(
              buildLockedTelemetry(
                sessionStatus === 'WAIT_LOGIN'
                  ? 'Chờ xác thực khuôn mặt SFace (Chưa VERIFIED)'
                  : 'Đang xác nhận dữ liệu trạm Pi 4',
                null
              )
            );
          }
        },
        err => {
          markQuotaExceeded(err, 'session');
          if ((err as any)?.code === 'unavailable' || (err as any)?.code === 'resource-exhausted') {
            onError(err);
          }
        }
      );

      // 3. Lắng nghe dữ liệu cảm biến đo đạc từ trạm Pi
      trackListenerInit('devices');
      const unsubDoc = onSnapshot(
        docRef,
        { includeMetadataChanges: true },
        snapshot => {
          if (snapshot.metadata?.hasPendingWrites) {
            return;
          }
          if (snapshot.exists()) {
            const raw = snapshot.data();
            lastRawDoc = raw;
            emitEvaluatedDoc(raw);
          }
        },
        error => {
          markQuotaExceeded(error, 'devices');
          onError(error);
        }
      );

      let tornDown = false;
      activeTelemetryUnsub = () => {
        if (!tornDown) {
          tornDown = true;
          trackListenerTeardown('assignment');
          trackListenerTeardown('session');
          trackListenerTeardown('devices');
        }
        unsubAssignment();
        unsubSession();
        unsubDoc();
      };
      return activeTelemetryUnsub;
    }
  } catch (error) {
    markQuotaExceeded(error, 'devices');
    onError(error as Error);
    return () => {};
  }
}

function listenLatestFallback(
  db: any,
  collectionName: string,
  onData: (data: HealthTelemetry) => void,
  onError: (err: Error) => void
) {
  if (checkIsQuotaExceeded()) return;
  try {
    // If devices/pi4_node_1 not yet created, also listen to theodoisk/live
    const fallbackCol = collectionName === 'devices' ? 'theodoisk' : 'devices';
    const fallbackDoc = collectionName === 'devices' ? 'live' : 'pi4_node_1';
    
    const fallbackDocRef = doc(db, fallbackCol, fallbackDoc);
    const unsubFallbackDoc = onSnapshot(
      fallbackDocRef,
      snap => {
        if (snap.exists()) {
          const docData = snap.data();
          const telemetry = normalizeTelemetry(docData, 'Pi 4 - Firebase');
          onData(telemetry);
        }
      },
      err => {
        markQuotaExceeded(err);
      }
    );

    const collRef = collection(db, collectionName);
    const q = query(collRef, orderBy('timestamp', 'desc'), limit(1));
    const unsubCol = onSnapshot(
      q,
      snap => {
        if (!snap.empty) {
          const docData = snap.docs[0].data();
          const telemetry = normalizeTelemetry(docData, 'Pi 4 - Firebase');
          onData(telemetry);
        }
      },
      err => {
        markQuotaExceeded(err);
        onError(err);
      }
    );
    activeTelemetryUnsub = () => {
      unsubFallbackDoc();
      unsubCol();
    };
  } catch (e) {
    markQuotaExceeded(e);
    onError(e as Error);
  }
}

export function subscribeToUserTelemetry(
  config: FirebaseConnectionConfig,
  userId: string,
  callback: (telemetry: HealthTelemetry | null) => void
): () => void {
  if (!userId || checkIsQuotaExceeded()) return () => {};
  try {
    const app = initializeFirebaseApp(config);
    const db = getFirestore(app);
    const userRef = doc(db, 'users', userId);
    trackListenerInit('users');
    let tornDown = false;
    const unsub = onSnapshot(
      userRef,
      { includeMetadataChanges: true },
      snap => {
        if (snap.metadata?.hasPendingWrites) return;
        const fromCache = Boolean(snap.metadata?.fromCache);
        if (snap.exists()) {
          const data = snap.data();
          const norm = normalizeTelemetry(data, data.deviceId || data.device || `Tài khoản ${userId}`);
          if (norm.bpm <= 0 || norm.spo2 <= 0) {
            return;
          }
          callback(norm);
        } else if (!fromCache) {
          callback(null);
        }
      },
      err => {
        markQuotaExceeded(err, 'users');
      }
    );
    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('users');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'users');
    return () => {};
  }
}

export function subscribeToAllUsersTelemetry(
  config: FirebaseConnectionConfig,
  callback: (map: Record<string, HealthTelemetry>) => void
): () => void {
  if (checkIsQuotaExceeded()) return () => {};
  try {
    const app = initializeFirebaseApp(config);
    const db = getFirestore(app);
    const usersCol = collection(db, 'users');
    trackListenerInit('users');
    let tornDown = false;
    const unsub = onSnapshot(
      usersCol,
      { includeMetadataChanges: true },
      snap => {
        if (snap.metadata?.hasPendingWrites) return;
        const map: Record<string, HealthTelemetry> = {};
        snap.forEach(d => {
          const data = d.data();
          const norm = normalizeTelemetry(data, data.deviceId || data.device || `Tài khoản ${d.id}`);
          map[d.id] = norm;
          if (data.id) map[data.id] = norm;
          if (data.userId) map[data.userId] = norm;
          if (data.email) map[data.email.toLowerCase().trim()] = norm;
        });
        callback(map);
      },
      err => {
        markQuotaExceeded(err, 'users');
      }
    );
    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('users');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'users');
    return () => {};
  }
}
