-- =========================================================================
-- MIGRATION: Decouple long_sitting_alert from posture_status
-- Date: 2026-11-29
-- Safe, additive-only migration for public.telemetry_logs
-- - Preserves all existing rows including legacy posture_status = 4
-- - Does NOT modify RLS policies or drop/alter existing columns
-- =========================================================================

ALTER TABLE public.telemetry_logs
  ADD COLUMN IF NOT EXISTS long_sitting_alert BOOLEAN DEFAULT false;

ALTER TABLE public.telemetry_logs
  ADD COLUMN IF NOT EXISTS continuous_sitting_seconds INT;

CREATE INDEX IF NOT EXISTS idx_telemetry_long_sitting_alert
  ON public.telemetry_logs (long_sitting_alert);

COMMENT ON COLUMN public.telemetry_logs.posture_status IS
  '0: Ngồi đúng, 1: Ngồi sai, 2: Vắng/Ngoài vùng, 3: Sai tư thế lâu, 4: Legacy (chỉ đọc dữ liệu cũ), 5: Đứng, -1: Chưa xác thực/Lỗi';

COMMENT ON COLUMN public.telemetry_logs.long_sitting_alert IS
  'Cờ độc lập cảnh báo ngồi làm việc quá lâu (hoạt động song song với mọi posture_status trừ lúc đã reset)';

COMMENT ON COLUMN public.telemetry_logs.continuous_sitting_seconds IS
  'Thời lượng ngồi liên tục tính bằng giây tại thời điểm ghi nhận log';
