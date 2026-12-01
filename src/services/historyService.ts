import { 
  getFirestore, 
  doc, 
  onSnapshot, 
  collection, 
  query, 
  where, 
  orderBy, 
  limit, 
  getDocs, 
  deleteDoc, 
  writeBatch 
} from 'firebase/firestore';
import { getDatabase, ref, onValue, get, remove } from 'firebase/database';
import { 
  HistoricalRecord, 
  HealthTelemetry, 
  TelemetryLog, 
  FirebaseConnectionConfig 
} from '../types';
import { 
  initializeFirebaseApp, 
  getHistoryCollectionName, 
  checkIsQuotaExceeded,
  markQuotaExceeded,
  getAppFirestore,
  getSavedFirebaseConfig
} from './firebase';
import {
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
} from './firestoreDiagnostics';
import { getSupabaseClient, getSavedSupabaseConfig, getSupabaseHeaders } from './supabaseService';
import { getAuth } from 'firebase/auth';

const STORAGE_KEY = 'theodoisk_historical_records_v1';

async function getAuthTokenSafe(): Promise<string | null> {
  try {
    const config = getSavedFirebaseConfig();
    const app = initializeFirebaseApp(config);
    const auth = getAuth(app);
    if (!auth.currentUser) return null;
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

function formatDate(d: Date): string {
  return d.toISOString().split('T')[0];
}

function formatTime(d: Date): string {
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function getHistoricalRecords(): HistoricalRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Failed to load history records:', e);
  }
  return [];
}

export function saveHistoricalRecords(records: HistoricalRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, 300)));
  } catch (e) {
    console.error('Failed to save history records:', e);
  }
}

/**
 * Lấy lịch sử dữ liệu an toàn từ API server (/api/telemetry/history)
 * Đảm bảo bắt lỗi 500 và các lỗi kết nối mạng, trả về mảng rỗng [] thay vì bắn unhandled error
 */
export async function fetchTelemetryHistory(
  userId?: string, 
  timeRange: string = 'day', 
  limit = 200
): Promise<TelemetryLog[]> {
  try {
    const params = new URLSearchParams();
    params.set('timeRange', timeRange);
    if (userId && userId !== 'all') params.set('userId', userId);
    params.set('limit', String(limit));

    const token = await getAuthTokenSafe();
    const cfg = getSavedSupabaseConfig();
    const headers = getSupabaseHeaders(cfg, token);

    const res = await fetch(`/api/telemetry/history?${params.toString()}`, { headers });
    
    // Nếu API server trả về lỗi 500 hoặc không thành công
    if (!res.ok) {
      console.warn(`[HistoryService] API /api/telemetry/history trả về mã lỗi ${res.status}. Fallback sang Supabase client.`);
      // Thử dùng Supabase client trực tiếp nếu có cấu hình
      const client = getSupabaseClient(cfg);
      if (client) {
        try {
          let q = client.from(cfg.tableName || 'telemetry_logs').select('*').order('created_at', { ascending: false }).limit(limit);
          if (userId && userId !== 'all') q = q.eq('user_id', userId);
          const { data, error } = await q;
          if (!error && Array.isArray(data)) {
            return data
              .filter(item => {
                const st = Number(item.posture_status ?? -1);
                const lb = String(item.posture_label || '').toLowerCase();
                return st !== -1 && !lb.includes('chờ xác thực') && !lb.includes('chưa verified');
              })
              .map(item => normalizeHistoryLog(item.id || String(Date.now()), item));
          }
        } catch {}
      }
      return [];
    }


    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json();
      const rawData = json?.data || [];
      if (Array.isArray(rawData)) {
        return rawData
          .filter(item => {
            const st = Number(item.posture_status ?? item.postureStatus ?? -1);
            const lb = String(item.posture_label || item.postureLabel || '').toLowerCase();
            return st !== -1 && !lb.includes('chờ xác thực') && !lb.includes('chưa verified');
          })
          .map(item => normalizeHistoryLog(item.id || String(Date.now()), item));
      }
    }
    return [];
  } catch (err) {
    // try...catch an toàn tuyệt đối, trả về mảng rỗng [] thay vì bắn unhandled error ra console
    console.warn('[HistoryService] Lỗi kết nối /api/telemetry/history, fallback trả về mảng rỗng []:', err);
    return [];
  }
}

