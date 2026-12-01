import React, { useEffect, useState } from 'react';
import { Bug, ChevronDown, ChevronUp } from 'lucide-react';
import type {
  AssignmentVerificationState,
  CounterSource,
  DeviceConnectionStatus,
  SystemUiStatus,
} from '../types';
import {
  getFirestoreDiagnosticsSnapshot,
  subscribeFirestoreDiagnostics,
  type FirestoreDiagnosticsSnapshot,
  type ModuleListenerCounts,
  type ModuleOpCounts,
} from '../services/firestoreDiagnostics';

export interface TelemetryDebugData {
  uid: string | null;
  assignedDevice: string | null;
  assignmentVerificationState?: AssignmentVerificationState;
  isQuotaExceeded?: boolean;
  isFirebaseConnected: boolean;
  deviceConnectionStatus?: DeviceConnectionStatus;
  systemUiStatus?: SystemUiStatus;
  isSimulating: boolean;
  isPiOnline: boolean;
  isTelemetryFresh: boolean;
  isFaceVerified: boolean;
  faceSessionStatus: string | null;
  piSessionId?: string | null;
  isPiCounterFresh: boolean;
  counterSource: CounterSource;
  piOfflineTimeoutSec: number;
  telemetryFreshnessSec: number;
  lastPiHeartbeatMs: number | null;
  lastTelemetryPacketMs: number | null;
  lastPiCounterUpdatedMs: number | null;
  docPath: string;
  rawPostureStatus: number | string | null;
  normalizedPostureStatus: number;
  rawTrackingActive: boolean | null;
  normalizedTrackingActive: boolean;
  inZone: boolean;
  longSittingAlert: boolean;
  currentVietnamDateKey: string;
  lastTimerTickMs: number | null;
  pauseReason: string | null;
  listenerInitTimeMs?: number | null;
  listenerInitCount?: number;
  listenerTeardownCount?: number;
  heartbeatResetCount?: number;
  lastHeartbeatResetReason?: string | null;
  snapshotsReceived?: number;
  snapshotsAccepted?: number;
  snapshotsRejected?: number;
  lastRejectionReason?: string | null;
  lastAudioEvent?: string | null;
  lastAudioReason?: string | null;
}

interface TelemetryDebugPanelProps {
  data: TelemetryDebugData;
  isOpen: boolean;
  onToggle: () => void;
}

function formatTsWithAge(tsMs: number | null, nowMs: number): string {
  if (!tsMs || !Number.isFinite(tsMs) || tsMs <= 0) return 'null (chưa có)';
  const ageSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  const timeStr = new Date(tsMs).toLocaleTimeString('vi-VN', { hour12: false });
  return `${timeStr} (${ageSec}s trước)`;
}

