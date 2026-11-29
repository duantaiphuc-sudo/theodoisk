import { HealthTelemetry, AlertThresholds } from '../types';

export interface EvaluatedTelemetryState {
  normalizedStatus: number;
  label: string;
  hasAlert: boolean;
  longSittingAlert: boolean;
  alertType?: string;
  isAway: boolean;
}

/**
 * Seam: Pure telemetry and posture state evaluator conforming to decoupled posture + longSittingAlert rules.
 * Verifies behavior through public interface with zero external side effects.
 */
export function evaluateTelemetryState(
  telemetry: Partial<HealthTelemetry>,
  thresholds: AlertThresholds,
  continuousSittingSeconds: number = 0,
  badPostureSeconds: number = 0
): EvaluatedTelemetryState {
  const trackingActive = telemetry.trackingActive ?? true;
  const inZone = telemetry.inZone ?? true;
  const bpm = telemetry.bpm ?? 0;
  const spo2 = telemetry.spo2 ?? 0;
  const rawStatus = telemetry.postureStatus ?? 0;

  // 1. Presence check: If user left frame or camera inactive -> status 2 (Vắng mặt) unless already -1
  if (!trackingActive || !inZone) {
    return {
      normalizedStatus: rawStatus === -1 ? -1 : 2,
      label: rawStatus === -1 ? 'Chưa xác thực / Lỗi' : '– Vắng',
      hasAlert: false,
      longSittingAlert: false,
      isAway: true,
    };
  }

  // 2. Resolve posture status independently of prolonged sitting
  let normalizedStatus = rawStatus;
  let label = 'Chuẩn';
  const alertParts: string[] = [];

  if (rawStatus === 5) {
    normalizedStatus = 5;
    label = 'Tư thế Đứng';
  } else if (rawStatus === 4) {
    // Legacy posture_status = 4: preserve status 4 without inferring good/bad/absent
    normalizedStatus = 4;
    label = 'Không xác định (dữ liệu cũ)';
  } else if (rawStatus === 3 || (badPostureSeconds >= thresholds.longIncorrectSec && thresholds.longIncorrectSec > 0 && rawStatus === 1)) {
    normalizedStatus = 3;
    label = 'Sai tư thế lâu';
    alertParts.push('Sai tư thế lâu');
  } else if (rawStatus === 1) {
    normalizedStatus = 1;
    label = 'Tư thế sai';
    alertParts.push('Tư thế cúi gập / gù lưng');
  } else {
    normalizedStatus = 0;
    label = 'Chuẩn';
  }

  // 3. Evaluate independent prolonged sitting alert
  const longSittingAlert =
    Boolean(telemetry.longSittingAlert) ||
    rawStatus === 4 ||
    (normalizedStatus !== 5 &&
      normalizedStatus !== 2 &&
      normalizedStatus !== -1 &&
      thresholds.longSittingSec > 0 &&
      continuousSittingSeconds >= thresholds.longSittingSec);

  if (longSittingAlert) {
    alertParts.push(normalizedStatus === 5 ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu');
  }

  // 4. Vital signs alert checks (appended so posture + longSittingAlert remain intact)
  if (bpm > 0 && thresholds.hrMin > 0 && bpm < thresholds.hrMin) {
    alertParts.push(`Nhịp tim thấp (${bpm} BPM < ${thresholds.hrMin})`);
    if (normalizedStatus === 0 && !longSittingAlert) {
      label = 'Nhịp tim chậm';
    }
  } else if (bpm > 0 && thresholds.hrMax > 0 && bpm > thresholds.hrMax) {
    alertParts.push(`Nhịp tim cao (${bpm} BPM > ${thresholds.hrMax})`);
    if (normalizedStatus === 0 && !longSittingAlert) {
      label = 'Nhịp tim nhanh';
    }
  }

  if (spo2 > 0 && thresholds.spo2Min > 0 && spo2 < thresholds.spo2Min) {
    alertParts.push(`Nồng độ oxy thấp (${spo2}% < ${thresholds.spo2Min}%)`);
    if (normalizedStatus === 0 && !longSittingAlert) {
      label = 'SpO2 thấp';
    }
  }

  return {
    normalizedStatus,
    label,
    hasAlert: alertParts.length > 0,
    longSittingAlert,
    alertType: alertParts.length > 0 ? alertParts.join(' • ') : undefined,
    isAway: false,
  };
}