export function appendTelemetryToHistory(telemetry: HealthTelemetry): void {
  if (!telemetry) return;

  // CHẶN GHI NHẬT KÝ KHI ĐANG CHỜ XÁC THỰC KHUÔN MẶT
  const pStatus = Number(telemetry.postureStatus ?? -1);
  const pLabel = String(telemetry.postureLabel || '').toLowerCase();
  if (
    pStatus === -1 || 
    pLabel.includes('chờ xác thực') || 
    pLabel.includes('chưa verified') || 
    pLabel.includes('phân công cho tài khoản khác')
  ) {
    return;
  }

  if (telemetry.bpm <= 0 && telemetry.spo2 <= 0 && pStatus === -1) {
    return;
  }

  const records = getHistoricalRecords();
  const now = new Date(telemetry.timestamp || Date.now());

  const newRecord: HistoricalRecord = {
    id: `rec-${now.getTime()}-${Math.random().toString(36).substring(2, 6)}`,
    timestamp: now.toISOString(),
    date: formatDate(now),
    time: formatTime(now),
    bpm: telemetry.bpm,
    spo2: telemetry.spo2,
    postureStatus: telemetry.postureStatus,
    postureLabel: telemetry.postureLabel,
    angleNeck: telemetry.angleNeck,
    postureWarning: telemetry.postureWarning,
    longSittingAlert: Boolean(telemetry.longSittingAlert),
    continuousSittingSeconds: telemetry.continuousSittingSeconds,
    inZone: telemetry.inZone,
    note: telemetry.source || 'Cảm biến Raspberry Pi 4',
  };

  if (records.length > 0) {
    const diff = Math.abs(new Date(records[0].timestamp).getTime() - now.getTime());
    if (
      diff < 5000 &&
      records[0].bpm === telemetry.bpm &&
      records[0].spo2 === telemetry.spo2 &&
      Boolean(records[0].longSittingAlert) === Boolean(telemetry.longSittingAlert)
    ) {
      return;
    }
  }

  records.unshift(newRecord);
  saveHistoricalRecords(records);
}

export function syncHistoricalLogs(logs: TelemetryLog[]): void {
  if (!logs || logs.length === 0) return;
  const existing = getHistoricalRecords();
  const existingMap = new Map(existing.map(r => [r.timestamp, r]));

  logs.forEach(log => {
    if (!existingMap.has(log.timestamp)) {
      try {
        const d = new Date(log.timestamp);
        existingMap.set(log.timestamp, {
          id: log.id,
          timestamp: log.timestamp,
          date: formatDate(d),
          time: formatTime(d),
          bpm: log.bpm,
          spo2: log.spo2,
          postureStatus: log.postureStatus,
          postureLabel: log.postureLabel,
          postureWarning: log.alertType,
          longSittingAlert: Boolean(log.longSittingAlert || log.postureStatus === 4),
          continuousSittingSeconds: log.continuousSittingSeconds,
          inZone: log.trackingActive,
          note: 'Đồng bộ từ Supabase PostgreSQL',
        });
      } catch {}
    }
  });

  const merged = Array.from(existingMap.values()).sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  saveHistoricalRecords(merged);
}

export function clearLocalHistoricalRecords(targetUserId?: string, targetEmail?: string): void {
  try {
    if (targetUserId === 'all') {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem('theodoisk_telemetry_history_v2');
      return;
    }
    if (!targetUserId && !targetEmail) {
      return;
    }

    if (targetUserId) {
      localStorage.removeItem(`theodoisk_history_${targetUserId}`);
    }

    const lowerEmail = (targetEmail || '').trim().toLowerCase();
    const existing = getHistoricalRecords();
    const filtered = existing.filter(r => {
      const uId = (r as any).userId || (r as any).user_id;
      const uEmail = ((r as any).userEmail || (r as any).email || '').trim().toLowerCase();
      if (targetUserId && uId === targetUserId) return false;
      if (lowerEmail && uEmail === lowerEmail) return false;
      return true;
    });
    saveHistoricalRecords(filtered);

    const rawShared = localStorage.getItem('theodoisk_telemetry_history_v2');
    if (rawShared) {
      try {
        const parsed = JSON.parse(rawShared);
        if (Array.isArray(parsed)) {
          const updatedShared = parsed.filter((item: any) => {
            const uId = item.userId || item.user_id;
            const uEmail = (item.userEmail || item.email || '').trim().toLowerCase();
            if (targetUserId && uId === targetUserId) return false;
            if (lowerEmail && uEmail === lowerEmail) return false;
            return true;
          });
          localStorage.setItem('theodoisk_telemetry_history_v2', JSON.stringify(updatedShared));
        }
      } catch {}
    }
  } catch (e) {
    console.error('Error clearing local history records:', e);
  }
}

