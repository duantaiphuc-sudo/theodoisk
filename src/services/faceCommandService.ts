/** Firebase Auth is the account login. Pi SFace verifies the device occupant. */
import { 
  collection, 
  doc, 
  getDoc, 
  addDoc, 
  onSnapshot, 
  serverTimestamp,
  type Unsubscribe 
} from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import {
  initializeFirebaseApp,
  getSavedFirebaseConfig,
  getAppFirestore,
  checkIsQuotaExceeded,
  markQuotaExceeded,
} from './firebase';
import {
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
} from './firestoreDiagnostics';

export type FaceAction = 'ENROLL_FACE' | 'VERIFY_FACE' | 'LOGOUT_FACE';

export function formatFaceError(rawError: string): string {
  const err = (rawError || '').toUpperCase();
  if (err.includes('UNSUPPORTED_FACE_TEMPLATE')) {
    return 'Lỗi mẫu khuôn mặt (UNSUPPORTED_FACE_TEMPLATE): Chưa có vector đặc trưng 128 chiều (SFace 128D). Hãy ngồi trước Camera Pi 4 để quét khuôn mặt.';
  }
  if (err.includes('INVALID_TEMPLATE') || err.includes('VECTOR_DIM')) {
    return 'Lỗi vector đặc trưng: Dữ liệu mẫu không đúng định dạng 128 chiều SFace của OpenCV. Hãy quét lại trên Pi 4.';
  }
  if (err.includes('TEMPLATE_EXISTS')) {
    return 'Mẫu khuôn mặt đã tồn tại. Để quét mẫu mới, hãy bấm "Đặt lại mẫu khuôn mặt" để xóa trước.';
  }
  if (err.includes('VERIFY_FAILED')) {
    return 'Xác thực không thành công: Khuôn mặt trước camera Pi 4 không khớp với mẫu đã lưu. Hãy nhìn thẳng vào camera.';
  }
  if (err.includes('NO_FACE') || err.includes('FACE_NOT_FOUND')) {
    return 'Camera Pi 4 không tìm thấy khuôn mặt trong khung hình. Hãy ngồi thẳng vào giữa camera.';
  }
  if (err.includes('CAMERA_ERROR')) {
    return 'Lỗi kết nối camera trên Raspberry Pi 4. Hãy kiểm tra lại cáp cắm USB camera.';
  }
  return rawError || 'Thao tác khuôn mặt thất bại';
}

function getFirebaseInstances() {
  const config = getSavedFirebaseConfig();
  const app = initializeFirebaseApp(config);
  const db = getAppFirestore(app, config);
  const auth = getAuth(app);
  return { config, app, db, auth };
}

export async function requestFaceAction(deviceId: string, type: FaceAction): Promise<string> {
  if (checkIsQuotaExceeded()) {
    throw new Error('Firebase đã vượt hạn mức — Tạm dừng đồng bộ');
  }
  const cleanDevice = (deviceId || '').trim();
  if (!cleanDevice || !/^[A-Za-z0-9_-]{2,100}$/.test(cleanDevice)) {
    throw new Error('Mã thiết bị không hợp lệ.');
  }

  const { db, auth } = getFirebaseInstances();
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Bạn cần đăng nhập tài khoản trước khi thực hiện thao tác này.');
  }

  try {
    trackFirestoreOp('users', 'getDoc');
    trackFirestoreOp('assignment', 'getDoc');
    const [userDoc, assignmentDoc] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'devices', cleanDevice, 'assignment', 'current')),
    ]);

    if (!userDoc.exists() || (userDoc.data().deviceId !== cleanDevice && userDoc.data().device !== cleanDevice)) {
      throw new Error(`Tài khoản chưa được gán thiết bị [${cleanDevice}]. Vui lòng vào mục Quản lý người dùng để gán thiết bị.`);
    }

    const assignment = assignmentDoc.data();
    if (!assignmentDoc.exists() || !assignment?.assignment_id) {
      throw new Error(`Trạm [${cleanDevice}] chưa có bản ghi phân quyền (assignment/current). Hãy gán lại thiết bị trong Quản lý người dùng.`);
    }

    if (assignment.uid !== uid) {
      throw new Error(`Trạm [${cleanDevice}] hiện đang được gán cho tài khoản khác (UID: ${assignment.uid}). Hãy chuyển quyền gán sang tài khoản này.`);
    }

    trackFirestoreOp('face', 'addDoc');
    const ref = await addDoc(collection(db, 'devices', cleanDevice, 'face_commands'), {
      uid,
      device_id: cleanDevice,
      assignment_id: assignment.assignment_id,
      type,
      status: 'PENDING',
      created_at: serverTimestamp(),
    });

    return ref.id;
  } catch (err) {
    markQuotaExceeded(err, 'face');
    throw err;
  }
}

