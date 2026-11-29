import React, { useState } from 'react';
import { CheckCircle, AlertOctagon, Info, CameraOff, Camera, UserX, Volume2, UserCheck } from 'lucide-react';
import { HealthTelemetry } from '../types';
import { playErgonomicVoiceAlert } from '../services/sound';

interface PostureVisualizerProps {
  telemetry: HealthTelemetry;
  hasData?: boolean;
  className?: string;
}

export const PostureVisualizer: React.FC<PostureVisualizerProps> = ({ telemetry, hasData = true, className }) => {
  const { postureStatus, postureLabel, image, inZone, trackingActive } = telemetry;
  const [viewMode, setViewMode] = useState<'skeleton' | 'camera'>('skeleton');
  const [isPlayingVoice, setIsPlayingVoice] = useState(false);

  const handleTestPostureVoice = () => {
    setIsPlayingVoice(true);
    playErgonomicVoiceAlert('posture_incorrect');
    setTimeout(() => setIsPlayingVoice(false), 2500);
  };

  // Auto switch to camera view if an image is provided from Pi 4
  React.useEffect(() => {
    if (image && viewMode === 'skeleton') {
      setViewMode('camera');
    }
  }, [image]);

  const labelLower = (postureLabel || '').toLowerCase();
  const isFaceAuthWaitingLabel =
    labelLower.includes('xác thực') ||
    labelLower.includes('xac thuc') ||
    labelLower.includes('verified') ||
    labelLower.includes('đang xác nhận') ||
    labelLower.includes('chờ');

  const isCameraError =
    (postureStatus === -1 && trackingActive === false && !isFaceAuthWaitingLabel && labelLower !== 'chưa có dữ liệu') ||
    Boolean(
      postureLabel &&
        (labelLower.includes('lỗi') ||
          labelLower.includes('error') ||
          labelLower.includes('mất camera') ||
          labelLower.includes('ngắt kết nối'))
    );
  const isVerifying = !isCameraError && postureStatus === -1;

  if (!hasData) {
    return (
      <div className={`rounded-2xl glass-panel border border-white/60 p-3.5 sm:p-5 lg:p-6 shadow-lg flex flex-col justify-between ${className || ''}`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 mb-4">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
              <span>Mô Hình & Chẩn Đoán Tư Thế</span>
              <span className="text-[11px] sm:text-xs font-normal text-slate-500">Phân Tích Cột Sống</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5">Trực quan hóa tư thế cột sống & góc nghiêng cổ từ camera</p>
          </div>
          <span className="self-start sm:self-auto px-2.5 py-1 rounded-full text-[11px] sm:text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">
            Chờ luồng Camera Pi 4
          </span>
        </div>

        <div className="relative flex-1 min-h-[220px] rounded-xl glass-subcard border border-dashed flex flex-col items-center justify-center p-6 text-center">
          <div className="w-12 h-12 rounded-2xl glass-subcard border flex items-center justify-center text-slate-400 mb-3 shadow-2xs">
            <CameraOff className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-slate-800">Chưa có dữ liệu tư thế từ Camera</h3>
          <p className="text-xs text-slate-500 max-w-sm mt-1">
            Hệ thống đang chờ nhận diện tư thế từ Raspberry Pi 4. Khung xương và phân tích công thái học sẽ xuất hiện ngay khi có dữ liệu.
          </p>
        </div>

        <div className="mt-4 p-3.5 rounded-xl glass-subcard border text-xs text-slate-600 flex items-center gap-2">
          <Info className="w-4 h-4 text-sky-600 shrink-0" />
          <span>Lời khuyên công thái học thời gian thực sẽ tự động xuất hiện khi nhận diện tư thế người ngồi.</span>
        </div>
      </div>
    );
  }

  // Ergonomic advice mapping
  const adviceMap: Record<string, { title: string; desc: string; tip: string; color: string }> = {
    camera_error: {
      title: '⚠️ Cảnh báo: Camera ngắt kết nối!',
      desc: 'Hệ thống trên Raspberry Pi 4 không tìm thấy thiết bị USB Camera hoặc camera bị rút ra đột ngột. Vẫn duy trì cập nhật dữ liệu sinh trắc học (Nhịp tim & SpO2).',
      tip: 'Vui lòng kiểm tra lại dây cáp kết nối USB của Camera trên Pi 4.',
      color: 'rose',
    },
    verifying: {
      title: 'Hệ thống đang tích lũy & xác nhận tư thế',
      desc: 'Mô hình phân tích tư thế và bộ lọc thời gian trên Pi 4 đang xử lý chuỗi khung hình để lọc nhiễu trước khi đưa ra kết luận chuẩn xác.',
      tip: 'Hãy ngồi thoải mái tự nhiên, trạng thái tư thế chuẩn sẽ được xác nhận sau vài giây.',
      color: 'sky',
    },
    0: {
      title: 'Tư thế ngồi chuẩn công thái học',
      desc: 'Cột sống ở trạng thái tự nhiên chữ S, mắt ngang 1/3 trên màn hình, góc khuỷu tay và đầu gối ~90 độ.',
      tip: 'Hãy duy trì hít thở sâu và chớp mắt thường xuyên để tránh mỏi mắt.',
      color: 'emerald',
    },
    1: {
      title: 'Cảnh báo: Cột sống đang bị gù hoặc cúi cổ',
      desc: 'Phát hiện đầu nhô về phía trước (Forward Head Posture) hoặc lưng cong quá mức tạo áp lực lên đốt sống cổ C1-C7.',
      tip: 'Hành động ngay: Đẩy lưng sát tựa ghế, nâng cằm nhẹ, điều chỉnh độ cao ghế.',
      color: 'rose',
    },
    3: {
      title: 'Nguy hiểm: Sai tư thế kéo dài vượt ngưỡng an toàn!',
      desc: 'Duy trì tư thế sai kéo dài gây co thắt cơ vai gáy, chèn ép dây thần kinh và suy giảm lưu thông máu.',
      tip: 'Hãy dừng công việc 30 giây: Xoay vai 5 vòng ra sau, ngửa cổ nhìn trần nhà.',
      color: 'rose',
    },
    4: {
      title: 'Không xác định tư thế (dữ liệu cũ) • Ngồi quá lâu',
      desc: 'Bản ghi cũ chỉ lưu dấu hiệu đã ngồi liên tục vượt ngưỡng an toàn (không thể khôi phục tư thế đúng/sai gốc).',
      tip: 'Quy tắc 20-20-20: Đứng dậy đi lấy nước, vươn vai và nhìn xa 6 mét trong 20 giây.',
      color: 'amber',
    },
    5: {
      title: 'Tư thế đứng làm việc (Sit-Stand Mode)',
      desc: 'Bạn đang đứng làm việc. Tư thế đứng giúp giải phóng áp lực lên các đĩa đệm thắt lưng L1-L5, kích hoạt tuần hoàn máu và đốt cháy calo.',
      tip: 'Giữ hai chân vững chắc rộng bằng vai, màn hình nâng ngang tầm mắt để giữ cột sống thẳng tự nhiên.',
      color: 'indigo',
    },
    2: {
      title: 'Chưa phát hiện nhân viên trong vùng giám sát',
      desc: 'Camera chưa nhận diện được người ngồi trong khung hình Monitor Zone. Không có người ở bàn làm việc.',
      tip: 'Vui lòng ngồi vào vị trí làm việc trước camera để bắt đầu theo dõi tư thế tự động.',
      color: 'slate',
    },
  };

  const isStanding = postureStatus === 5 || labelLower.includes('đứng');
  const isOutOfZone = !isCameraError && !isVerifying && !isStanding && (inZone === false || trackingActive === false || labelLower.includes('ngoài vùng'));
  const isAbsent = !isCameraError && !isVerifying && !isStanding && (postureStatus === 2 || isOutOfZone || labelLower.includes('vắng'));

  const currentAdvice = isCameraError ? adviceMap.camera_error : (isVerifying ? adviceMap.verifying : (isAbsent ? adviceMap[2] : (adviceMap[postureStatus] || adviceMap[0])));

  const isGood = !isCameraError && !isAbsent && !isVerifying && postureStatus === 0;
  const isBad = !isCameraError && !isAbsent && !isVerifying && (postureStatus === 1 || postureStatus === 3);
  const isLegacyLong = !isCameraError && !isAbsent && !isVerifying && postureStatus === 4;
  const isSittingLong = !isCameraError && !isAbsent && !isVerifying && (Boolean(telemetry.longSittingAlert) || postureStatus === 4);

  return (
    <div className={`rounded-2xl glass-panel p-4 sm:p-5 lg:p-6 flex flex-col justify-between ${className || ''}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 mb-3 border-b-2 border-slate-800/15">
        <div>
          <h2 className="text-sm sm:text-base font-extrabold text-slate-950">
            Mô Hình & Chẩn Đoán Tư Thế
          </h2>
          <p className="text-xs text-slate-600 font-medium mt-0.5">Phân tích cột sống & thị giác góc nghiêng thời gian thực</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex bg-[#FAF7F0] p-1 rounded-xl border-[1.5px] border-slate-800 text-xs gap-1">
            <button
              type="button"
              onClick={() => setViewMode('skeleton')}
              title="Xem mô hình giải phẫu tư thế ngồi"
              className={`px-2.5 py-1 rounded-lg font-extrabold transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                viewMode === 'skeleton' ? 'bg-[#16B364] text-white border border-slate-900 shadow-[0_2px_0_#0F172A]' : 'text-slate-700 hover:text-slate-950'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>Mô hình</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('camera')}
              title="Xem hình ảnh trực tiếp từ Camera Pi 4"
              className={`px-2.5 py-1 rounded-lg font-extrabold transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                viewMode === 'camera' ? 'bg-[#16B364] text-white border border-slate-900 shadow-[0_2px_0_#0F172A]' : 'text-slate-700 hover:text-slate-950'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Camera</span>
              {image && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse"></span>}
            </button>
          </div>

          <button
            type="button"
            onClick={handleTestPostureVoice}
            disabled={isPlayingVoice}
            title="Nghe thử âm thanh nhắc nhở khi ngồi sai tư thế"
            className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1 transition cursor-pointer whitespace-nowrap ${
              isPlayingVoice
                ? 'bg-[#FBC2C8] text-slate-950 border-2 border-slate-800 animate-pulse'
                : 'tactile-btn-white'
            }`}
          >
            <Volume2 className={`w-3.5 h-3.5 ${isPlayingVoice ? 'text-rose-700' : 'text-slate-700'}`} />
            <span>Thử nhắc</span>
          </button>

          <span className={`px-2.5 py-1 rounded-full text-[10px] sm:text-xs font-extrabold uppercase tracking-wider border-[1.5px] border-slate-800 whitespace-nowrap ${
            isCameraError ? 'bg-[#FBC2C8] text-slate-950' :
            isVerifying ? 'bg-[#BAE0EC] text-slate-950 animate-pulse' :
            isAbsent ? 'bg-[#FDE68A] text-slate-950' :
            isGood ? 'bg-[#B2F5BE] text-slate-950' :
            isBad ? 'bg-[#FBC2C8] text-slate-950 animate-pulse' :
            isStanding ? 'bg-[#BAE0EC] text-slate-950' :
            isLegacyLong ? 'bg-slate-200 text-slate-900' :
            'bg-slate-100 text-slate-700'
          }`}>
            {isCameraError
              ? 'LỖI CAMERA'
              : isVerifying
              ? (isFaceAuthWaitingLabel ? 'CHỜ XÁC THỰC' : 'ĐANG ĐO')
              : isAbsent
              ? 'NGOÀI VÙNG'
              : isLegacyLong
              ? 'Không xác định (dữ liệu cũ)'
              : postureLabel}
          </span>
          {isSittingLong && (
            <span className={`px-2.5 py-1 rounded-full text-[10px] sm:text-xs font-extrabold uppercase tracking-wider border-[1.5px] border-slate-800 whitespace-nowrap ${
              isStanding ? 'bg-indigo-100 text-indigo-950' : 'bg-[#FDE68A] text-slate-950'
            }`}>
              {isStanding ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu'}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-stretch flex-1">
        {/* Visual Container: SVG Skeleton Animation OR Real Camera Frame */}
        {viewMode === 'camera' ? (
          <div className="md:col-span-5 flex flex-col items-center justify-center rounded-xl bg-slate-900 border border-slate-200 min-h-[260px] h-full relative overflow-hidden group shadow-inner">
            {image ? (
              <>
                <img
                  src={image}
                  alt="Pi 4 Camera Frame"
                  className="w-full h-full object-contain bg-black"
                />
                <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 bg-black/75 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/10 text-[10px] font-mono text-emerald-400 z-10 whitespace-nowrap">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping"></span>
                  <span>PI4_CAMERA • TRỰC TIẾP</span>
                </div>

                <div className="absolute bottom-2.5 inset-x-2.5 flex items-center justify-between gap-2 bg-black/85 backdrop-blur-md px-3 py-1.5 rounded-lg border border-white/10 text-xs z-10">
                  <span className="font-semibold text-white flex items-center gap-1.5 truncate">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${isGood ? 'bg-emerald-400' : isBad ? 'bg-rose-400' : 'bg-amber-400'}`}></span>
                    <span className="truncate">{postureLabel}</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-300 shrink-0 whitespace-nowrap">
                    {telemetry.timestamp ? new Date(telemetry.timestamp).toLocaleTimeString('vi-VN') : ''}
                  </span>
                </div>
              </>
            ) : (
              <div className="p-5 text-center flex flex-col items-center justify-center">
                <div className="w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-400 mb-2.5">
                  <CameraOff className="w-6 h-6 text-slate-400" />
                </div>
                <h4 className="text-xs font-bold text-slate-200">{isCameraError ? 'Camera ngắt kết nối' : 'Chưa nhận được khung ảnh từ Pi 4'}</h4>
                <p className="text-[11px] text-slate-400 mt-1 max-w-[240px] leading-relaxed">
                  {isCameraError ? 'Hãy kiểm tra lại cáp kết nối USB của Camera trên Raspberry Pi 4.' : 'Raspberry Pi 4 gửi dữ liệu khung ảnh trực tiếp qua Firebase.'}
                </p>
                <button
                  type="button"
                  onClick={() => setViewMode('skeleton')}
                  className="mt-3 px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-sky-300 transition cursor-pointer flex items-center gap-1.5"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>Xem mô hình mô phỏng</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="md:col-span-5 flex flex-col items-center justify-center p-4 rounded-xl glass-subcard border min-h-[260px] h-full relative overflow-hidden">
            <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.18)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.18)_1px,transparent_1px)] bg-[size:16px_16px] pointer-events-none"></div>

            {image && (
              <div 
                onClick={() => setViewMode('camera')}
                title="Bấm để xem camera thật"
                className="absolute top-2 right-2 w-16 h-12 rounded-lg border-2 border-sky-500 overflow-hidden cursor-pointer shadow-md hover:scale-105 transition z-20 group"
              >
                <img src={image} alt="Camera Pip" className="w-full h-full object-cover" />
                <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                  <Camera className="w-4 h-4 text-white" />
                </div>
              </div>
            )}

            <svg viewBox="0 0 240 220" className="w-full max-w-[220px] h-auto drop-shadow-sm transition-all duration-500">
              <defs>
                <linearGradient id="spineGoodLight" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#10b981" />
                  <stop offset="100%" stopColor="#047857" />
                </linearGradient>
                <linearGradient id="spineBadLight" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#f87171" />
                  <stop offset="100%" stopColor="#b91c1c" />
                </linearGradient>
              </defs>

              <rect x="175" y="110" width="8" height="85" rx="3" fill="#cbd5e1" />
              <rect x="150" y="115" width="55" height="5" rx="2" fill="#94a3b8" />
              <rect x="170" y="70" width="6" height="45" rx="2" fill="#64748b" />
              <path d="M165 72 L165 110" stroke="#0ea5e9" strokeWidth="4" strokeLinecap="round" />
              <rect x="155" y="105" width="22" height="4" rx="1" fill="#94a3b8" />

              <path d="M50 150 L110 150 L105 195 L55 195 Z" fill="#e2e8f0" stroke="#cbd5e1" strokeWidth="2" />
              <rect x="75" y="195" width="10" height="20" fill="#94a3b8" />
              <path d="M55 215 L105 215" stroke="#64748b" strokeWidth="4" strokeLinecap="round" />
              <path d="M55 75 Q60 115 65 150" stroke="#94a3b8" strokeWidth="8" strokeLinecap="round" fill="none" />

              {!isAbsent && !isCameraError ? (
                <g className="transition-all duration-700">
                  <circle
                    cx={isBad ? 108 : 95}
                    cy={isBad ? 54 : (isStanding ? 38 : 45)}
                    r="16"
                    fill={isBad ? '#fee2e2' : (isStanding ? '#e0e7ff' : '#d1fae5')}
                    stroke={isBad ? '#ef4444' : (isStanding ? '#6366f1' : '#10b981')}
                    strokeWidth="3"
                  />
                  
                  <line
                    x1={isBad ? 116 : 103}
                    y1={isBad ? 55 : (isStanding ? 39 : 46)}
                    x2="165"
                    y2="85"
                    stroke={isBad ? '#ef4444' : (isStanding ? '#6366f1' : '#0284c7')}
                    strokeWidth="2"
                    strokeDasharray="4 3"
                  />

                  {isBad ? (
                    <path
                      d="M102 68 Q118 95 90 120 T78 155"
                      fill="none"
                      stroke="url(#spineBadLight)"
                      strokeWidth="7"
                      strokeLinecap="round"
                    />
                  ) : isStanding ? (
                    <path
                      d="M95 54 L95 135"
                      fill="none"
                      stroke="#6366f1"
                      strokeWidth="7"
                      strokeLinecap="round"
                    />
                  ) : (
                    <path
                      d="M93 61 Q95 90 90 115 T82 155"
                      fill="none"
                      stroke="url(#spineGoodLight)"
                      strokeWidth="7"
                      strokeLinecap="round"
                    />
                  )}

                  <path
                    d={isBad ? "M98 85 L125 105 L155 115" : (isStanding ? "M95 70 L120 95 L152 110" : "M92 75 L120 100 L152 115")}
                    fill="none"
                    stroke={isBad ? "#f87171" : (isStanding ? "#6366f1" : "#10b981")}
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  {isStanding ? (
                    <path
                      d="M95 135 L95 210"
                      fill="none"
                      stroke="#4f46e5"
                      strokeWidth="7"
                      strokeLinecap="round"
                    />
                  ) : (
                    <path
                      d="M80 155 L125 155 L130 198"
                      fill="none"
                      stroke="#64748b"
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  <path d={isStanding ? "M95 210 L115 210" : "M125 198 L142 198"} stroke="#475569" strokeWidth="4" strokeLinecap="round" />

                  {isBad && (
                    <>
                      <circle cx="110" cy="85" r="5" fill="#ef4444" className="animate-ping" />
                      <circle cx="110" cy="85" r="4" fill="#dc2626" />
                    </>
                  )}
                </g>
              ) : (
                <g className="transition-all duration-500">
                  <circle cx="95" cy="50" r="16" fill="none" stroke={isCameraError ? '#f87171' : '#94a3b8'} strokeWidth="2" strokeDasharray="4 4" opacity="0.6" />
                  <path d="M95 68 L95 145" stroke={isCameraError ? '#f87171' : '#94a3b8'} strokeWidth="4" strokeDasharray="5 5" opacity="0.6" />
                </g>
              )}
            </svg>

            {/* Bottom status bar in visualizer box to ground the illustration */}
            <div className="relative z-10 w-full pt-2 mt-auto border-t border-slate-200/70 flex items-center justify-between text-[11px] text-slate-700">
              <span className="font-bold">
                {isCameraError
                  ? 'Camera USB: Ngắt kết nối'
                  : isAbsent
                  ? 'Ghế trống: Vắng mặt'
                  : isStanding
                  ? 'Tư thế: Đứng làm việc'
                  : isGood
                  ? 'Đốt sống: Chuẩn S'
                  : isLegacyLong
                  ? 'Dữ liệu cũ: Không xác định'
                  : postureStatus === 3
                  ? 'Cột sống: Sai tư thế lâu'
                  : 'Cột sống: Sai tư thế'}
              </span>
              <span className="font-mono font-extrabold text-slate-800">
                {telemetry.angleNeck !== undefined ? `${telemetry.angleNeck}° cổ` : '90°'}
              </span>
            </div>
          </div>
        )}

        {/* Diagnostic Explanation & Ergonomic Advice (No empty gaps, fills height smoothly) */}
        <div className="md:col-span-7 flex flex-col gap-2.5 sm:gap-3 h-full">
          {/* Diagnostic Status Box */}
          <div className="p-3 sm:p-3.5 rounded-xl glass-subcard border shadow-2xs space-y-1.5">
            <div className="flex items-center gap-2">
              <span className={`p-1.5 rounded-lg shrink-0 ${
                isCameraError ? 'bg-rose-100 text-rose-700' :
                isAbsent ? 'bg-amber-100 text-amber-700' :
                isStanding ? 'bg-indigo-100 text-indigo-700' :
                isGood ? 'bg-emerald-100 text-emerald-700' :
                isBad ? 'bg-rose-100 text-rose-700' :
                isSittingLong ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'
              }`}>
                {isCameraError ? <CameraOff className="w-4 h-4" /> : isAbsent ? <UserX className="w-4 h-4" /> : isStanding ? <UserCheck className="w-4 h-4" /> : isGood ? <CheckCircle className="w-4 h-4" /> : <AlertOctagon className="w-4 h-4" />}
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900">{currentAdvice.title}</h3>
            </div>
            <p className="text-xs text-slate-700 leading-relaxed font-medium">
              {currentAdvice.desc}
            </p>
          </div>

          {/* Ergonomic Tip Box - flex-1 fills the vertical height naturally */}
          <div className="flex-1 p-3.5 sm:p-4 rounded-xl bg-[#BAE0EC]/50 border-2 border-slate-800 shadow-[0_2px_0_#1E293B] flex flex-col justify-center">
            <div className="flex items-center gap-1.5 text-slate-950 text-xs font-extrabold mb-1.5">
              <Info className="w-4 h-4 text-slate-900 shrink-0" />
              <span>Khuyến nghị từ Chuyên viên Công Thái Học:</span>
            </div>
            <p className="text-xs text-slate-900 leading-relaxed font-semibold">
              {currentAdvice.tip}
            </p>
          </div>

          {/* Mini Checklist */}
          {isCameraError ? (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="flex items-center gap-2 p-2 rounded-lg bg-rose-50 border border-rose-200 font-bold text-rose-800">
                <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping"></span>
                <span>Cảm biến Camera: Lỗi</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg bg-emerald-50 border border-emerald-200 font-bold text-emerald-800">
                <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                <span>Luồng Sinh Trắc: Hoạt động</span>
              </div>
            </div>
          ) : isAbsent ? (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="flex items-center gap-2 p-2 rounded-lg glass-subcard border font-semibold text-slate-800">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>
                <span>Trạng thái: Tạm dừng đo</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg glass-subcard border font-semibold text-slate-800">
                <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse"></span>
                <span>Camera: Quét tìm đối tượng</span>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="flex items-center gap-2 p-2 rounded-lg glass-subcard border font-semibold text-slate-800">
                <span className={`w-2 h-2 rounded-full ${isGood ? 'bg-emerald-500' : 'bg-slate-300'}`}></span>
                <span>Góc gập khuỷu tay 90°</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg glass-subcard border font-semibold text-slate-800">
                <span className={`w-2 h-2 rounded-full ${isGood ? 'bg-emerald-500' : isBad ? 'bg-rose-500' : 'bg-slate-300'}`}></span>
                <span>Khoảng cách màn hình 50-70cm</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};