export interface HistoricalQueryResult {
  matched: boolean;
  timeframeLabel: string;
  recordsCount: number;
  avgBpm?: number;
  minBpm?: number;
  maxBpm?: number;
  avgSpO2?: number;
  goodPosturePercent?: number;
  badPostureCount?: number;
  summaryText: string;
  sampleRecords: HistoricalRecord[];
}

export function queryHistoricalData(queryText: string, currentTelemetry?: HealthTelemetry): HistoricalQueryResult {
  const text = queryText.toLowerCase();
  const records = getHistoricalRecords();
  const now = Date.now();

  let targetRecords: HistoricalRecord[] = [];
  let timeframeLabel = '';

  if (text.includes('1 giờ trước') || text.includes('1 tiếng trước') || text.includes('một giờ trước') || text.includes('hồi 1h') || text.includes('1h trước')) {
    timeframeLabel = 'khoảng 1 giờ trước';
    const targetTime = now - 1 * 3600 * 1000;
    targetRecords = records.filter(r => {
      const diffMinutes = Math.abs(new Date(r.timestamp).getTime() - targetTime) / (60 * 1000);
      return diffMinutes <= 45;
    });
  } else if (text.includes('2 giờ trước') || text.includes('2 tiếng trước') || text.includes('hai giờ trước') || text.includes('2h trước')) {
    timeframeLabel = 'khoảng 2 giờ trước';
    const targetTime = now - 2 * 3600 * 1000;
    targetRecords = records.filter(r => {
      const diffMinutes = Math.abs(new Date(r.timestamp).getTime() - targetTime) / (60 * 1000);
      return diffMinutes <= 45;
    });
  } else if (text.includes('3 ngày trước') || text.includes('ba ngày trước') || text.includes('cách đây 3 ngày') || text.includes('3 ngày qua')) {
    timeframeLabel = 'cách đây 3 ngày';
    const targetDay = new Date(now - 3 * 24 * 3600 * 1000);
    const targetDateStr = formatDate(targetDay);
    targetRecords = records.filter(r => r.date === targetDateStr || Math.abs(new Date(r.timestamp).getTime() - targetDay.getTime()) < 18 * 3600 * 1000);
  } else if (text.includes('2 ngày trước') || text.includes('hôm kia') || text.includes('hai ngày trước')) {
    timeframeLabel = 'hôm kia (2 ngày trước)';
    const targetDay = new Date(now - 2 * 24 * 3600 * 1000);
    const targetDateStr = formatDate(targetDay);
    targetRecords = records.filter(r => r.date === targetDateStr || Math.abs(new Date(r.timestamp).getTime() - targetDay.getTime()) < 18 * 3600 * 1000);
  } else if (text.includes('hôm qua') || text.includes('1 ngày trước') || text.includes('ngày trước')) {
    timeframeLabel = 'ngày hôm qua';
    const yesterday = new Date(now - 24 * 3600 * 1000);
    const yesterdayStr = formatDate(yesterday);
    targetRecords = records.filter(r => r.date === yesterdayStr || Math.abs(new Date(r.timestamp).getTime() - yesterday.getTime()) < 18 * 3600 * 1000);
  } else if (text.includes('hôm nay') || text.includes('sáng nay') || text.includes('chiều nay') || text.includes('từ sáng')) {
    timeframeLabel = 'trong ngày hôm nay';
    const todayStr = formatDate(new Date(now));
    targetRecords = records.filter(r => r.date === todayStr);
  } else if (text.includes('tuần') || text.includes('toàn bộ') || text.includes('lịch sử') || text.includes('trung bình')) {
    timeframeLabel = 'toàn bộ lịch sử ghi nhận gần đây';
    targetRecords = records.slice(0, 30);
  }

  if (targetRecords.length === 0) {
    if (text.includes('nhịp tim') || text.includes('tim') || text.includes('spo2') || text.includes('tư thế')) {
      timeframeLabel = 'các phiên làm việc gần nhất';
      targetRecords = records.slice(0, 5);
    } else {
      return {
        matched: false,
        timeframeLabel: '',
        recordsCount: 0,
        summaryText: '',
        sampleRecords: [],
      };
    }
  }

  const validBpm = targetRecords.map(r => r.bpm).filter(b => b > 0);
  const validSpO2 = targetRecords.map(r => r.spo2).filter(s => s > 0);

  const avgBpm = validBpm.length > 0 ? Math.round(validBpm.reduce((a, b) => a + b, 0) / validBpm.length) : undefined;
  const minBpm = validBpm.length > 0 ? Math.min(...validBpm) : undefined;
  const maxBpm = validBpm.length > 0 ? Math.max(...validBpm) : undefined;
  const avgSpO2 = validSpO2.length > 0 ? Number((validSpO2.reduce((a, b) => a + b, 0) / validSpO2.length).toFixed(1)) : undefined;

  const goodCount = targetRecords.filter(r => r.postureStatus === 0).length;
  const badCount = targetRecords.filter(r => r.postureStatus === 1 || r.postureStatus === 3).length;
  const evaluableSittingCount = goodCount + badCount;
  const goodPercent = evaluableSittingCount > 0 ? Math.round((goodCount / evaluableSittingCount) * 100) : 0;

  let summary = `🔍 **Dữ liệu truy xuất sức khỏe (${timeframeLabel}):**\n\n`;

  if (avgBpm !== undefined) {
    summary += `❤️ **Nhịp tim (BPM):** Trung bình **${avgBpm} BPM** (Biên độ: ${minBpm} - ${maxBpm} BPM).\n`;
    if (avgBpm >= 60 && avgBpm <= 85) {
      summary += `   ➔ Trạng thái tim mạch lúc này rất tốt, ổn định và không có dấu hiệu stress.\n`;
    } else if (avgBpm > 85) {
      summary += `   ➔ Nhịp tim có thời điểm tăng nhẹ (${maxBpm} BPM), có thể do áp lực công việc hoặc vừa dùng chất kích thích nhẹ.\n`;
    }
  }

  if (avgSpO2 !== undefined) {
    summary += `🫁 **Nồng độ oxy SpO₂:** Đạt trung bình **${avgSpO2}%** (Rất lý tưởng, >96%).\n`;
  }

  summary += `🧘 **Tư thế ngồi & Cột sống:**\n`;
  summary += `   ➔ Tỷ lệ duy trì tư thế chuẩn: **${goodPercent}%**\n`;
  if (badCount > 0) {
    const worstRecord = targetRecords.find(r => r.postureStatus === 1 || r.postureStatus === 3);
    summary += `   ➔ Ghi nhận **${badCount} lần** bị cảnh báo cúi gập cổ hoặc gù lưng${worstRecord?.angleNeck ? ` (Góc cổ nghiêng: ${worstRecord.angleNeck}°)` : ''}.\n`;
    if (worstRecord?.postureWarning) {
      summary += `   ➔ Chi tiết cảnh báo: *"${worstRecord.postureWarning}"*\n`;
    }
  } else {
    summary += `   ➔ Bạn duy trì tư thế rất chuẩn, lưng thẳng áp sát tựa ghế công thái học.\n`;
  }

  if (currentTelemetry && currentTelemetry.bpm > 0) {
    const diffBpm = currentTelemetry.bpm - (avgBpm || currentTelemetry.bpm);
    summary += `\n⚡ **So sánh với hiện tại:** Hiện tại nhịp tim bạn là **${currentTelemetry.bpm} BPM** (${diffBpm > 0 ? `tăng +${diffBpm}` : diffBpm < 0 ? `giảm ${diffBpm}` : 'bằng'} so với thời điểm đó).`;
  }

  return {
    matched: true,
    timeframeLabel,
    recordsCount: targetRecords.length,
    avgBpm,
    minBpm,
    maxBpm,
    avgSpO2,
    goodPosturePercent: goodPercent,
    badPostureCount: badCount,
    summaryText: summary,
    sampleRecords: targetRecords.slice(0, 4),
  };
}

