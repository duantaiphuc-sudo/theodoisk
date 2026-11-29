import React, { useEffect, useState } from 'react';
import { Clock, Armchair, Footprints, AlertTriangle, Flame, RotateCcw, UserMinus, CheckCircle2 } from 'lucide-react';
import { TimeCalculations, AlertThresholds } from '../types';

interface TimeCountersProps {
  timeStats: TimeCalculations;
  thresholds: AlertThresholds;
  onResetTimers: () => void;
  hasData?: boolean;
  longSittingAlert?: boolean;
  postureStatus?: number;
  nextStandReminderAt?: string | number | null;
  nextStandReminderInSec?: number | null;
}

export const TimeCounters: React.FC<TimeCountersProps> = ({
  timeStats,
  thresholds,
  onResetTimers,
  hasData = true,
  longSittingAlert = false,
  postureStatus,
  nextStandReminderAt,
  nextStandReminderInSec,
}) => {
  const {
    sittingSeconds,
    standingSeconds = 0,
    movingSeconds,
    badPostureSeconds,
    continuousSittingSeconds,
    continuousStandingSeconds = 0,
  } = timeStats;

  const standingTargetSec = thresholds.standingTargetSec || 300;
  const standingResetSec = thresholds.standingResetSec ?? standingTargetSec;
  const standReminderRepeatSec = Math.max(0, Number(thresholds.standReminderRepeatSec ?? 300));
  const isRepeatReminderEnabled = standReminderRepeatSec > 0;
  const isStandingNow = postureStatus === 5 || continuousStandingSeconds > 0;
  const isLongSittingActive = Boolean(longSittingAlert) || continuousSittingSeconds >= thresholds.longSittingSec;

  const effectiveNextReminderAt = nextStandReminderAt ?? timeStats.nextStandReminderAt ?? null;
  const effectiveNextReminderInSec = nextStandReminderInSec ?? timeStats.nextStandReminderInSec ?? null;

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isRepeatReminderEnabled || !isLongSittingActive || effectiveNextReminderAt === null || effectiveNextReminderAt === undefined) {
      return;
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRepeatReminderEnabled, isLongSittingActive, effectiveNextReminderAt]);

  let piCountdownSeconds: number | null = null;
  if (isRepeatReminderEnabled && isLongSittingActive) {
    if (effectiveNextReminderAt !== null && effectiveNextReminderAt !== undefined) {
      const targetMs =
        typeof effectiveNextReminderAt === 'number'
          ? (effectiveNextReminderAt > 1e11 ? effectiveNextReminderAt : effectiveNextReminderAt * 1000)
          : Date.parse(String(effectiveNextReminderAt));
      if (!isNaN(targetMs)) {
        piCountdownSeconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
      }
    } else if (typeof effectiveNextReminderInSec === 'number' && Number.isFinite(effectiveNextReminderInSec)) {
      piCountdownSeconds = Math.max(0, Math.floor(effectiveNextReminderInSec));
    }
  }

  const formatHMS = (seconds: number) => {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  };

  const formatMS = (seconds: number) => {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  };

  // Percentages for threshold progress
  const badPosturePercent = Math.min(100, Math.round((badPostureSeconds / Math.max(1, thresholds.incorrectPostureSec)) * 100));
  const continuousSittingPercent = Math.min(100, Math.round((continuousSittingSeconds / Math.max(1, thresholds.longSittingSec)) * 100));
  const standingProgressPercent = Math.min(100, Math.round((continuousStandingSeconds / Math.max(1, standingTargetSec)) * 100));
  const isStandingGoalReached = continuousStandingSeconds >= standingTargetSec;

  return (
    <div className="rounded-2xl glass-panel p-4 sm:p-5 lg:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-sm sm:text-base font-extrabold text-slate-950 flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-[#BAE0EC] border-[1.5px] border-slate-800 flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4 text-slate-900 shrink-0" />
            </span>
            <span>Thống Kê Thời Gian Hoạt Động & Chu Kỳ Đứng Ngồi</span>
          </h2>
          <p className="text-xs text-slate-600 font-medium mt-0.5">Tự động đếm thời gian ngồi, đứng làm việc và cảnh báo chu kỳ Sit-Stand công thái học</p>
        </div>

        <button
          onClick={onResetTimers}
          title="Đặt lại các bộ đếm thời gian"
          className="self-start sm:self-auto tactile-btn-white flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs cursor-pointer whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5 text-slate-700" />
          <span>Reset bộ đếm</span>
        </button>
      </div>

      {/* Grid 5 cards đồng bộ chuẩn màu: Ngồi (Sky), Đứng (Indigo), Rời ghế (Slate), Sai tư thế (Rose), Ngồi liên tục (Amber) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3.5 lg:gap-4">
        {/* 1. Tổng thời gian ngồi */}
        <div className="p-3.5 sm:p-4 rounded-xl glass-subcard border flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
              <span className="flex items-center gap-1.5 font-semibold text-[11px] sm:text-xs truncate">
                <Armchair className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                <span className="truncate">Thời Gian Ngồi</span>
              </span>
            </div>
            <div className="text-lg sm:text-xl lg:text-2xl font-bold font-mono text-slate-900">
              {hasData ? formatHMS(sittingSeconds) : '--:--:--'}
            </div>
          </div>
          <div className="text-[10px] sm:text-[11px] text-slate-500 mt-2 truncate">
            {hasData ? 'Đang ngồi làm việc' : 'Chờ phát hiện người'}
          </div>
        </div>

        {/* 2. Tổng thời gian ĐỨNG (Indigo) */}
        <div className={`p-3.5 sm:p-4 rounded-xl border flex flex-col justify-between transition ${
          continuousStandingSeconds > 0 ? 'bg-indigo-50/70 border-indigo-200' : 'glass-subcard'
        }`}>
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
              <span className="flex items-center gap-1.5 font-semibold text-[11px] sm:text-xs truncate">
                <Footprints className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="truncate">Thời Gian Đứng</span>
              </span>
              {continuousStandingSeconds > 0 && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold whitespace-nowrap">
                  ĐANG ĐỨNG
                </span>
              )}
            </div>
            <div className="text-lg sm:text-xl lg:text-2xl font-bold font-mono text-slate-900">
              {hasData ? formatHMS(standingSeconds) : '--:--:--'}
            </div>
          </div>
          <div className="text-[10px] sm:text-[11px] text-slate-500 mt-2 truncate">
            {continuousStandingSeconds > 0
              ? `Liên tục: ${formatMS(continuousStandingSeconds)} / ${Math.floor(standingTargetSec / 60)}p`
              : 'Sit-Stand công thái học'}
          </div>
        </div>

        {/* 3. Tổng thời gian vắng mặt (Chạy khi trạng thái là Vắng mặt) */}
        <div className="p-3.5 sm:p-4 rounded-xl glass-subcard border flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
              <span className="flex items-center gap-1.5 font-semibold text-[11px] sm:text-xs truncate">
                <UserMinus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="truncate">Thời Gian Rời Ghế</span>
              </span>
            </div>
            <div className="text-lg sm:text-xl lg:text-2xl font-bold font-mono text-slate-700">
              {hasData ? formatHMS(movingSeconds) : '--:--:--'}
            </div>
          </div>
          <div className="text-[10px] sm:text-[11px] text-slate-500 mt-2 truncate">
            {hasData ? 'Rời ghế hoặc ngoài camera' : 'Đang chờ cảm biến'}
          </div>
        </div>

        {/* 4. Thời gian sai tư thế hiện tại */}
        <div className={`p-3.5 sm:p-4 rounded-xl border transition flex flex-col justify-between ${
          hasData && badPostureSeconds > 0 ? 'bg-rose-50/70 border-rose-200' : 'glass-subcard'
        }`}>
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
              <span className="flex items-center gap-1 font-semibold text-rose-700 text-[11px] sm:text-xs truncate">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Sai Tư Thế</span>
              </span>
              <span className="text-[10px] sm:text-[11px] font-mono text-slate-500 whitespace-nowrap font-medium">
                {hasData ? `${badPostureSeconds}s/${thresholds.incorrectPostureSec}s` : '--'}
              </span>
            </div>
            <div className="text-lg sm:text-xl lg:text-2xl font-bold font-mono text-rose-700">
              {hasData ? formatMS(badPostureSeconds) : '00:00'}
            </div>
          </div>
          <div className="mt-2">
            <div className="tactile-progress-track">
              <div
                className={`h-full transition-all duration-300 rounded-full ${
                  badPosturePercent >= 100 ? 'bg-rose-600 animate-pulse' : 'bg-rose-500'
                }`}
                style={{ width: `${badPosturePercent}%` }}
              ></div>
            </div>
            <div className="text-[10px] sm:text-[11px] text-rose-700 font-bold mt-1 truncate">
              {badPostureSeconds >= thresholds.incorrectPostureSec ? '⚠️ Đã kích hoạt chuông' : 'Tự reset khi ngồi đúng'}
            </div>
          </div>
        </div>

        {/* 5. Thời gian ngồi liên tục */}
        <div className={`p-3.5 sm:p-4 rounded-xl border transition flex flex-col justify-between col-span-2 sm:col-span-1 ${
          isLongSittingActive ? 'bg-[#FDE68A]/70 border-2 border-slate-800' : 'glass-subcard'
        }`}>
          <div>
            <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
              <span className="flex items-center gap-1 font-bold text-amber-800 text-[11px] sm:text-xs truncate">
                <Flame className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Ngồi Liên Tục</span>
              </span>
              <span className="text-[10px] sm:text-[11px] font-mono text-slate-600 whitespace-nowrap font-bold">
                {Math.floor(continuousSittingSeconds / 60)}p/{Math.floor(thresholds.longSittingSec / 60)}p
              </span>
            </div>
            <div className="text-lg sm:text-xl lg:text-2xl font-extrabold font-mono text-amber-900">
              {formatHMS(continuousSittingSeconds)}
            </div>
          </div>
          <div className="mt-2">
            <div className="tactile-progress-track">
              <div
                className={`h-full transition-all duration-300 rounded-full ${
                  isLongSittingActive || continuousSittingPercent >= 100 ? 'bg-amber-600 animate-pulse' : 'bg-amber-500'
                }`}
                style={{ width: `${isLongSittingActive ? 100 : continuousSittingPercent}%` }}
              ></div>
            </div>
            <div className="text-[10px] sm:text-[11px] text-amber-800 font-bold mt-1 truncate">
              {isLongSittingActive
                ? isStandingNow
                  ? 'Đang trong chu kỳ nghỉ'
                  : '🕒 Ngồi quá lâu — hãy đứng dậy'
                : 'Đếm liên tục'}
            </div>
          </div>
        </div>
      </div>

      {/* Sit-to-Stand Cycle Live Status Card */}
      <div className={`mt-3.5 p-3.5 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
        continuousStandingSeconds > 0 || postureStatus === 5
          ? isStandingGoalReached && !longSittingAlert
            ? 'bg-emerald-50/80 border-emerald-300 text-emerald-900 shadow-xs'
            : 'bg-indigo-50/70 border-indigo-200 text-slate-900'
          : isLongSittingActive
          ? 'bg-amber-50/80 border-amber-300 text-amber-900'
          : 'glass-subcard text-slate-800'
      }`}>
        <div className="flex items-center gap-3">
          <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
            continuousStandingSeconds > 0 || postureStatus === 5
              ? isStandingGoalReached && !longSittingAlert
                ? 'bg-emerald-100 text-emerald-700 border-emerald-300'
                : 'bg-indigo-100 text-indigo-700 border-indigo-200 shadow-2xs'
              : isLongSittingActive
              ? 'bg-amber-100 text-amber-700 border-amber-300'
              : 'glass-subcard text-slate-600 shadow-2xs'
          }`}>
            {continuousStandingSeconds > 0 || postureStatus === 5 ? (
              isStandingGoalReached && !longSittingAlert ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <Footprints className="w-5 h-5 text-indigo-600" />
            ) : (
              <Clock className="w-5 h-5 text-sky-600" />
            )}
          </div>
          <div>
            <div className="text-xs font-bold flex items-center gap-1.5 flex-wrap">
              <span>Chu kỳ Đứng - Ngồi (Sit-Stand Cycle):</span>
              {continuousStandingSeconds > 0 || postureStatus === 5 ? (
                longSittingAlert ? (
                  <span className="text-indigo-800 font-extrabold">
                    ĐANG TRONG CHU KỲ NGHỈ ({formatMS(continuousStandingSeconds)} / {formatMS(standingResetSec)})
                  </span>
                ) : isStandingGoalReached ? (
                  <span className="text-emerald-700 font-extrabold flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 inline" /> ĐÃ ĐẠT MỤC TIÊU ĐỨNG ({Math.floor(standingTargetSec / 60)} phút)!
                  </span>
                ) : (
                  <span className="text-indigo-700 font-extrabold">
                    ĐANG ĐỨNG LÀM VIỆC ({formatMS(continuousStandingSeconds)} / {Math.floor(standingTargetSec / 60)}:00)
                  </span>
                )
              ) : isLongSittingActive ? (
                <span className="text-amber-800 font-extrabold">NGỒI QUÁ LÂU! HÃY ĐỨNG DẬY LÀM VIỆC</span>
              ) : (
                <span className="text-slate-600 font-medium">Đang ngồi làm việc tiêu chuẩn</span>
              )}
            </div>
            <p className="text-[11px] opacity-90 mt-0.5">
              {continuousStandingSeconds > 0 || postureStatus === 5 ? (
                longSittingAlert
                  ? `Đứng liên tục đủ ${formatMS(standingResetSec)} Raspberry Pi sẽ xóa cảnh báo ngồi quá lâu và lịch nhắc.`
                  : isStandingGoalReached
                  ? 'Tuyệt vời! Cột sống đã được giải phóng áp lực. Bạn có thể ngồi xuống tiếp tục làm việc.'
                  : `Hệ thống sẽ ghi nhận khi bạn đứng đủ ${Math.floor(standingTargetSec / 60)} phút khuyến nghị.`
              ) : isLongSittingActive ? (
                isRepeatReminderEnabled
                  ? `Bạn đã ngồi quá ngưỡng ${Math.floor(thresholds.longSittingSec / 60)} phút. Raspberry Pi nhắc đứng lặp lại mỗi ${formatMS(standReminderRepeatSec)}.`
                  : 'Bạn đã ngồi quá lâu. Đã tắt nhắc đứng lặp lại (0s) — giữ cảnh báo cho tới khi đứng đủ thời gian reset.'
              ) : (
                `Mục tiêu: Cứ sau ${Math.floor(thresholds.longSittingSec / 60)} phút ngồi, đứng dậy làm việc ${Math.floor(standingTargetSec / 60)} phút.`
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:items-end gap-2 shrink-0">
          {/* Countdown chip from Pi data ONLY when standReminderRepeatSec > 0 and longSittingAlert is active */}
          {isRepeatReminderEnabled && isLongSittingActive && piCountdownSeconds !== null && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 border border-amber-300 text-[11px] font-mono font-bold text-amber-900 whitespace-nowrap">
              <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              <span>Nhắc lại sau: {formatMS(piCountdownSeconds)}</span>
            </div>
          )}

          {/* Visual Progress Bar for Standing Goal */}
          {(continuousStandingSeconds > 0 || postureStatus === 5) && (
            <div className="min-w-[160px] sm:w-48 shrink-0">
              <div className="flex items-center justify-between text-[11px] font-mono font-bold mb-1">
                <span>{longSittingAlert ? 'Tiến độ reset ngồi:' : 'Tiến độ đứng:'}</span>
                <span>
                  {longSittingAlert
                    ? `${Math.min(100, Math.round((continuousStandingSeconds / Math.max(1, standingResetSec)) * 100))}%`
                    : `${standingProgressPercent}%`}
                </span>
              </div>
              <div className="tactile-progress-track">
                <div
                  className="tactile-progress-fill"
                  style={{
                    width: `${
                      longSittingAlert
                        ? Math.min(100, Math.round((continuousStandingSeconds / Math.max(1, standingResetSec)) * 100))
                        : standingProgressPercent
                    }%`,
                  }}
                ></div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
