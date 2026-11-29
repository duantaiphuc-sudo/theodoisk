import React, { useState, useMemo } from 'react';
import { 
  Download, 
  Search, 
  RefreshCw, 
  AlertCircle, 
  CheckCircle2, 
  Cloud, 
  Trash2, 
  Calendar, 
  Clock, 
  Filter, 
  Database,
  FileText,
  UserCheck,
  ShieldAlert,
  Hourglass
} from 'lucide-react';
import { TelemetryLog, AuthUser, SupabaseConnectionConfig } from '../types';
import { exportHealthReportToPDF } from '../services/pdfExportService';
import { getCurrentUser } from '../services/authService';
import { 
  normalizeDateFormatted, 
  getSavedSupabaseConfig, 
  disconnectSupabase, 
  reconnectSupabase 
} from '../services/supabaseService';

type PostureCategory = 'good' | 'standing' | 'bad' | 'presence' | 'legacy_unknown' | 'stranger' | 'unknown';

interface AlertBadgeItem {
  key: string;
  label: string;
  tone: 'rose' | 'amber' | 'indigo';
}

export function isRecordLongSitting(item: TelemetryLog): boolean {
  const aType = (item.alertType || '').toLowerCase();
  return Boolean(
    item.longSittingAlert ||
    item.postureStatus === 4 ||
    aType.includes('ngồi quá lâu') ||
    aType.includes('chu kỳ nghỉ')
  );
}

export function getLogPostureDisplay(item: TelemetryLog): { label: string; category: PostureCategory } {
  const pStatus = item.postureStatus;
  const pLabel = (item.postureLabel || '').toLowerCase();
  const aType = (item.alertType || '').toLowerCase();

  if (pStatus === 4 || pLabel.includes('dữ liệu cũ')) {
    return { label: 'Không xác định (dữ liệu cũ)', category: 'legacy_unknown' };
  }
  if (pStatus === 0 || pLabel === 'đúng' || pLabel.includes('tư thế đúng') || pLabel.includes('ngồi đúng')) {
    return { label: 'Ngồi đúng', category: 'good' };
  }
  if ((pStatus === 5 || pLabel.includes('đứng')) && !pLabel.includes('không ngồi') && pStatus !== 2) {
    return { label: 'Đứng', category: 'standing' };
  }
  if (pStatus === 3 || pLabel.includes('sai tư thế lâu')) {
    return { label: 'Sai tư thế lâu', category: 'bad' };
  }
  if (pStatus === 1 || pLabel.includes('sai') || pLabel.includes('gù') || pLabel.includes('cúi')) {
    return { label: 'Ngồi sai', category: 'bad' };
  }
  if (
    pStatus === 2 ||
    pLabel.includes('vắng') ||
    pLabel.includes('ngoài vùng') ||
    pLabel.includes('rời ghế') ||
    pLabel.includes('không ngồi')
  ) {
    return { label: 'Vắng', category: 'presence' };
  }
  if (
    pLabel.includes('người lạ') ||
    pLabel.includes('không khớp') ||
    pLabel.includes('an ninh') ||
    aType.includes('người lạ') ||
    aType.includes('không khớp')
  ) {
    return { label: 'Chưa xác định', category: 'stranger' };
  }
  return { label: 'Chưa xác định', category: 'unknown' };
}

export function getLogAlertBadges(item: TelemetryLog): AlertBadgeItem[] {
  const badges: AlertBadgeItem[] = [];
  const seen = new Set<string>();

  const pushBadge = (label: string, tone: AlertBadgeItem['tone']) => {
    const clean = label.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    badges.push({ key, label: clean, tone });
  };

  const pStatus = item.postureStatus;
  const isLongSitting = isRecordLongSitting(item);
  const aTypeRaw = (item.alertType || '').trim();
  const aTypeLower = aTypeRaw.toLowerCase();

  if (pStatus === 3 || aTypeLower.includes('sai tư thế lâu')) {
    pushBadge('Sai tư thế lâu', 'rose');
  } else if (pStatus === 1 || aTypeLower === 'sai tư thế') {
    pushBadge('Sai tư thế', 'rose');
  }

  if (isLongSitting) {
    if (pStatus === 5) {
      pushBadge('Đang trong chu kỳ nghỉ', 'indigo');
    } else {
      pushBadge('Ngồi quá lâu', 'amber');
    }
  }

  if (aTypeRaw) {
    const parts = aTypeRaw.split(/[•|;]+/).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (
        lower === 'bình thường' ||
        lower.includes('tư thế đúng') ||
        lower === 'đúng' ||
        lower === 'sai tư thế' ||
        lower === 'sai tư thế lâu' ||
        lower === 'ngồi quá lâu' ||
        lower === 'đang trong chu kỳ nghỉ'
      ) {
        continue;
      }
      if (lower.includes('ngoài vùng') || lower.includes('nhắc') || lower.includes('ngồi lâu')) {
        pushBadge(part, 'amber');
      } else {
        pushBadge(part, 'rose');
      }
    }
  }

  if (badges.length === 0 && item.hasAlert && !aTypeLower.includes('đúng') && aTypeLower !== 'bình thường') {
    pushBadge(aTypeRaw || 'Cảnh báo', 'rose');
  }

  return badges;
}