export function normalizeHistoryLog(id: string, raw: any): TelemetryLog {
  const bpm = Number(raw.bpm || raw.heart_rate || raw.hr || 0);
  const spo2 = Number(raw.spo2 || raw.oxygen || raw.spO2 || 0);
  let postureStatus = 0;
  if (raw.posture_status !== undefined) postureStatus = Number(raw.posture_status);
  else if (raw.postureStatus !== undefined) postureStatus = Number(raw.postureStatus);
  else if (raw.status !== undefined && !isNaN(Number(raw.status))) postureStatus = Number(raw.status);

  let rawTime = raw.timestamp || raw.created_at || raw.updated_at || raw.time || new Date().toISOString();
  if (typeof rawTime === 'object' && rawTime?.toDate) {
    rawTime = rawTime.toDate().toISOString();
  }

  const d = new Date(rawTime);
  const isValidDate = !isNaN(d.getTime());
  const dateObj = isValidDate ? d : new Date();

  const timeFormatted = dateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const day = String(dateObj.getDate()).padStart(2, '0');
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const year = dateObj.getFullYear();
  const dateFormatted = `${day}/${month}/${year}`;
  const dateTimeFormatted = `${dateFormatted} ${timeFormatted}`;

  const postureLabels: Record<number, string> = {
    [-1]: 'Chưa xác định',
    0: 'Ngồi đúng',
    1: 'Ngồi sai',
    2: 'Vắng',
    3: 'Sai tư thế lâu',
    4: 'Không xác định (dữ liệu cũ)',
    5: 'Đứng',
  };

  const rawAlertType = typeof (raw.alert_type ?? raw.alertType) === 'string'
    ? String(raw.alert_type ?? raw.alertType).trim()
    : '';
  const alertLower = rawAlertType.toLowerCase();
  const rawLongSitting = raw.long_sitting_alert ?? raw.longSittingAlert;
  const longSittingAlert =
    rawLongSitting !== undefined && rawLongSitting !== null
      ? Boolean(rawLongSitting)
      : Boolean(
          postureStatus === 4 ||
          alertLower.includes('ngồi quá lâu') ||
          alertLower.includes('chu kỳ nghỉ')
        );
  const rawContinuous = raw.continuous_sitting_seconds ?? raw.continuousSittingSeconds;
  const continuousSittingSeconds =
    typeof rawContinuous === 'number' && !isNaN(rawContinuous)
      ? Math.max(0, Math.round(rawContinuous))
      : undefined;

  const derivedAlerts: string[] = [];
  if (postureStatus === 3) derivedAlerts.push('Sai tư thế lâu');
  else if (postureStatus === 1) derivedAlerts.push('Cột sống đang bị gù hoặc cúi cổ');
  if (longSittingAlert) {
    derivedAlerts.push(postureStatus === 5 ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu');
  }
  const resolvedAlertType = rawAlertType || (derivedAlerts.length > 0 ? derivedAlerts.join(' • ') : undefined);

  return {
    id,
    timestamp: dateObj.toISOString(),
    timeFormatted,
    dateFormatted,
    dateTimeFormatted,
    bpm: Math.round(bpm),
    spo2: Number(spo2.toFixed(1)),
    postureStatus,
    postureLabel: postureStatus === 4
      ? (raw.posture_label || raw.postureLabel || postureLabels[4])
      : (raw.posture_label || raw.postureLabel || postureLabels[postureStatus] || 'Ngồi đúng'),
    trackingActive: raw.tracking_active !== undefined ? Boolean(raw.tracking_active) : (raw.trackingActive !== undefined ? Boolean(raw.trackingActive) : true),
    inZone: raw.in_zone !== undefined ? Boolean(raw.in_zone) : (raw.inZone !== undefined ? Boolean(raw.inZone) : true),
    hasAlert: Boolean(raw.hasAlert || raw.has_alert || longSittingAlert || postureStatus === 1 || postureStatus === 3 || postureStatus === 4),
    longSittingAlert,
    continuousSittingSeconds,
    alertType: resolvedAlertType,
    userId: raw.userId || raw.user_id,
    userEmail: raw.userEmail || raw.user_email,
    userName: raw.userName || raw.user_name,
    device: raw.device || raw.device_name || 'Raspberry Pi 4'
  };
}

export async function fetchUserTelemetryHistoryFromFirebase(
  config: FirebaseConnectionConfig,
  userId?: string,
  maxRecords = 100
): Promise<TelemetryLog[]> {
  try {
    const app = initializeFirebaseApp(config);
    const histColName = getHistoryCollectionName(config);
    const lowerUid = (userId || '').trim().toLowerCase();

    if (config.useRealtimeDb && config.databaseURL) {
      const rtdb = getDatabase(app);
      const targetPath = userId ? `users/${userId}/history` : histColName;
      const histRef = ref(rtdb, targetPath);
      const snap = await get(histRef);
      if (snap.exists()) {
        const val = snap.val();
        const logs: TelemetryLog[] = Object.keys(val).map(key => normalizeHistoryLog(key, val[key]));
        return logs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()).slice(0, maxRecords);
      }
      return [];
    } else {
      if (checkIsQuotaExceeded()) return [];
      const db = getAppFirestore(app, config);
      const map = new Map<string, TelemetryLog>();

      if (userId) {
        try {
          const userCollRef = collection(db, 'users', userId, 'history');
          const q = query(userCollRef, orderBy('timestamp', 'desc'), limit(maxRecords));
          trackFirestoreOp('history', 'getDocs');
          const userSnap = await getDocs(q);
          if (!userSnap.empty) {
            userSnap.docs.forEach(d => {
              const item = normalizeHistoryLog(d.id, d.data());
              map.set(item.id, item);
            });
          }
        } catch (err) {
          markQuotaExceeded(err, 'history');
        }
      }

      if (!checkIsQuotaExceeded()) {
        try {
          const collRef = collection(db, histColName);
          const q = query(collRef, orderBy('timestamp', 'desc'), limit(maxRecords));
          trackFirestoreOp('history', 'getDocs');
          const snap = await getDocs(q);
          if (!snap.empty) {
            snap.docs.forEach(d => {
              const item = normalizeHistoryLog(d.id, d.data());
              if (!lowerUid || (item.userId && item.userId.toLowerCase() === lowerUid)) {
                map.set(item.id, item);
              }
            });
          }
        } catch (err) {
          markQuotaExceeded(err, 'history');
        }
      }

      return Array.from(map.values())
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, maxRecords);
    }
  } catch (err) {
    markQuotaExceeded(err, 'history');
    console.warn('Không thể tải lịch sử từ Firebase:', err);
    return [];
  }
}