export const TelemetryDebugPanel: React.FC<TelemetryDebugPanelProps> = ({
  data,
  isOpen,
  onToggle,
}) => {
  const [diag, setDiag] = useState<FirestoreDiagnosticsSnapshot>(() =>
    getFirestoreDiagnosticsSnapshot()
  );

  useEffect(() => {
    if (!isOpen) return;
    return subscribeFirestoreDiagnostics(setDiag);
  }, [isOpen]);

  const nowMs = Date.now();

  const sourceBadgeClass =
    data.counterSource === 'PI'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
      : data.counterSource === 'WEB_FALLBACK'
      ? 'bg-sky-50 text-sky-800 border-sky-300'
      : data.counterSource === 'SIMULATION'
      ? 'bg-amber-50 text-amber-800 border-amber-300'
      : 'bg-rose-50 text-rose-800 border-rose-300';

  const boolBadge = (val: boolean, trueLabel = 'TRUE', falseLabel = 'FALSE') => (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border whitespace-nowrap ${
        val
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : 'bg-slate-100 text-slate-600 border-slate-200'
      }`}
    >
      {val ? trueLabel : falseLabel}
    </span>
  );

  const activeListenerEntries = (Object.entries(diag.listenerCounts) as Array<
    [string, ModuleListenerCounts]
  >).filter(([, v]) => v.init > 0 || v.active > 0 || v.teardown > 0);

  const activeOpEntries = (Object.entries(diag.opCounts) as Array<
    [string, ModuleOpCounts]
  >).filter(([, ops]) => (Object.values(ops) as number[]).some(n => n > 0));

  return (
    <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        className="w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between gap-3 bg-slate-50 hover:bg-slate-100 transition cursor-pointer text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Bug className="w-4 h-4 text-slate-700 shrink-0" />
          <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
            Chẩn đoán Telemetry &amp; Firestore Audit (Local Only)
          </span>
          <span className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-extrabold border whitespace-nowrap ${sourceBadgeClass}`}>
            {data.counterSource}
          </span>
        </div>
        <span className="flex items-center gap-1 text-xs font-semibold text-slate-600 shrink-0 whitespace-nowrap">
          <span>{isOpen ? 'Thu gọn' : 'Mở debug'}</span>
          {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </span>
      </button>

      {isOpen && (
        <div className="p-4 border-t border-slate-200 bg-white space-y-3 text-xs">
          {data.pauseReason && (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold">
              Lý do đóng băng / tạm dừng: <span className="font-mono">{data.pauseReason}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">UID đang đăng nhập</span>
              <span className="font-mono font-bold text-slate-900 truncate max-w-[160px]" title={data.uid || ''}>
                {data.uid || 'null'}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">assignedDevice / verify</span>
              <span className="font-mono font-bold text-slate-900">
                {data.assignedDevice || 'unassigned'} ({data.assignmentVerificationState || 'N/A'})
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">Document Path</span>
              <span className="font-mono font-bold text-slate-900 truncate">{data.docPath}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isFirebaseConnected / Quota</span>
              <span className="flex items-center gap-1.5">
                {boolBadge(data.isFirebaseConnected)}
                {data.isQuotaExceeded && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-300">
                    QUOTA
                  </span>
                )}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isSimulating</span>
              {boolBadge(data.isSimulating)}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isPiOnline (timeout {data.piOfflineTimeoutSec}s)</span>
              {boolBadge(data.isPiOnline, 'ONLINE', 'OFFLINE')}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isTelemetryFresh (ngưỡng {data.telemetryFreshnessSec}s)</span>
              {boolBadge(data.isTelemetryFresh, 'FRESH', 'STALE')}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isFaceVerified ({data.faceSessionStatus || 'UNKNOWN'})</span>
              {boolBadge(data.isFaceVerified, 'VERIFIED', 'LOCKED')}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">isPiCounterFresh (office_health_time)</span>
              {boolBadge(data.isPiCounterFresh, 'ACTIVE', 'NONE/STALE')}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">lastPiHeartbeatAt</span>
              <span className="font-mono font-bold text-slate-900">{formatTsWithAge(data.lastPiHeartbeatMs, nowMs)}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">lastTelemetryPacketAt</span>
              <span className="font-mono font-bold text-slate-900">{formatTsWithAge(data.lastTelemetryPacketMs, nowMs)}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">lastPiCounterUpdatedAt</span>
              <span className="font-mono font-bold text-slate-900">{formatTsWithAge(data.lastPiCounterUpdatedMs, nowMs)}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">posture_status (raw → norm)</span>
              <span className="font-mono font-bold text-slate-900">
                {String(data.rawPostureStatus ?? 'null')} → {data.normalizedPostureStatus}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">tracking_active (raw → norm)</span>
              <span className="font-mono font-bold text-slate-900">
                {String(data.rawTrackingActive ?? 'null')} → {String(data.normalizedTrackingActive)}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">inZone / longSittingAlert</span>
              <span className="font-mono font-bold text-slate-900">
                {String(data.inZone)} / {String(data.longSittingAlert)}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">currentVietnamDateKey</span>
              <span className="font-mono font-bold text-slate-900">{data.currentVietnamDateKey}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">lastTimerTickAt</span>
              <span className="font-mono font-bold text-slate-900">{formatTsWithAge(data.lastTimerTickMs, nowMs)}</span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">counterSource</span>
              <span className="font-mono font-extrabold text-slate-900">{data.counterSource}</span>
            </div>

            {data.deviceConnectionStatus && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">deviceConnection / uiStatus</span>
                <span className="font-mono font-bold text-slate-900">
                  {data.deviceConnectionStatus} / {data.systemUiStatus || 'AUTO'}
                </span>
              </div>
            )}

            {data.piSessionId !== undefined && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">piSessionId</span>
                <span className="font-mono font-bold text-slate-900 truncate max-w-[160px]" title={data.piSessionId || ''}>
                  {data.piSessionId || 'null'}
                </span>
              </div>
            )}

            {(data.listenerInitCount !== undefined || data.listenerTeardownCount !== undefined) && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Telemetry listener init / down</span>
                <span className="font-mono font-bold text-slate-900">
                  {data.listenerInitCount ?? 0} / {data.listenerTeardownCount ?? 0}
                </span>
              </div>
            )}

            {data.heartbeatResetCount !== undefined && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">heartbeatResetCount</span>
                <span className="font-mono font-bold text-slate-900 truncate max-w-[160px]" title={data.lastHeartbeatResetReason || ''}>
                  {data.heartbeatResetCount} ({data.lastHeartbeatResetReason || 'none'})
                </span>
              </div>
            )}

            {data.snapshotsReceived !== undefined && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Snapshots (rx / ok / rej)</span>
                <span className="font-mono font-bold text-slate-900">
                  {data.snapshotsReceived} / {data.snapshotsAccepted ?? 0} / {data.snapshotsRejected ?? 0}
                </span>
              </div>
            )}

            {data.lastRejectionReason && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2">
                <span className="text-amber-800 font-medium">lastRejectionReason</span>
                <span className="font-mono font-bold text-amber-900 truncate max-w-[160px]" title={data.lastRejectionReason}>
                  {data.lastRejectionReason}
                </span>
              </div>
            )}

            {data.lastAudioEvent && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">lastAudioGate</span>
                <span className="font-mono font-bold text-slate-900 truncate max-w-[180px]" title={`${data.lastAudioEvent}: ${data.lastAudioReason || ''}`}>
                  {data.lastAudioEvent} ({data.lastAudioReason || 'n/a'})
                </span>
              </div>
            )}
          </div>

          {/* Firestore Audit & Loop Diagnostics (Local Memory Only) */}
          <div className="pt-2 border-t border-slate-200 space-y-2.5">
            <div className="font-bold text-slate-800 uppercase tracking-wider text-[11px]">
              Firestore Read/Write &amp; Assignment Audit (Local Only)
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">setCurrentUserCount</span>
                <span className="font-mono font-bold text-slate-900">{diag.setCurrentUserCount}</span>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">presenceWrite (ok / skip)</span>
                <span className="font-mono font-bold text-slate-900">
                  {diag.presenceWriteCount} / {diag.presenceSkippedCount}
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">profileSync (ok / skip)</span>
                <span className="font-mono font-bold text-slate-900">
                  {diag.profileSyncCount} / {diag.profileSyncSkippedCount}
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Firestore reads / writes</span>
                <span className="font-mono font-bold text-slate-900">
                  {diag.totalReads} / {diag.totalWrites}
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Assignment source / flags</span>
                <span className="font-mono font-bold text-slate-900 truncate max-w-[180px]" title={diag.currentAssignmentMeta.reason}>
                  {diag.currentAssignmentMeta.source} (P:{String(diag.currentAssignmentMeta.hasPendingWrites)}, C:{String(diag.currentAssignmentMeta.fromCache)})
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">quotaExceededCount</span>
                <span className="font-mono font-bold text-slate-900">{diag.quotaExceededCount}</span>
              </div>
            </div>

            {diag.lastFirestoreError && (
              <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 font-mono text-[11px]">
                Last Firestore Error [{diag.lastFirestoreError.module}]: {diag.lastFirestoreError.code} — {diag.lastFirestoreError.message}
              </div>
            )}

            {activeListenerEntries.length > 0 && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] font-bold text-slate-700 mb-1.5">
                  Listeners theo module (active / init / teardown):
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeListenerEntries.map(([mod, c]) => (
                    <span
                      key={mod}
                      className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-slate-800"
                    >
                      {mod}: {c.active}/{c.init}/{c.teardown}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {activeOpEntries.length > 0 && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] font-bold text-slate-700 mb-1.5">
                  Ops theo module:
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeOpEntries.map(([mod, ops]) => {
                    const summary = (Object.entries(ops) as Array<[string, number]>)
                      .filter(([, n]) => n > 0)
                      .map(([op, n]) => `${op}:${n}`)
                      .join(' ');
                    return (
                      <span
                        key={mod}
                        className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-slate-800"
                      >
                        {mod} [{summary}]
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {diag.assignmentHistory.length > 0 && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] font-bold text-slate-700">
                  Lịch sử chuyển trạng thái device/deviceId (mới nhất trước):
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1 font-mono text-[10px]">
                  {diag.assignmentHistory.slice(0, 8).map((ev, idx) => (
                    <div key={`${ev.timestampMs}-${idx}`} className="text-slate-700">
                      [{new Date(ev.timestampMs).toLocaleTimeString('vi-VN', { hour12: false })}] {ev.source} ({ev.verificationState}) dev:{ev.beforeDevice || '""'}→{ev.afterDevice || '""'} devId:{ev.beforeDeviceId || '""'}→{ev.afterDeviceId || '""'} P:{String(ev.hasPendingWrites)} C:{String(ev.fromCache)} • {ev.reason}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