interface HistoryLogsProps {
  history: TelemetryLog[];
  currentUser?: AuthUser | null;
  selectedAccountFilter?: string;
  onSelectAccountFilter?: (acc: string) => void;
  onClearHistory?: (targetAccount?: string) => void;
  onDeleteSingleLog?: (id: string) => void;
  onRefreshHistory?: () => void;
  isSyncing?: boolean;
  isManager?: boolean;
  onOpenSupabase?: () => void;
  supabaseConfig?: SupabaseConnectionConfig;
  onToggleSupabase?: () => void;
}

export const HistoryLogs: React.FC<HistoryLogsProps> = ({ 
  history, 
  currentUser,
  selectedAccountFilter: propAccountFilter,
  onSelectAccountFilter,
  onClearHistory, 
  onDeleteSingleLog,
  onRefreshHistory,
  isSyncing = false,
  isManager = false,
  onOpenSupabase,
  supabaseConfig: propSupabaseConfig,
  onToggleSupabase
}) => {
  const [internalSupabaseConfig, setInternalSupabaseConfig] = useState<SupabaseConnectionConfig>(() => getSavedSupabaseConfig());

  // Lắng nghe sự kiện cấu hình Supabase thay đổi để cập nhật trạng thái tức thì
  React.useEffect(() => {
    const handleConfigChange = (e: any) => {
      if (e?.detail) {
        setInternalSupabaseConfig(e.detail);
      } else {
        setInternalSupabaseConfig(getSavedSupabaseConfig());
      }
    };
    window.addEventListener('supabase-config-changed', handleConfigChange);
    return () => window.removeEventListener('supabase-config-changed', handleConfigChange);
  }, []);

  const activeSupabaseConfig = propSupabaseConfig || internalSupabaseConfig;
  const isSupaConnected = activeSupabaseConfig.isConnected !== false;

  const handleToggleSupabase = () => {
    if (onToggleSupabase) {
      onToggleSupabase();
    } else {
      if (isSupaConnected) {
        const updated = disconnectSupabase();
        setInternalSupabaseConfig(updated);
      } else {
        const updated = reconnectSupabase();
        setInternalSupabaseConfig(updated);
      }
    }
  };
  const [searchTerm, setSearchTerm] = useState('');
  const [filterPosture, setFilterPosture] = useState<string>('all');
  const [filterDate, setFilterDate] = useState<string>('all');
  const [showConfirmClear, setShowConfirmClear] = useState<false | 'current' | 'all'>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Distinct accounts found in history
  const distinctAccounts = useMemo(() => {
    const map = new Map<string, { id: string; name: string; email: string; count: number }>();
    
    if (currentUser) {
      map.set(currentUser.id, {
        id: currentUser.id,
        name: currentUser.fullName || currentUser.username,
        email: currentUser.email,
        count: 0
      });
    }

    history.forEach(item => {
      const accId = item.userId || item.userEmail || 'unknown';
      let accName = item.userName || item.userEmail || 'Người dùng';
      if (currentUser && (accId === currentUser.id || item.userEmail?.toLowerCase() === currentUser.email?.toLowerCase())) {
        accName = currentUser.fullName || currentUser.username;
      }
      const accEmail = item.userEmail || '';

      if (!map.has(accId)) {
        map.set(accId, { id: accId, name: accName, email: accEmail, count: 0 });
      }
      map.get(accId)!.count++;
    });

    return Array.from(map.values());
  }, [history, currentUser]);

  const [internalAccountFilter, setInternalAccountFilter] = useState<string>('all');
  const selectedAccountFilter = propAccountFilter !== undefined ? propAccountFilter : internalAccountFilter;
  const setSelectedAccountFilter = (acc: string) => {
    setInternalAccountFilter(acc);
    onSelectAccountFilter?.(acc);
  };

  // Base history filtered by user account isolation:
  // Cả Admin và Nhân viên trong trang Nhật Ký Dữ Liệu đều CHỈ XEM dữ liệu đo của riêng tài khoản mình.
  // Muốn xem dữ liệu người khác thì vào mục Danh Mục Quản Trị.
  const userFilteredHistory = useMemo(() => {
    if (!currentUser) return [];
    return history.filter(item => {
      const matchId = item.userId === currentUser.id;
      const matchEmail = Boolean(item.userEmail && currentUser.email && item.userEmail.toLowerCase() === currentUser.email.toLowerCase());
      return matchId || matchEmail;
    });
  }, [history, currentUser]);

  // Extract unique available dates from user-filtered logs (chuẩn hóa về định dạng duy nhất DD/MM/YYYY)
  const availableDates = useMemo(() => {
    const dates = new Set<string>();
    userFilteredHistory.forEach(item => {
      const normalized = normalizeDateFormatted(item.dateFormatted || item.timestamp);
      if (normalized) {
        dates.add(normalized);
      }
    });
    return Array.from(dates).sort((a, b) => {
      try {
        const [d1, m1, y1] = a.split('/').map(Number);
        const [d2, m2, y2] = b.split('/').map(Number);
        return new Date(y2, m2 - 1, d2).getTime() - new Date(y1, m1 - 1, d1).getTime();
      } catch {
        return b.localeCompare(a);
      }
    });
  }, [userFilteredHistory]);

  // Thống kê số lượng theo từng phân loại chuẩn xác, không gộp nhầm mã cũ 4 vào vắng/sai
  const counts = useMemo(() => {
    let good = 0;
    let standing = 0;
    let bad = 0;
    let longSitting = 0;
    let presence = 0;
    let stranger = 0;

    userFilteredHistory.forEach(item => {
      const { category } = getLogPostureDisplay(item);
      if (isRecordLongSitting(item)) {
        longSitting++;
      }

      if (category === 'good') {
        good++;
      } else if (category === 'standing') {
        standing++;
      } else if (category === 'bad') {
        bad++;
      } else if (category === 'presence') {
        presence++;
      } else if (category === 'stranger') {
        stranger++;
      }
    });

    return {
      all: userFilteredHistory.length,
      good,
      standing,
      bad,
      longSitting,
      presence,
      stranger
    };
  }, [userFilteredHistory]);

  const filteredLogs = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return userFilteredHistory.filter(item => {
      const dateStr = normalizeDateFormatted(item.dateFormatted || item.timestamp) || '';
      const timeStr = item.timeFormatted || '';
      const dateTimeStr = item.dateTimeFormatted || `${dateStr} ${timeStr}`;
      const postureInfo = getLogPostureDisplay(item);
      const alertLabels = getLogAlertBadges(item).map(b => b.label).join(' ');

      const matchesSearch =
        !term ||
        dateStr.toLowerCase().includes(term) ||
        timeStr.toLowerCase().includes(term) ||
        dateTimeStr.toLowerCase().includes(term) ||
        item.postureLabel.toLowerCase().includes(term) ||
        postureInfo.label.toLowerCase().includes(term) ||
        alertLabels.toLowerCase().includes(term) ||
        (item.userName && item.userName.toLowerCase().includes(term)) ||
        (item.userEmail && item.userEmail.toLowerCase().includes(term)) ||
        String(item.bpm).includes(term) ||
        String(item.spo2).includes(term);

      if (!matchesSearch) return false;

      if (filterDate !== 'all' && dateStr !== filterDate) {
        return false;
      }

      if (filterPosture === 'all') return true;
      if (filterPosture === 'good') return postureInfo.category === 'good';
      if (filterPosture === 'standing') return postureInfo.category === 'standing';
      if (filterPosture === 'bad') return postureInfo.category === 'bad';
      if (filterPosture === 'long_sitting') return isRecordLongSitting(item);
      if (filterPosture === 'presence') return postureInfo.category === 'presence';
      if (filterPosture === 'stranger') return postureInfo.category === 'stranger';
      return true;
    });
  }, [userFilteredHistory, searchTerm, filterPosture, filterDate]);

  const handleExportCSV = () => {
    const exportLogs = filteredLogs.length > 0 ? filteredLogs : userFilteredHistory;
    if (exportLogs.length === 0) return;

    const headers = [
      'Mã bản ghi',
      'Tài khoản',
      'Ngày ghi',
      'Giờ ghi',
      'Thời gian chuẩn (ISO)',
      'Nhịp tim (BPM)',
      'Nồng độ oxy (SpO2 %)',
      'Mã tư thế',
      'Tên tư thế',
      'Cảnh báo ngồi quá lâu',
      'Thời gian ngồi liên tục (s)',
      'Trong vùng quan sát',
      'Có cảnh báo',
      'Loại cảnh báo'
    ];
    const rows = exportLogs.map(item => {
      const postureInfo = getLogPostureDisplay(item);
      const isLongSitting = isRecordLongSitting(item);
      const longSittingLabel = isLongSitting
        ? (item.postureStatus === 5 ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu')
        : 'Không';
      const alertBadgesText = getLogAlertBadges(item).map(b => b.label).join(' • ');

      return [
        `"${item.id}"`,
        `"${item.userName || item.userEmail || ''}"`,
        `"${item.dateFormatted || ''}"`,
        `"${item.timeFormatted}"`,
        `"${item.timestamp}"`,
        item.bpm,
        item.spo2,
        item.postureStatus,
        `"${postureInfo.label}"`,
        `"${longSittingLabel}"`,
        item.continuousSittingSeconds ?? '',
        item.trackingActive ? 'Có' : 'Không',
        (item.hasAlert || isLongSitting) ? 'Có' : 'Không',
        `"${alertBadgesText || (isLongSitting ? longSittingLabel : 'Bình thường')}"`,
      ];
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    const todayStr = new Date().toISOString().split('T')[0];
    const accSlug = selectedAccountFilter !== 'all' ? `_${selectedAccountFilter}` : '';
    link.setAttribute('download', `nhat_ky_suc_khoe_tu_the${accSlug}_${todayStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportPDF = () => {
    const exportLogs = filteredLogs.length > 0 ? filteredLogs : userFilteredHistory;
    if (exportLogs.length === 0) return;
    let targetUser = currentUser || getCurrentUser();
    if (selectedAccountFilter !== 'all') {
      const found = distinctAccounts.find(a => a.id === selectedAccountFilter);
      if (found) {
        targetUser = {
          id: found.id,
          username: found.name,
          fullName: found.name,
          email: found.email,
          role: 'employee',
        };
      }
    }
    exportHealthReportToPDF({
      currentUser: targetUser,
      historyLogs: exportLogs,
    });
  };

  const currentTargetAccountObj = useMemo(() => {
    if (!isManager || selectedAccountFilter === currentUser?.id) {
      return { id: currentUser?.id, name: currentUser?.fullName || currentUser?.username || 'Cá nhân' };
    }
    if (selectedAccountFilter === 'all') {
      return { id: 'all', name: 'Tất cả tài khoản' };
    }
    const found = distinctAccounts.find(a => a.id === selectedAccountFilter);
    return { id: selectedAccountFilter, name: found?.name || selectedAccountFilter };
  }, [isManager, selectedAccountFilter, currentUser, distinctAccounts]);

  const handleConfirmClear = (scope: 'current' | 'all') => {
    if (onClearHistory) {
      if (scope === 'all') {
        onClearHistory('all');
      } else {
        const targetId = (!isManager || selectedAccountFilter === 'all')
          ? (currentUser?.id || '')
          : selectedAccountFilter;
        onClearHistory(targetId);
      }
    }
    setShowConfirmClear(false);
  };

  const handleDeleteItem = (id: string) => {
    if (onDeleteSingleLog) {
      onDeleteSingleLog(id);
    }
    setDeletingId(null);
  };

  return (
    <div className="glass-panel rounded-2xl p-4 sm:p-5 lg:p-6 text-slate-900 transition-all">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b-2 border-slate-800/15 mb-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
              <span>Nhật Ký Dữ Liệu Sức Khỏe & Tư Thế</span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-[#FAF7F0] text-slate-900 border-[1.5px] border-slate-800">
                {filteredLogs.length}/{userFilteredHistory.length} bản ghi
              </span>
            </h2>
            {/* Account scope badge */}
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#BAE0EC] border-[1.5px] border-slate-800 text-slate-900 text-[11px] font-mono font-bold whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-[#16B364]"></span>
              <span>Dữ liệu cá nhân: {currentUser?.fullName || currentUser?.username} ({currentUser?.email})</span>
            </span>
          </div>
        </div>

        {/* Action Controls Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Supabase SQL Button */}
          {onOpenSupabase && (
            <button
              onClick={onOpenSupabase}
              title="Cấu hình và truy xuất dữ liệu từ Supabase PostgreSQL"
              className="flex items-center gap-1.5 h-9 px-3 rounded-xl bg-[#B2F5BE] hover:bg-[#9eeea9] text-slate-900 border-2 border-slate-800 shadow-[0_2px_0_#1E293B] text-xs font-bold whitespace-nowrap cursor-pointer transition"
            >
              <Database className="w-3.5 h-3.5 text-slate-900 shrink-0" />
              <span>Supabase SQL</span>
            </button>
          )}

          {/* Sync Button */}
          {onRefreshHistory && (
            <button
              onClick={onRefreshHistory}
              disabled={isSyncing}
              title="Đồng bộ lại dữ liệu chuẩn xác từ Supabase PostgreSQL Cloud"
              className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold tactile-btn-white transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-emerald-600 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Đang đồng bộ...' : 'Đồng bộ'}</span>
            </button>
          )}

          {/* Export CSV Button */}
          <button
            onClick={handleExportCSV}
            disabled={history.length === 0}
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold tactile-btn-white transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Xuất CSV</span>
          </button>

          {/* Export PDF Report Button */}
          <button
            onClick={handleExportPDF}
            disabled={history.length === 0}
            title="Xuất dữ liệu lịch sử đo đạc từ Supabase PostgreSQL Cloud sang tệp báo cáo PDF để in hoặc lưu trữ"
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold tactile-btn-secondary transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Xuất Báo Cáo PDF</span>
          </button>

          {/* RESTORED CLEAR HISTORY BUTTON - SAFELY ISOLATED PER USER */}
          {onClearHistory && (
            <>
              {showConfirmClear ? (
                <div className="flex items-center gap-1.5 bg-[#FBC2C8] border-2 border-slate-800 shadow-[0_2px_0_#1E293B] h-9 px-2.5 rounded-xl animate-fadeIn">
                  <span className="text-xs text-slate-900 whitespace-nowrap font-bold">
                    {showConfirmClear === 'all'
                      ? 'Xác nhận xóa TẤT CẢ tài khoản?'
                      : `Xác nhận xóa lịch sử của ${currentTargetAccountObj.id === 'all' ? (currentUser?.fullName || 'bạn') : currentTargetAccountObj.name}?`}
                  </span>
                  <button
                    onClick={() => handleConfirmClear(showConfirmClear)}
                    className="px-2.5 py-1 rounded-lg bg-rose-600 text-white border border-slate-900 text-xs font-bold hover:bg-rose-700 cursor-pointer whitespace-nowrap"
                  >
                    Xác nhận xóa
                  </button>
                  <button
                    onClick={() => setShowConfirmClear(false)}
                    className="px-2.5 py-1 rounded-lg bg-white text-slate-900 border border-slate-800 text-xs font-bold hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                  >
                    Hủy
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setShowConfirmClear('current')}
                    disabled={userFilteredHistory.length === 0}
                    title="Xóa nhật ký dữ liệu cá nhân của tài khoản này"
                    className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold bg-[#FBC2C8] hover:bg-[#f7adb5] text-slate-900 border-2 border-slate-800 shadow-[0_2px_0_#1E293B] transition disabled:opacity-40 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-slate-900" />
                    <span>Xóa nhật ký cá nhân</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-2.5 mb-3">
        {/* Search Input */}
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Tìm theo ngày (vd: 21/09/2026), giờ, nhịp tim..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-white border-2 border-slate-800 shadow-[0_2px_0_#1E293B] text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 transition"
          />
        </div>

        {/* Date Filter Dropdown if multiple dates */}
        {availableDates.length > 1 && (
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-xs text-slate-700 font-bold whitespace-nowrap flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-700" />
              Ngày:
            </span>
            <select
              value={filterDate}
              onChange={e => setFilterDate(e.target.value)}
              className="px-2.5 py-2 rounded-xl text-xs bg-white border-2 border-slate-800 shadow-[0_2px_0_#1E293B] text-slate-900 font-bold focus:outline-none transition cursor-pointer"
            >
              <option value="all">Tất cả ngày ({availableDates.length})</option>
              {availableDates.map(d => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        )}

        {/* Posture Type Filter Buttons */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0 py-1">
          <button
            onClick={() => setFilterPosture('all')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
              filterPosture === 'all' 
                ? 'bg-[#16B364] text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'tactile-btn-white text-slate-700'
            }`}
          >
            Tất cả ({counts.all})
          </button>
          <button
            onClick={() => setFilterPosture('good')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
              filterPosture === 'good' 
                ? 'bg-[#16B364] text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-[#B2F5BE] text-slate-900 border-[1.5px] border-slate-800 hover:bg-[#9deea9]'
            }`}
          >
            ✓ Đúng ({counts.good})
          </button>
          <button
            onClick={() => setFilterPosture('standing')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
              filterPosture === 'standing' 
                ? 'bg-[#16B364] text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-[#BAE0EC] text-slate-900 border-[1.5px] border-slate-800 hover:bg-[#a6d5e4]'
            }`}
          >
            🚶 Đứng ({counts.standing})
          </button>
          <button
            onClick={() => setFilterPosture('bad')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
              filterPosture === 'bad' 
                ? 'bg-rose-600 text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-[#FBC2C8] text-slate-900 border-[1.5px] border-slate-800 hover:bg-[#f7adb5]'
            }`}
          >
            ⚠ Sai/Gù ({counts.bad})
          </button>
          <button
            onClick={() => setFilterPosture('long_sitting')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition flex items-center gap-1 ${
              filterPosture === 'long_sitting' 
                ? 'bg-amber-600 text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-[#FDE68A] text-slate-900 border-[1.5px] border-slate-800 hover:bg-[#fcd964]'
            }`}
          >
            <Hourglass className="w-3.5 h-3.5" />
            <span>Ngồi quá lâu ({counts.longSitting})</span>
          </button>
          <button
            onClick={() => setFilterPosture('presence')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
              filterPosture === 'presence' 
                ? 'bg-slate-700 text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-slate-100 text-slate-900 border-[1.5px] border-slate-800 hover:bg-slate-200'
            }`}
          >
            Vắng ({counts.presence})
          </button>
          <button
            onClick={() => setFilterPosture('stranger')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition flex items-center gap-1 ${
              filterPosture === 'stranger' 
                ? 'bg-rose-700 text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]' 
                : 'bg-[#FBC2C8] text-slate-900 border-[1.5px] border-slate-800 hover:bg-[#f7adb5]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Cảnh báo Người lạ ({counts.stranger})</span>
          </button>
        </div>
      </div>

      {/* Main Table / Feed Area */}
      <div className="rounded-xl bg-white border-2 border-slate-800 shadow-[0_3px_0_#1E293B] overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-xs">
            {history.length === 0 
              ? 'Chưa có bản ghi nào. Dữ liệu cảm biến & camera Pi 4 sẽ tự động lưu liên tục tại đây.' 
              : 'Không tìm thấy bản ghi nào khớp với điều kiện lọc.'}
          </div>
        ) : (
          <>
            {/* Desktop Table View */}
            <div className="hidden sm:block overflow-x-auto max-h-[380px] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-[#FAF7F0] border-b-2 border-slate-800 text-slate-800 font-extrabold uppercase tracking-wider z-10">
                  <tr>
                    <th className="px-3 py-2.5 text-center font-mono w-12">STT</th>
                    <th className="px-4 py-2.5">Thời Gian (Ngày & Giờ)</th>
                    <th className="px-4 py-2.5">Trạng Thái Tư Thế</th>
                    <th className="px-4 py-2.5">Nhịp Tim (BPM)</th>
                    <th className="px-4 py-2.5">SpO₂ (%)</th>
                    <th className="px-4 py-2.5">Vùng Camera</th>
                    <th className="px-4 py-2.5">Cảnh Báo</th>
                    <th className="px-4 py-2.5 text-center">Xóa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.map((item, idx) => {
                    const { label: displayPostureLabel, category } = getLogPostureDisplay(item);
                    const alertBadges = getLogAlertBadges(item);

                    let postureBadgeClass = 'bg-slate-100 text-slate-700 border-slate-200 font-bold';
                    let postureIcon = null;

                    if (category === 'good') {
                      postureBadgeClass = 'bg-emerald-50 text-emerald-700 border-emerald-200 font-bold';
                      postureIcon = <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />;
                    } else if (category === 'standing') {
                      postureBadgeClass = 'bg-indigo-50 text-indigo-700 border-indigo-200 font-bold';
                      postureIcon = <span className="text-[10px]">🚶</span>;
                    } else if (category === 'bad') {
                      postureBadgeClass = 'bg-rose-50 text-rose-700 border-rose-200 font-bold';
                      postureIcon = <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />;
                    } else if (category === 'presence') {
                      postureBadgeClass = 'bg-amber-50 text-amber-800 border-amber-200 font-bold';
                      postureIcon = <span className="text-[10px]">⏳</span>;
                    } else if (category === 'legacy_unknown') {
                      postureBadgeClass = 'bg-slate-100 text-slate-700 border-slate-300 font-bold';
                      postureIcon = <Clock className="w-3 h-3 text-slate-500 shrink-0" />;
                    } else if (category === 'stranger') {
                      postureBadgeClass = 'bg-rose-100 text-rose-800 border-rose-300 font-bold';
                      postureIcon = <ShieldAlert className="w-3 h-3 text-rose-600 shrink-0" />;
                    }

                    const isSimulatedLog = Boolean(item.device?.includes('Giả Lập') || (item as any).source?.includes('Giả Lập'));

                    return (
                      <tr key={item.id} className="hover:bg-slate-50/80 transition group">
                        <td className="px-3 py-2.5 text-center font-mono text-[11px] font-bold text-slate-400">
                          #{idx + 1}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Calendar className="w-3 h-3 text-sky-600 shrink-0" />
                            <div className="flex flex-col">
                              <span className="font-mono text-slate-900 font-bold">
                                {normalizeDateFormatted(item.dateFormatted || item.timestamp) || '--/--/----'}
                              </span>
                              <div className="flex items-center gap-1 flex-wrap">
                                <span className="font-mono text-[11px] text-slate-500">
                                  {item.timeFormatted}
                                </span>
                                {isSimulatedLog && (
                                  <span className="text-[9px] px-1 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                                    Giả lập
                                  </span>
                                )}
                                {(item.userName || item.userEmail) && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-50 text-sky-700 font-semibold border border-sky-200 max-w-[120px] truncate" title={item.userEmail}>
                                    {item.userName || item.userEmail}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border whitespace-nowrap ${postureBadgeClass}`}>
                            {postureIcon}
                            <span>{displayPostureLabel}</span>
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                          {item.bpm > 0 ? `${item.bpm} bpm` : '--'}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                          {item.spo2 > 0 ? `${item.spo2}%` : '--'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`inline-block w-2 h-2 rounded-full mr-1.5 ${
                            item.trackingActive ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}></span>
                          <span className="text-slate-600">{item.trackingActive ? 'Trong vùng' : 'Vắng'}</span>
                        </td>
                        <td className="px-4 py-2.5">
                          {alertBadges.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {alertBadges.map(badge => {
                                const badgeStyle =
                                  badge.tone === 'amber'
                                    ? 'text-amber-800 bg-amber-50 border-amber-200'
                                    : badge.tone === 'indigo'
                                    ? 'text-indigo-800 bg-indigo-50 border-indigo-200'
                                    : 'text-rose-700 bg-rose-50 border-rose-200';
                                return (
                                  <span
                                    key={badge.key}
                                    className={`inline-flex items-center gap-1 text-[11px] font-bold border px-2 py-0.5 rounded-md whitespace-nowrap ${badgeStyle}`}
                                  >
                                    {badge.tone === 'amber' || badge.tone === 'indigo' ? (
                                      <Hourglass className="w-3 h-3 shrink-0" />
                                    ) : (
                                      <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
                                    )}
                                    <span>{badge.label}</span>
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium whitespace-nowrap">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                              <span>Bình thường</span>
                            </span>
                          )}
                        </td>

                        {/* RESTORED ROW-LEVEL DELETE BUTTON */}
                        <td className="px-4 py-2.5 text-center whitespace-nowrap">
                          {onDeleteSingleLog && (
                            deletingId === item.id ? (
                              <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-300 px-1.5 py-0.5 rounded-lg">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteItem(item.id)}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                                >
                                  Xóa
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeletingId(null)}
                                  className="px-1.5 py-0.5 rounded text-[10px] bg-slate-200 text-slate-700 hover:bg-slate-300 cursor-pointer"
                                >
                                  Hủy
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setDeletingId(item.id)}
                                title="Xóa bản ghi này"
                                className="w-7 h-7 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 flex items-center justify-center transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Feed View (Zero horizontal scroll, perfectly balanced) */}
            <div className="block sm:hidden divide-y divide-slate-100 p-2 space-y-2 max-h-[400px] overflow-y-auto">
              {filteredLogs.map(item => {
                const { label: displayPostureLabel, category } = getLogPostureDisplay(item);
                const alertBadges = getLogAlertBadges(item);

                let postureBadgeClass = 'bg-slate-100 text-slate-700 border-slate-200 font-bold';
                let postureIcon = null;

                if (category === 'good') {
                  postureBadgeClass = 'bg-emerald-50 text-emerald-700 border-emerald-200 font-bold';
                  postureIcon = <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />;
                } else if (category === 'standing') {
                  postureBadgeClass = 'bg-indigo-50 text-indigo-700 border-indigo-200 font-bold';
                  postureIcon = <span className="text-[10px]">🚶</span>;
                } else if (category === 'bad') {
                  postureBadgeClass = 'bg-rose-50 text-rose-700 border-rose-200 font-bold';
                  postureIcon = <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />;
                } else if (category === 'presence') {
                  postureBadgeClass = 'bg-amber-50 text-amber-800 border-amber-200 font-bold';
                  postureIcon = <span className="text-[10px]">⏳</span>;
                } else if (category === 'legacy_unknown') {
                  postureBadgeClass = 'bg-slate-100 text-slate-700 border-slate-300 font-bold';
                  postureIcon = <Clock className="w-3 h-3 text-slate-500 shrink-0" />;
                } else if (category === 'stranger') {
                  postureBadgeClass = 'bg-rose-100 text-rose-800 border-rose-300 font-bold';
                  postureIcon = <ShieldAlert className="w-3 h-3 text-rose-600 shrink-0" />;
                }

                const isSimulatedLog = Boolean(item.device?.includes('Giả Lập') || (item as any).source?.includes('Giả Lập'));

                return (
                  <div key={item.id} className="p-3 rounded-xl glass-subcard space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-mono text-xs min-w-0">
                        <Calendar className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                        <span className="font-bold text-slate-900">{normalizeDateFormatted(item.dateFormatted || item.timestamp) || '--/--/----'}</span>
                        <span className="text-slate-400">•</span>
                        <span className="text-slate-600">{item.timeFormatted}</span>
                        {isSimulatedLog && (
                          <span className="text-[9px] px-1 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                            Giả lập
                          </span>
                        )}
                        {(item.userName || item.userEmail) && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-50 text-sky-700 font-semibold border border-sky-200 max-w-[90px] truncate" title={item.userEmail}>
                            {item.userName || item.userEmail}
                          </span>
                        )}
                      </div>
                      
                      <div className="flex items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border whitespace-nowrap shrink-0 ${postureBadgeClass}`}>
                          {postureIcon}
                          <span>{displayPostureLabel}</span>
                        </span>
                        {/* Mobile Delete Button */}
                        {onDeleteSingleLog && (
                          <button
                            type="button"
                            onClick={() => handleDeleteItem(item.id)}
                            title="Xóa bản ghi này"
                            className="w-6 h-6 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center transition cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div className="glass-subcard p-2 rounded-lg text-center">
                        <span className="text-[10px] text-slate-500 block mb-0.5">Nhịp tim</span>
                        <span className="font-mono font-bold text-rose-700 text-xs">
                          {item.bpm > 0 ? `${item.bpm} bpm` : '--'}
                        </span>
                      </div>
                      <div className="glass-subcard p-2 rounded-lg text-center">
                        <span className="text-[10px] text-slate-500 block mb-0.5">SpO₂</span>
                        <span className="font-mono font-bold text-sky-700 text-xs">
                          {item.spo2 > 0 ? `${item.spo2}%` : '--'}
                        </span>
                      </div>
                      <div className="glass-subcard p-2 rounded-lg text-center">
                        <span className="text-[10px] text-slate-500 block mb-0.5">Vùng Quan Sát</span>
                        <span className="text-[11px] font-semibold text-slate-700">
                          {item.trackingActive ? 'Trong vùng' : 'Vắng'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start justify-between gap-2 pt-1 text-xs">
                      <span className="text-slate-500 text-[11px] shrink-0 pt-0.5">Cảnh báo:</span>
                      {alertBadges.length > 0 ? (
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {alertBadges.map(badge => {
                            const badgeStyle =
                              badge.tone === 'amber'
                                ? 'text-amber-800 bg-amber-50 border-amber-200'
                                : badge.tone === 'indigo'
                                ? 'text-indigo-800 bg-indigo-50 border-indigo-200'
                                : 'text-rose-700 bg-rose-50 border-rose-200';
                            return (
                              <span
                                key={badge.key}
                                className={`inline-flex items-center gap-1 font-bold border px-2 py-0.5 rounded-md text-[11px] whitespace-nowrap ${badgeStyle}`}
                              >
                                {badge.tone === 'amber' || badge.tone === 'indigo' ? (
                                  <Hourglass className="w-3 h-3 shrink-0" />
                                ) : (
                                  <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
                                )}
                                <span>{badge.label}</span>
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium text-[11px] whitespace-nowrap">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                          <span>Bình thường</span>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