export async function fetchAllTelemetryHistoryFromFirebase(
  config: FirebaseConnectionConfig,
  maxRecords = 150
): Promise<TelemetryLog[]> {
  return fetchUserTelemetryHistoryFromFirebase(config, undefined, maxRecords);
}

export function subscribeToFirebaseHistory(
  config: FirebaseConnectionConfig,
  onHistory: (logs: TelemetryLog[]) => void,
  onError?: (err: Error) => void,
  userId?: string,
  userEmail?: string
): () => void {
  try {
    const app = initializeFirebaseApp(config);
    const histColName = getHistoryCollectionName(config);
    const lowerEmail = (userEmail || '').trim().toLowerCase();
    const lowerUid = (userId || '').trim().toLowerCase();

    if (config.useRealtimeDb && config.databaseURL) {
      const rtdb = getDatabase(app);
      const targetPath = userId ? `users/${userId}/history` : histColName;
      const histRef = ref(rtdb, targetPath);
      const unsub = onValue(
        histRef,
        snap => {
          if (snap.exists()) {
            const val = snap.val();
            const logs: TelemetryLog[] = Object.keys(val).map(key => normalizeHistoryLog(key, val[key]));
            const sorted = logs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()).slice(0, 100);
            onHistory(sorted);
          } else {
            onHistory([]);
          }
        },
        err => onError?.(err)
      );
      return () => unsub();
    } else {
      if (checkIsQuotaExceeded()) {
        return () => {};
      }
      const db = getAppFirestore(app, config);
      const unsubs: (() => void)[] = [];
      const cacheMap = new Map<string, TelemetryLog>();

      const broadcastMerged = () => {
        const sorted = Array.from(cacheMap.values())
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
          .slice(0, 150);
        onHistory(sorted);
      };

      if (userId) {
        const userCollRef = collection(db, 'users', userId, 'history');
        const qUser = query(userCollRef, orderBy('timestamp', 'desc'), limit(100));
        trackListenerInit('history');

        const unsubUser = onSnapshot(
          qUser,
          { includeMetadataChanges: true },
          snap => {
            if (snap.metadata?.hasPendingWrites) return;
            snap.docs.forEach(d => {
              const item = normalizeHistoryLog(d.id, d.data());
              cacheMap.set(item.id, item);
            });
            broadcastMerged();
          },
          err => {
            markQuotaExceeded(err, 'history');
            onError?.(err);
          }
        );
        unsubs.push(() => {
          trackListenerTeardown('history');
          unsubUser();
        });
      }

      const collRef = collection(db, histColName);
      const qCentral = query(collRef, orderBy('timestamp', 'desc'), limit(100));
      trackListenerInit('history');

      const unsubCentral = onSnapshot(
        qCentral,
        { includeMetadataChanges: true },
        snap => {
          if (snap.metadata?.hasPendingWrites) return;
          snap.docs.forEach(d => {
            const item = normalizeHistoryLog(d.id, d.data());
            const matches = 
              (!lowerUid && !lowerEmail) ||
              (lowerUid && item.userId && item.userId.toLowerCase() === lowerUid) ||
              (lowerEmail && item.userEmail && item.userEmail.toLowerCase() === lowerEmail);

            if (matches) {
              cacheMap.set(item.id, item);
            }
          });
          broadcastMerged();
        },
        err => {
          markQuotaExceeded(err, 'history');
          onError?.(err);
        }
      );
      unsubs.push(() => {
        trackListenerTeardown('history');
        unsubCentral();
      });

      let tornDown = false;
      return () => {
        if (tornDown) return;
        tornDown = true;
        unsubs.forEach(u => u());
      };
    }
  } catch (error) {
    markQuotaExceeded(error, 'history');
    onError?.(error as Error);
    return () => {};
  }
}