export const requestFaceEnrollment = (deviceId: string) => requestFaceAction(deviceId, 'ENROLL_FACE');
export const requestFaceVerification = (deviceId: string) => requestFaceAction(deviceId, 'VERIFY_FACE');
export const requestFaceLogout = (deviceId: string) => requestFaceAction(deviceId, 'LOGOUT_FACE');

export function watchFaceCommand(
  deviceId: string, 
  commandId: string,
  onChange: (data: Record<string, unknown> | null) => void
): Unsubscribe {
  try {
    const cleanDevice = (deviceId || '').trim();
    if (!cleanDevice || !commandId || checkIsQuotaExceeded()) return () => {};
    const { db } = getFirebaseInstances();
    trackListenerInit('face');
    let tornDown = false;

    const unsub = onSnapshot(
      doc(db, 'devices', cleanDevice, 'face_commands', commandId),
      { includeMetadataChanges: true },
      snap => {
        if (snap.metadata?.hasPendingWrites) return;
        try {
          onChange(snap.exists() ? snap.data() : null);
        } catch (e) {
          console.warn('Error in watchFaceCommand callback:', e);
        }
      },
      err => {
        markQuotaExceeded(err, 'face');
        console.warn('watchFaceCommand error:', err);
        onChange({ status: 'FAILED', error: err.message });
      }
    );
    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('face');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'face');
    console.warn('watchFaceCommand initialization failed:', err);
    return () => {};
  }
}

export function watchFaceSession(
  deviceId: string,
  onChange: (data: Record<string, unknown> | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  try {
    const cleanDevice = (deviceId || '').trim();
    if (!cleanDevice || checkIsQuotaExceeded()) return () => {};
    const { db, auth } = getFirebaseInstances();
    trackListenerInit('session');
    let tornDown = false;

    const unsub = onSnapshot(
      doc(db, 'devices', cleanDevice, 'session', 'current'),
      { includeMetadataChanges: true },
      snap => {
        if (snap.metadata?.hasPendingWrites) return;
        const fromCache = Boolean(snap.metadata?.fromCache);
        try {
          if (!snap.exists()) {
            if (!fromCache) {
              onChange(null);
            }
            return;
          }
          const data = snap.data();
          const uid = auth.currentUser?.uid;
          // Prevent display of a previous user's session when device is reassigned.
          if (uid && data.uid && data.uid !== uid) {
            onChange({ status: 'WAIT_LOGIN', uid: null, reason: 'OTHER_USER' });
          } else {
            onChange(data);
          }
        } catch (e) {
          console.warn('Error in watchFaceSession callback:', e);
        }
      },
      err => {
        markQuotaExceeded(err, 'session');
        console.warn('watchFaceSession error:', err);
        if (onError) {
          onError(err);
        } else if (!checkIsQuotaExceeded()) {
          onChange({ status: 'WAIT_LOGIN', uid: null });
        }
      }
    );
    return () => {
      if (!tornDown) {
        tornDown = true;
        trackListenerTeardown('session');
      }
      unsub();
    };
  } catch (err) {
    markQuotaExceeded(err, 'session');
    console.warn('watchFaceSession initialization failed:', err);
    onError?.(err as Error);
    return () => {};
  }
}

/** Web dashboard must discard shared-node telemetry not bound to this UID. */
export function onlyCurrentUserTelemetry<T extends { userId?: string | null }>(
  data: T | null, 
  uid: string
): T | null {
  return data?.userId === uid ? data : null;
}