export async function clearFirebaseHistory(
  config: FirebaseConnectionConfig,
  userId?: string,
  clearAllUsers?: boolean,
  userEmail?: string
): Promise<{ success: boolean; deletedCount: number }> {
  // BẢO VỆ TUYỆT ĐỐI: Tuyệt đối không xóa toàn bộ trừ khi có cờ clearAllUsers === true rõ ràng!
  if (!clearAllUsers && !userId && !userEmail) {
    return { success: false, deletedCount: 0 };
  }

  const app = initializeFirebaseApp(config);
  const histColName = getHistoryCollectionName(config);
  const targetCollections = Array.from(new Set<string>([
    'theodoisk_history',
    'devices_history',
    histColName,
    `${config.collectionName}_history`,
    'telemetry_history',
    'telemetry_logs'
  ]));

  let totalDeleted = 0;

  if (config.useRealtimeDb && config.databaseURL) {
    try {
      const rtdb = getDatabase(app);
      if (clearAllUsers === true) {
        for (const col of targetCollections) {
          await remove(ref(rtdb, col)).catch(() => {});
        }
      } else if (userId) {
        await remove(ref(rtdb, `users/${userId}/history`)).catch(() => {});
        await remove(ref(rtdb, `user_telemetry/${userId}/history`)).catch(() => {});
      }
    } catch {}
  }

  if (checkIsQuotaExceeded() && !config.useRealtimeDb) {
    return { success: false, deletedCount: totalDeleted };
  }

  try {
    const db = getAppFirestore(app, config);

    const safeBatchDelete = async (q: any): Promise<number> => {
      let count = 0;
      let loopCount = 0;
      while (loopCount < 20) {
        if (checkIsQuotaExceeded()) break;
        loopCount++;
        let snap;
        try {
          trackFirestoreOp('history', 'getDocs');
          snap = await getDocs(q);
        } catch (err) {
          markQuotaExceeded(err, 'history');
          break;
        }
        if (!snap || snap.empty) break;
        try {
          const batch = writeBatch(db);
          snap.docs.forEach((d: any) => batch.delete(d.ref));
          trackFirestoreOp('history', 'deleteDoc', snap.docs.length);
          await batch.commit();
          count += snap.docs.length;
        } catch (err) {
          markQuotaExceeded(err, 'history');
          if (checkIsQuotaExceeded()) break;
          for (const d of snap.docs) {
            if (checkIsQuotaExceeded()) break;
            try {
              trackFirestoreOp('history', 'deleteDoc');
              await deleteDoc(d.ref);
              count++;
            } catch (delErr) {
              markQuotaExceeded(delErr, 'history');
            }
          }
        }
        if (snap.docs.length < 200) break;
      }
      return count;
    };

    if (clearAllUsers === true) {
      for (const col of targetCollections) {
        try {
          const q = query(collection(db, col), limit(200));
          totalDeleted += await safeBatchDelete(q);
        } catch {}
      }
    } else {
      // Chỉ xóa duy nhất dữ liệu của cá nhân được chỉ định
      if (userId) {
        try {
          const uHistColl = collection(db, 'users', userId, 'history');
          totalDeleted += await safeBatchDelete(query(uHistColl, limit(200)));
        } catch {}

        try {
          const utHistColl = collection(db, 'user_telemetry', userId, 'history');
          totalDeleted += await safeBatchDelete(query(utHistColl, limit(200)));
        } catch {}
      }

      for (const col of targetCollections) {
        if (userId) {
          try {
            const q1 = query(collection(db, col), where('userId', '==', userId), limit(200));
            totalDeleted += await safeBatchDelete(q1);
          } catch {}
          try {
            const q2 = query(collection(db, col), where('user_id', '==', userId), limit(200));
            totalDeleted += await safeBatchDelete(q2);
          } catch {}
        }
        if (userEmail) {
          try {
            const q3 = query(collection(db, col), where('userEmail', '==', userEmail), limit(200));
            totalDeleted += await safeBatchDelete(q3);
          } catch {}
          try {
            const q4 = query(collection(db, col), where('email', '==', userEmail), limit(200));
            totalDeleted += await safeBatchDelete(q4);
          } catch {}
        }
      }
    }
  } catch (err) {
    console.error('Lỗi khi xóa tài liệu Firestore history:', err);
  }

  return { success: true, deletedCount: totalDeleted };
}

export async function purgeAllFirebaseHistoryCollections(
  config: FirebaseConnectionConfig
): Promise<{ success: boolean; deletedCount: number }> {
  return clearFirebaseHistory(config, undefined, true);
}

export async function deleteSingleTelemetryLogFromFirebase(
  config: FirebaseConnectionConfig,
  logId: string,
  userId?: string
): Promise<void> {
  try {
    const app = initializeFirebaseApp(config);
    const histColName = getHistoryCollectionName(config);
    const targetCollections = Array.from(new Set<string>([
      'theodoisk_history',
      'devices_history',
      histColName,
      `${config.collectionName}_history`,
      'telemetry_history',
      'telemetry_logs'
    ]));

    if (!checkIsQuotaExceeded()) {
      const db = getAppFirestore(app, config);
      for (const col of targetCollections) {
        if (checkIsQuotaExceeded()) break;
        trackFirestoreOp('history', 'deleteDoc');
        await deleteDoc(doc(db, col, logId)).catch(err => {
          markQuotaExceeded(err, 'history');
        });
      }
      if (userId && !checkIsQuotaExceeded()) {
        trackFirestoreOp('history', 'deleteDoc');
        await deleteDoc(doc(db, 'users', userId, 'history', logId)).catch(err => {
          markQuotaExceeded(err, 'history');
        });
        if (!checkIsQuotaExceeded()) {
          trackFirestoreOp('history', 'deleteDoc');
          await deleteDoc(doc(db, 'user_telemetry', userId, 'history', logId)).catch(err => {
            markQuotaExceeded(err, 'history');
          });
        }
      }
    }

    if (config.useRealtimeDb && config.databaseURL) {
      const rtdb = getDatabase(app);
      for (const col of targetCollections) {
        await remove(ref(rtdb, `${col}/${logId}`)).catch(() => {});
      }
      if (userId) {
        await remove(ref(rtdb, `users/${userId}/history/${logId}`)).catch(() => {});
        await remove(ref(rtdb, `user_telemetry/${userId}/history/${logId}`)).catch(() => {});
      }
    }
  } catch (err) {
    markQuotaExceeded(err, 'history');
    console.warn('Lỗi khi xóa bản ghi đơn lẻ trên Firebase:', err);
  }
}
