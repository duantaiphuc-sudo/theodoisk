import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  HealthTelemetry, 
  TimeCalculations, 
  AlertThresholds, 
  TelemetryLog, 
  FirebaseConnectionConfig,
  AuthUser,
  UserTaskNotification,
  MainNavTab,
  CounterSource,
  DeviceConnectionStatus,
  AssignmentVerificationState
} from './types';
import { 
  getSavedFirebaseConfig, 
  saveFirebaseConfig, 
  subscribeToFirebaseTelemetry,
  clearFirebaseTelemetry,
  clearFirebaseHistory,
  purgeAllFirebaseHistoryCollections,
  deleteSingleTelemetryLogFromFirebase,
  subscribeToTaskNotifications,
  updateTaskStatusInFirebase,
  deleteTaskFromFirebase,
  sendTaskNotificationToFirebase,
  updateUserRealtimePresence,
  checkIsQuotaExceeded,
  onQuotaExceededChange,
  attemptQuotaRecovery,
  getAppFirestore,
  markQuotaExceeded,
  releasePresenceLeaderLock,
  initializeFirebaseApp
} from './services/firebase';
import {
  advanceActivityTimeStats,
  applyMidnightRolloverToTimeStats,
  buildFallbackStorageKey,
  clearSameDayFallbackStats,
  computePiOnlineStatus,
  computeTelemetryFreshness,
  deriveSystemUiStatus,
  EMPTY_TIME_STATS,
  evaluatePiTimeSnapshot,
  extractPiHeartbeatMs,
  getVietnamDateKey,
  isPiStoppedSignal,
  loadSameDayFallbackStats,
  normalizePiOfflineTimeoutSec,
  normalizeTelemetryFreshnessSec,
  parsePiTimestampMs,
  releaseFallbackTickLock,
  saveSameDayFallbackStats,
  shouldTriggerAbsentAudio,
  tryAcquireFallbackTickLock,
} from './domain/piLiveness';
import {
  reconcileUserProfileSnapshot,
  resolveSnapshotMutationSource,
  type AuthoritativeAssignmentRecord,
} from './domain/deviceAssignmentSync';
import {
  trackFirestoreOp,
  trackListenerInit,
  trackListenerTeardown,
  trackSetCurrentUser,
  recordAssignmentTransition,
} from './services/firestoreDiagnostics';
import { doc, getDoc, getDocFromServer, onSnapshot } from 'firebase/firestore';
import { getCurrentUser, saveCurrentUserLocal, logout, fetchAllUsers, isUserAdmin, refreshCurrentUserClaims } from './services/authService';
import { 
  playAlertChime, 
  playErgonomicVoiceAlert,
  playFingerPlacedAlert,
  playMeasuringPulseSound,
  playMeasureCompleteAlert,
  playFingerRemovedAlert,
  playStrangerAlert,
  playCameraErrorAlert,
  playWelcomeBackAlert,
  playPostureCorrectAlert,
  playStandingActiveAlert,
  playUserAbsentAlert,
  playBiometricReminderAlert,
  stopVoiceAlert
} from './services/sound';
import { appendTelemetryToHistory, syncHistoricalLogs, clearLocalHistoricalRecords } from './services/historyService';
import { notificationManager } from './services/notificationService';
import { Sidebar } from './components/Sidebar';
import { TopNav } from './components/TopNav';
import { LoginScreen } from './components/LoginScreen';
import { MetricCards } from './components/MetricCards';
import { PostureVisualizer } from './components/PostureVisualizer';
import { TrendChart } from './components/TrendChart';
import { TimeCounters } from './components/TimeCounters';
import { WeeklyPostureChart } from './components/WeeklyPostureChart';
import { HistoryLogs } from './components/HistoryLogs';
import { FirebaseConfigModal } from './components/FirebaseConfigModal';
import { SupabaseModal } from './components/SupabaseModal';
import { AlertSettingsModal } from './components/AlertSettingsModal';
import { calculateAdaptiveThresholds } from './utils/adaptiveThresholds';
import { savePiSettings, watchPiSettings, watchPiTimeStats, DEFAULT_PI_THRESHOLDS } from './services/piSettingsService';
import { 
  insertTelemetryToSupabase, 
  subscribeToSupabaseRealtime,
  fetchSupabaseHistory,
  clearSupabaseHistory,
  deleteSingleLogFromSupabase,
  normalizeDateFormatted,
  getSavedSupabaseConfig,
  disconnectSupabase,
  reconnectSupabase,
  upsertDailyOHPSSummaryToSupabase,
  fetchDailyOHPSSummaryFromSupabase
} from './services/supabaseService';
import { SupabaseConnectionConfig } from './types';
import { UserProfileModal } from './components/UserProfileModal';
import { UserManagementModal } from './components/UserManagementModal';
import { UserTaskAlertBanner } from './components/UserTaskAlertBanner';
import { HealthChatbot } from './components/HealthChatbot';
import { AdminDashboard } from './components/AdminDashboard';
import { FaceControlPanel } from './components/FaceControlPanel';
import { GreetingGoalCard } from './components/GreetingGoalCard';
import { DailyTasksCard } from './components/DailyTasksCard';
import { WallpaperModal } from './components/WallpaperModal';
import { OHPSDetailModal } from './components/OHPSDetailModal';
import { AIPredictionHub } from './components/AIPredictionHub';
import { calculateOHPSFromLogs, mapSupabaseRowToOHPSResult } from './utils/ohpsCalculator';
import { watchFaceSession, requestFaceAction } from './services/faceCommandService';
import { watchDeviceAssignment, pushWebTftAlert, calculateTftStatusCode } from './services/webTftAlertService';
import { generateSimulatedTelemetry, SimPostureScenario } from './domain/simulationGenerator';
import { TelemetryDebugPanel, TelemetryDebugData } from './components/TelemetryDebugPanel';
import { 
  Activity,
  AlertTriangle, 
  Radio, 
  Trash2, 
  CheckCircle2, 
  Clock, 
  Bell, 
  FileText, 
  Plus, 
  Layers, 
  ExternalLink,
  BrainCircuit,
  Shield,
  ShieldAlert,
  CameraOff
} from 'lucide-react';

export default function App() {
  // 0. Authentication State
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => getCurrentUser());
  const isManager = Boolean(currentUser && (currentUser.role === 'admin' || currentUser.role === 'manager' || isUserAdmin(currentUser)));
  const [selectedHistoryAccount, setSelectedHistoryAccount] = useState<string>(() => {
    const user = getCurrentUser();
    return user?.id || 'guest';
  });

  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isUserManagementOpen, setIsUserManagementOpen] = useState(false);
  const [isChatbotOpen, setIsChatbotOpen] = useState(false);
  const [targetChatbotMemberId, setTargetChatbotMemberId] = useState<string>('all');

  // 1. Firebase Configuration State
  const [firebaseConfig, setFirebaseConfig] = useState<FirebaseConnectionConfig>(getSavedFirebaseConfig());
  const [isConnected, setIsConnected] = useState(false);
  const [isSimulating, setIsSimulating] = useState(false);
  const [simPostureMode, setSimPostureMode] = useState<SimPostureScenario>('auto');
  const [lastUpdate, setLastUpdate] = useState<string | null>(null);

  const [assignmentVerificationState, setAssignmentVerificationState] = useState<AssignmentVerificationState>(() =>
    (getCurrentUser()?.deviceId || getCurrentUser()?.device || '').trim() ? 'CHECKING' : 'UNASSIGNED'
  );
  const authoritativeCheckCacheRef = useRef<{
    uid: string;
    deviceId: string;
    record: AuthoritativeAssignmentRecord;
    checkedAtMs: number;
  } | null>(null);

  useEffect(() => {
    refreshCurrentUserClaims().then(updated => {
      if (updated && updated.role !== currentUserRef.current?.role) {
        saveCurrentUserLocal(updated);
        trackSetCurrentUser();
        setCurrentUser(updated);
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (currentUser && selectedHistoryAccount !== currentUser.id) {
      setSelectedHistoryAccount(currentUser.id);
    }
  }, [currentUser?.id, selectedHistoryAccount]);

  const handleLoginSuccess = (user: AuthUser) => {
    authoritativeCheckCacheRef.current = null;
    saveCurrentUserLocal(user);
    trackSetCurrentUser();
    setCurrentUser(user);
    const hasDev = Boolean((user.deviceId || user.device || '').trim());
    setAssignmentVerificationState(hasDev ? 'CHECKING' : 'UNASSIGNED');
    setSelectedHistoryAccount(user.id);

    // Tự động tính toán và áp dụng ngưỡng y tế thích ứng theo hồ sơ (Nam/Nữ, Tuổi, Bệnh nền)
    try {
      const adaptive = calculateAdaptiveThresholds(user);
      saveThresholdsForPi(adaptive.thresholds).catch(() => {
        setThresholds(adaptive.thresholds);
      });
    } catch {}

    if (firebaseConfig.autoConnect && !checkIsQuotaExceeded()) {
      lastUserPresenceWriteAtRef.current = Date.now();
      updateUserRealtimePresence(firebaseConfig, user.id, {
        isOnline: true,
        lastActive: new Date().toISOString(),
        currentPresence: 'Present',
        currentPosture: 'waiting',
        currentPostureText: '– Chờ kết nối',
        sittingMinutes: 0,
        bpm: 0,
        spo2: 0,
        hasAlert: false
      }, { force: true, tabId: tabIdRef.current }).catch(() => {});
    }
  };

  const handleLogout = () => {
    stopVoiceAlert();
    wasAbsentRef.current = null;
    lastProcessedPacketTimestampRef.current = '';
    lastPiHeartbeatMsRef.current = null;
    lastTelemetryPacketMsRef.current = null;
    setLastPiHeartbeatMs(null);
    setLastTelemetryPacketMs(null);
    setIsPiStopped(false);
    setDeviceConnectionStatus('OFFLINE');
    setIsFaceSessionVerified(false);
    isFaceSessionVerifiedRef.current = false;
    faceSessionIdRef.current = null;
    setPiSessionId(null);
    authoritativeCheckCacheRef.current = null;
    setAssignmentVerificationState('UNASSIGNED');

    if (currentUser) {
      lastUserPresenceWriteAtRef.current = Date.now();
      updateUserRealtimePresence(firebaseConfig, currentUser.id, {
        isOnline: false,
        currentPresence: 'Away',
        currentPosture: 'waiting',
        currentPostureText: '– Chờ kết nối',
        bpm: 0,
        spo2: 0,
        sittingMinutes: 0
      }, { force: true, tabId: tabIdRef.current }).catch(() => {});
      releasePresenceLeaderLock(currentUser.id, tabIdRef.current);
    }
    logout();
    setCurrentUser(null);
  };

  // Data reception state - When false, display empty indicators across UI
  const [hasReceivedData, setHasReceivedData] = useState<boolean>(false);
  const [isClearingFirebase, setIsClearingFirebase] = useState(false);
  const [clearNotice, setClearNotice] = useState<string | null>(null);
  const [isQuotaExceeded, setIsQuotaExceeded] = useState<boolean>(() => checkIsQuotaExceeded());
  const [isRecoveringQuota, setIsRecoveringQuota] = useState<boolean>(false);
  const [quotaRecoveryNotice, setQuotaRecoveryNotice] = useState<string | null>(null);

  useEffect(() => {
    return onQuotaExceededChange((exceeded) => {
      setIsQuotaExceeded(exceeded);
      if (exceeded) {
        setAssignmentVerificationState(prev => (prev === 'UNASSIGNED' ? 'UNASSIGNED' : 'UNVERIFIED_ERROR'));
      }
    });
  }, []);

  const handleManualQuotaRecovery = useCallback(async () => {
    const uid = currentUserRef.current?.id;
    const cfg = firebaseConfigRef.current;
    if (!uid || isRecoveringQuota) return;
    setIsRecoveringQuota(true);
    setQuotaRecoveryNotice(null);
    try {
      const result = await attemptQuotaRecovery(async () => {
        const app = initializeFirebaseApp(cfg);
        const db = getAppFirestore(app, cfg);
        trackFirestoreOp('users', 'getDoc');
        await getDocFromServer(doc(db, 'users', uid));
      }, { bypassCooldown: true });
      if (result.recovered) {
        setQuotaRecoveryNotice('Đã khôi phục kết nối Firebase thành công.');
        setTimeout(() => setQuotaRecoveryNotice(null), 4000);
      } else {
        setQuotaRecoveryNotice('Firebase vẫn đang giới hạn hạn mức, vui lòng thử lại sau ít phút.');
        setTimeout(() => setQuotaRecoveryNotice(null), 5000);
      }
    } finally {
      setIsRecoveringQuota(false);
    }
  }, [isRecoveringQuota]);

  // 2. Modals State
  const [isFirebaseModalOpen, setIsFirebaseModalOpen] = useState(false);
  const [isSupabaseModalOpen, setIsSupabaseModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [thresholdTargetUserId, setThresholdTargetUserId] = useState<string>('');
  const [isWallpaperModalOpen, setIsWallpaperModalOpen] = useState(false);
  const [isOHPSModalOpen, setIsOHPSModalOpen] = useState(false);
  const [unauthorizedFaceAlert, setUnauthorizedFaceAlert] = useState<{
    active: boolean;
    message: string;
    time: string;
  } | null>(null);

  // 2.0 Wallpaper & Tactile Theme State (Migrates once to Neo-Brutalist Warm Cream default)
  const [dashboardWallpaper, setDashboardWallpaper] = useState<string>(() => {
    try {
      const migrated = localStorage.getItem('theodoisk_style_version');
      if (migrated !== 'neo-brutalist-v1') {
        localStorage.setItem('theodoisk_style_version', 'neo-brutalist-v1');
        localStorage.setItem('theodoisk_dashboard_wallpaper', 'tactile-cream');
        localStorage.setItem('theodoisk_glass_tone', 'light');
        localStorage.setItem('theodoisk_card_opacity', '100');
        return 'tactile-cream';
      }
      return localStorage.getItem('theodoisk_dashboard_wallpaper') || 'tactile-cream';
    } catch {
      return 'tactile-cream';
    }
  });

  const [wallpaperBlur, setWallpaperBlur] = useState<number>(() => {
    try {
      const val = localStorage.getItem('theodoisk_wallpaper_blur');
      return val !== null ? Number(val) : 0;
    } catch {
      return 0;
    }
  });

  const [wallpaperOpacity, setWallpaperOpacity] = useState<number>(() => {
    try {
      const val = localStorage.getItem('theodoisk_wallpaper_opacity');
      return val !== null ? Number(val) : 40;
    } catch {
      return 40;
    }
  });

  const handleSelectWallpaper = (url: string) => {
    setDashboardWallpaper(url);
    try {
      localStorage.setItem('theodoisk_dashboard_wallpaper', url);
    } catch {}
  };

  const handleChangeBlur = (blur: number) => {
    setWallpaperBlur(blur);
    try {
      localStorage.setItem('theodoisk_wallpaper_blur', String(blur));
    } catch {}
  };

  const handleChangeOpacity = (opacity: number) => {
    setWallpaperOpacity(opacity);
    try {
      localStorage.setItem('theodoisk_wallpaper_opacity', String(opacity));
    } catch {}
  };

  const [glassTone, setGlassTone] = useState<'light' | 'dark'>(() => {
    try {
      return (localStorage.getItem('theodoisk_glass_tone') as 'light' | 'dark') || 'light';
    } catch {
      return 'light';
    }
  });

  const [cardOpacity, setCardOpacity] = useState<number>(() => {
    try {
      const val = localStorage.getItem('theodoisk_card_opacity');
      return val !== null ? Number(val) : 100;
    } catch {
      return 100;
    }
  });

  const handleChangeGlassTone = (tone: 'light' | 'dark') => {
    setGlassTone(tone);
    try {
      localStorage.setItem('theodoisk_glass_tone', tone);
    } catch {}
  };

  const handleChangeCardOpacity = (opacity: number) => {
    setCardOpacity(opacity);
    try {
      localStorage.setItem('theodoisk_card_opacity', String(opacity));
    } catch {}
  };

  const handleResetWallpaperDefaults = () => {
    setDashboardWallpaper('tactile-cream');
    setWallpaperBlur(0);
    setWallpaperOpacity(40);
    setGlassTone('light');
    setCardOpacity(100);
    try {
      localStorage.setItem('theodoisk_dashboard_wallpaper', 'tactile-cream');
      localStorage.setItem('theodoisk_wallpaper_blur', '0');
      localStorage.setItem('theodoisk_wallpaper_opacity', '40');
      localStorage.setItem('theodoisk_glass_tone', 'light');
      localStorage.setItem('theodoisk_card_opacity', '100');
    } catch {}
    setClearNotice('Đã khôi phục giao diện Tactile Clean mặc định.');
    setTimeout(() => setClearNotice(null), 3000);
  };

  // Dark mode calculation & HTML/Body class synchronization
  const isNegativeGlass = cardOpacity < 0;
  const absOpacity = Math.abs(cardOpacity) / 100;
  const isDarkGlassActive = glassTone === 'dark' || isNegativeGlass;
  const isCleanCanvas = dashboardWallpaper === 'tactile-cream';

  useEffect(() => {
    if (isDarkGlassActive) {
      document.documentElement.classList.add('dark');
      document.body.classList.add('theme-dark-glass');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.remove('theme-dark-glass');
    }
  }, [isDarkGlassActive]);

  // 2.1 Supabase Connection & Test Mode State
  const [supabaseConfig, setSupabaseConfig] = useState<SupabaseConnectionConfig>(() => getSavedSupabaseConfig());

  useEffect(() => {
    const handleSupaChange = (e: any) => {
      if (e?.detail) {
        setSupabaseConfig(e.detail);
      } else {
        setSupabaseConfig(getSavedSupabaseConfig());
      }
    };
    window.addEventListener('supabase-config-changed', handleSupaChange);
    return () => window.removeEventListener('supabase-config-changed', handleSupaChange);
  }, []);

  const handleToggleSupabaseConnection = () => {
    if (supabaseConfig.isConnected !== false) {
      const updated = disconnectSupabase();
      setSupabaseConfig(updated);
      setClearNotice('Đã ngắt kết nối Supabase! Hệ thống đang ở chế độ Test thử nghiệm (KHÔNG lưu dữ liệu vào database).');
    } else {
      const updated = reconnectSupabase();
      setSupabaseConfig(updated);
      setClearNotice('Đã kết nối lại Supabase! Dữ liệu đo đạc sẽ tiếp tục được tự động lưu vào PostgreSQL.');
    }
  };

  // 3. Alert Thresholds State
  const [thresholds, setThresholds] = useState<AlertThresholds>(() => {
    try {
      const saved = localStorage.getItem(`theodoisk_thresholds_${currentUser?.id || 'anonymous'}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          ...DEFAULT_PI_THRESHOLDS,
          ...parsed,
        };
      }
    } catch {}
    return {
      ...DEFAULT_PI_THRESHOLDS,
      outOfZoneAlertEnabled: false,
    };
  });



  // 5. Live Telemetry State (Starts empty until device or simulation pushes data; never spoof Pi timestamps)
  const [telemetry, setTelemetry] = useState<HealthTelemetry>({
    bpm: 0,
    spo2: 0,
    postureStatus: -1,
    postureLabel: 'Chưa có dữ liệu',
    trackingActive: false,
    inZone: false,
    timestamp: '',
    piHeartbeatAt: null,
    piTimestampValid: false,
    isStale: true,
    source: 'Chờ Raspberry Pi 4...',
    confidence: 0,
  });

  // 7. Time Statistics State
  const [timeStats, setTimeStats] = useState<TimeCalculations>({ ...EMPTY_TIME_STATS });

  // Independent Raspberry Pi 4 hardware liveness, telemetry freshness & Vietnam day rollover state
  const [lastPiHeartbeatMs, setLastPiHeartbeatMs] = useState<number | null>(null);
  const [lastTelemetryPacketMs, setLastTelemetryPacketMs] = useState<number | null>(null);
  const [lastPiCounterUpdatedMs, setLastPiCounterUpdatedMs] = useState<number | null>(null);
  const [hasAuthoritativePiTimeSource, setHasAuthoritativePiTimeSource] = useState<boolean>(false);
  const [nowHeartbeatCheckMs, setNowHeartbeatCheckMs] = useState<number>(() => Date.now());
  const [currentVietnamDateKey, setCurrentVietnamDateKey] = useState<string>(() => getVietnamDateKey());
  const [hasTodayPiData, setHasTodayPiData] = useState<boolean>(false);
  const [waitingForTodayData, setWaitingForTodayData] = useState<boolean>(false);
  const [lastPiTimeSyncAt, setLastPiTimeSyncAt] = useState<string | null>(null);
  const [webLongSittingAlert, setWebLongSittingAlert] = useState<boolean>(false);
  const [lastTimerTickMs, setLastTimerTickMs] = useState<number | null>(null);
  const [isDebugPanelOpen, setIsDebugPanelOpen] = useState<boolean>(false);
  const [deviceConnectionStatus, setDeviceConnectionStatus] = useState<DeviceConnectionStatus>(() =>
    (currentUser?.deviceId || currentUser?.device || '').trim() ? 'CHECKING' : 'OFFLINE'
  );
  const [isPiStopped, setIsPiStopped] = useState<boolean>(false);
  const [piSessionId, setPiSessionId] = useState<string | null>(null);
  const [listenerInitTimeMs, setListenerInitTimeMs] = useState<number | null>(null);
  const [listenerInitCount, setListenerInitCount] = useState<number>(0);
  const [listenerTeardownCount, setListenerTeardownCount] = useState<number>(0);
  const [heartbeatResetCount, setHeartbeatResetCount] = useState<number>(0);
  const [lastHeartbeatResetReason, setLastHeartbeatResetReason] = useState<string | null>(null);
  const [snapshotsReceived, setSnapshotsReceived] = useState<number>(0);
  const [snapshotsAccepted, setSnapshotsAccepted] = useState<number>(0);
  const [snapshotsRejected, setSnapshotsRejected] = useState<number>(0);
  const [lastRejectionReason, setLastRejectionReason] = useState<string | null>(null);
  const [lastAudioEvent, setLastAudioEvent] = useState<string | null>(null);
  const [lastAudioReason, setLastAudioReason] = useState<string | null>(null);

  const piOfflineTimeoutSec = normalizePiOfflineTimeoutSec(thresholds.piOfflineTimeoutSec);
  const telemetryFreshnessSec = normalizeTelemetryFreshnessSec(thresholds.telemetryFreshnessSec);

  const piLiveness = useMemo(
    () =>
      computePiOnlineStatus({
        lastPiTimestampMs: lastPiHeartbeatMs,
        nowMs: nowHeartbeatCheckMs,
        timeoutSec: piOfflineTimeoutSec,
        isSimulating,
      }),
    [lastPiHeartbeatMs, nowHeartbeatCheckMs, piOfflineTimeoutSec, isSimulating]
  );
  const isPiOnline = isSimulating || (!isPiStopped && piLiveness.isPiOnline);

  const telemetryFreshness = useMemo(
    () =>
      computeTelemetryFreshness({
        lastTelemetryMs: lastTelemetryPacketMs,
        nowMs: nowHeartbeatCheckMs,
        freshnessSec: telemetryFreshnessSec,
        isSimulating,
      }),
    [lastTelemetryPacketMs, nowHeartbeatCheckMs, telemetryFreshnessSec, isSimulating]
  );
  const isTelemetryFresh = telemetryFreshness.isTelemetryFresh;

  const piCounterLiveness = useMemo(
    () =>
      computePiOnlineStatus({
        lastPiTimestampMs: lastPiCounterUpdatedMs,
        nowMs: nowHeartbeatCheckMs,
        timeoutSec: piOfflineTimeoutSec,
        isSimulating: false,
      }),
    [lastPiCounterUpdatedMs, nowHeartbeatCheckMs, piOfflineTimeoutSec]
  );
  const isPiCounterFresh = Boolean(!isSimulating && hasAuthoritativePiTimeSource && hasTodayPiData && piCounterLiveness.isPiOnline);

  const effectiveContinuousBadSeconds = timeStats.continuousBadPostureSeconds ?? timeStats.badPostureSeconds;

  // Tự động nâng cấp trạng thái sai tư thế kéo dài (status 3) khi bộ đếm vượt ngưỡng
  // TÁCH BIỆT hoàn toàn trạng thái tư thế (0/1/2/3/5) khỏi cờ cảnh báo ngồi quá lâu (longSittingAlert)
  const isProlongedBadPosture =
    telemetry.trackingActive &&
    (telemetry.postureStatus === 1 || telemetry.postureStatus === 3) &&
    effectiveContinuousBadSeconds >= thresholds.incorrectPostureSec;

  const [simLongSittingAlert, setSimLongSittingAlert] = useState<boolean>(false);

  const effectiveTelemetry: HealthTelemetry = useMemo(() => {
    const isStanding = telemetry.postureStatus === 5;
    const isAbsentOrUnverified = telemetry.postureStatus === 2 || telemetry.postureStatus === -1;
    const longSittingAlert = isSimulating
      ? !isAbsentOrUnverified && (Boolean(telemetry.longSittingAlert) || simLongSittingAlert || (!isStanding && telemetry.trackingActive && timeStats.continuousSittingSeconds >= thresholds.longSittingSec))
      : !isAbsentOrUnverified && (
          Boolean(telemetry.longSittingAlert) ||
          telemetry.postureStatus === 4 ||
          (!hasAuthoritativePiTimeSource && webLongSittingAlert)
        );

    const baseStatus = isProlongedBadPosture ? 3 : telemetry.postureStatus;
    const baseLabel = isProlongedBadPosture
      ? `SAI TƯ THẾ LÂU${thresholds.incorrectPostureSec ? ` (≥${thresholds.incorrectPostureSec}s)` : ''}`
      : telemetry.postureStatus === 4
      ? 'Không xác định (dữ liệu cũ)'
      : telemetry.postureLabel;

    const baseWarning = isProlongedBadPosture
      ? `Sai tư thế kéo dài ${effectiveContinuousBadSeconds}s (vượt ngưỡng ${thresholds.incorrectPostureSec}s)`
      : telemetry.postureWarning;

    const repeatSec = Math.max(0, Number(thresholds.standReminderRepeatSec ?? 300));

    return {
      ...telemetry,
      postureStatus: baseStatus,
      postureLabel: baseLabel,
      postureWarning: baseWarning,
      longSittingAlert,
      continuousSittingSeconds: telemetry.continuousSittingSeconds ?? timeStats.continuousSittingSeconds,
      nextStandReminderAt: repeatSec > 0 ? (telemetry.nextStandReminderAt ?? timeStats.nextStandReminderAt ?? null) : null,
      nextStandReminderInSec: repeatSec > 0 ? (telemetry.nextStandReminderInSec ?? timeStats.nextStandReminderInSec ?? null) : null,
      hasAlert: Boolean(telemetry.hasAlert || isProlongedBadPosture || longSittingAlert),
    };
  }, [
    telemetry,
    isSimulating,
    simLongSittingAlert,
    hasAuthoritativePiTimeSource,
    webLongSittingAlert,
    isProlongedBadPosture,
    effectiveContinuousBadSeconds,
    thresholds.incorrectPostureSec,
    thresholds.longSittingSec,
    thresholds.standReminderRepeatSec,
    timeStats.continuousSittingSeconds,
    timeStats.nextStandReminderAt,
    timeStats.nextStandReminderInSec,
  ]);

  // Main vertical sidebar navigation tab: 'overview' | 'zone' | 'logs' | 'tasks'
  const [mainNavTab, setMainNavTab] = useState<MainNavTab>('overview');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Mobile quick view filter tab inside overview
  const [mobileActiveTab, setMobileActiveTab] = useState<'all' | 'biometrics' | 'posture' | 'timers' | 'tasks'>('all');

  // 8. History Log Records with local persistence scoped per user account
  const [history, setHistory] = useState<TelemetryLog[]>(() => {
    try {
      const user = getCurrentUser();
      const storageKey = user ? `theodoisk_history_${user.id}` : 'theodoisk_history_guest';
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Strictly ensure only records belonging to this user are kept
          return parsed.filter(l => 
            !user || !l.userId || l.userId === user.id || 
            (l.userEmail && user.email && l.userEmail.toLowerCase() === user.email.toLowerCase())
          );
        }
      }
    } catch (e) {
      console.error('Error loading history from localStorage:', e);
    }
    return [];
  });
  const [isSyncingHistory, setIsSyncingHistory] = useState(false);

  // When user switches or logs in/out, load THAT user's private history
  useEffect(() => {
    if (!currentUser) {
      setHistory([]);
      return;
    }
    try {
      const storageKey = `theodoisk_history_${currentUser.id}`;
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const userOnly = parsed.filter(l => 
            (l.userId && l.userId === currentUser.id) || 
            (l.userEmail && currentUser.email && l.userEmail.toLowerCase() === currentUser.email.toLowerCase())
          );
          setHistory(userOnly);
          return;
        }
      }
    } catch (e) {}
    setHistory([]);
  }, [currentUser?.id]);

  // 9. Task & Broadcast Notifications State
  const [taskNotifications, setTaskNotifications] = useState<UserTaskNotification[]>([]);

  // Subscribe to real-time task notifications from Firebase Firestore
  useEffect(() => {
    if (!currentUser?.id || isQuotaExceeded || !firebaseConfig.autoConnect) return;
    const unsub = subscribeToTaskNotifications(firebaseConfigRef.current, currentUser.id, (notifs) => {
      setTaskNotifications(notifs);
    });
    return () => unsub();
  }, [
    currentUser?.id,
    isQuotaExceeded,
    firebaseConfig.autoConnect,
    firebaseConfig.projectId,
    firebaseConfig.useRealtimeDb,
    firebaseConfig.databaseURL,
  ]);

  // Bản ghi điểm năng suất OHPS được lưu và lấy trực tiếp từ bảng daily_ohps_summary trên Supabase
  const [supabaseOHPSRecord, setSupabaseOHPSRecord] = useState<any | null>(null);

  // Tải bản ghi điểm OHPS đã lưu trong ngày từ Supabase
  const refreshSupabaseOHPS = useCallback(async () => {
    if (!currentUser?.id) return;
    try {
      const record = await fetchDailyOHPSSummaryFromSupabase(currentUser.id);
      if (record) {
        setSupabaseOHPSRecord(record);
      }
    } catch (err) {
      console.warn('[Supabase OHPS] Lỗi tải bản ghi daily_ohps_summary:', err);
    }
  }, [currentUser?.id]);

  useEffect(() => {
    refreshSupabaseOHPS();
  }, [refreshSupabaseOHPS]);

  // Phân tích và tính toán điểm OHPS từ dữ liệu nhật ký đo đạc Supabase & danh sách Task
  // - Nhân viên thường: Điểm task tính theo task do Admin giao (không tính task tự tạo cá nhân)
  // - Admin: Điểm task tính theo các task do Admin tự thêm
  const calculatedOHPS = useMemo(() => {
    const rawLogs = history.map(l => ({
      id: l.id,
      created_at: l.timestamp,
      user_id: l.userId || currentUser?.id || '',
      bpm: l.bpm,
      spo2: l.spo2,
      posture_status: l.postureStatus,
      posture_label: l.postureLabel || (l.postureStatus === 0 ? 'Đúng' : l.postureStatus === 2 ? 'Vắng' : 'Sai tư thế')
    }));

    const rawTasks = (taskNotifications || []).map(t => ({
      id: t.id,
      status: (t.status === 'completed' ? 'completed' : 'pending') as 'pending' | 'completed',
      assigned_to: t.targetUserId,
      assigned_by: t.senderId,
      is_personal: Boolean(t.isPersonal || (currentUser?.id && t.senderId === currentUser.id))
    }));

    // Tính số chu kỳ đứng giải lao trung thực từ nhật ký và thời gian đứng thực tế:
    // 1. Đếm số lần chuyển sang trạng thái đứng từ rawLogs
    let breakSessionsFromLogs = 0;
    let prevIsStanding = false;
    // Sắp xếp rawLogs theo thứ tự thời gian tăng dần để đếm các đợt đứng
    const sortedLogs = [...rawLogs].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    for (const log of sortedLogs) {
      const isStand = log.posture_status === 5 || (log.posture_label && log.posture_label.toLowerCase().includes('đứng'));
      if (isStand && !prevIsStanding) {
        breakSessionsFromLogs++;
      }
      prevIsStanding = Boolean(isStand);
    }

    // 2. Tính từ thời gian đứng thực tế (standingSeconds) trong phiên
    const currentStandingSec = timeStats.standingSeconds || 0;
    // Cứ mỗi 90 giây đứng làm việc tích lũy tương đương 1 chu kỳ giải phóng cột sống
    const timeBasedBreaks = currentStandingSec >= 15 ? Math.max(1, Math.floor(currentStandingSec / 90)) : 0;
    
    // Nếu chưa đứng lần nào (cả từ log lẫn thời gian đứng hiện tại = 0) thì hoàn toàn là 0 lần
    const completedBreaks = Math.max(breakSessionsFromLogs, timeBasedBreaks);
    const userRole = currentUser?.role === 'admin' ? 'admin' : 'employee';

    return calculateOHPSFromLogs(
      rawLogs, 
      rawTasks, 
      4, 
      completedBreaks, 
      80,
      userRole,
      currentUser?.id
    );
  }, [history, taskNotifications, timeStats.standingSeconds, currentUser?.id, currentUser?.role]);

  // Tự động phân tích và lưu (UPSERT) điểm OHPS vào bảng daily_ohps_summary trên Supabase
  useEffect(() => {
    if (!currentUser?.id || isSimulating) return;
    // CHỈ lưu vào Supabase khi CÓ dữ liệu đo đạc thực tế (tránh ghi đè điểm khống vào db)
    if (!calculatedOHPS.hasActualData || calculatedOHPS.dataConfidence === 0) return;
    const timeout = setTimeout(async () => {
      try {
        const ok = await upsertDailyOHPSSummaryToSupabase(currentUser.id, {
          posture_score: calculatedOHPS.breakdown.S_posture,
          break_score: calculatedOHPS.breakdown.S_break,
          vital_score: calculatedOHPS.breakdown.S_vital >= 0 ? calculatedOHPS.breakdown.S_vital : -1,
          task_score: calculatedOHPS.breakdown.S_task,
          hes_score: calculatedOHPS.hesScore,
          ts_score: calculatedOHPS.taskScore,
          ohps_score: calculatedOHPS.ohpsScore,
          data_confidence: calculatedOHPS.dataConfidence,
          has_vital_data: calculatedOHPS.hasVitalData,
        });
        if (ok) {
          refreshSupabaseOHPS();
        }
      } catch (err) {
        console.warn('[Supabase OHPS sync]', err);
      }
    }, 3000);
    return () => clearTimeout(timeout);
  }, [currentUser?.id, calculatedOHPS, isSimulating, refreshSupabaseOHPS]);

  // Mục điểm năng suất hiển thị: Chỉ tính khi CÓ dữ liệu đo đạc thực tế hôm nay
  const ohpsData = useMemo(() => {
    const hasTodayLogs = Boolean(history && history.some(l => (l.bpm > 0 || l.spo2 > 0 || l.postureStatus !== -1)));
    const hasLiveTelemetry = Boolean(
      telemetry &&
        !telemetry.isStale &&
        (isSimulating || isPiOnline) &&
        (telemetry.bpm > 0 || telemetry.spo2 > 0) &&
        telemetry.postureStatus !== -1
    );
    const hasActualDataToday = hasTodayLogs || hasLiveTelemetry;

    // Nếu CHƯA CÓ dữ liệu đo đạc hôm nay: Trả về trạng thái Chưa có dữ liệu
    if (!hasActualDataToday) {
      return {
        hesScore: 0,
        taskScore: 0,
        ohpsScore: 0,
        dataConfidence: 0,
        hasVitalData: false,
        hasActualData: false,
        evaluation: {
          level: 'Chưa có dữ liệu',
          badgeColor: 'bg-slate-100 text-slate-500 border-slate-200',
          meaning: 'Chưa có dữ liệu đo đạc thực tế từ trạm IoT cho ca làm việc hôm nay.'
        },
        breakdown: {
          S_posture: 0,
          S_break: 0,
          S_vital: -1,
          S_task: 0
        }
      };
    }

    if (supabaseOHPSRecord && supabaseOHPSRecord.posture_score !== undefined && supabaseOHPSRecord.data_confidence > 0) {
      return mapSupabaseRowToOHPSResult(supabaseOHPSRecord);
    }
    return calculatedOHPS;
  }, [history, telemetry, supabaseOHPSRecord, calculatedOHPS, isPiOnline, isSimulating]);

  // Refs for audio throttle & last alert timestamp & Firebase history throttle
  const wasAbsentRef = useRef<boolean | null>(null);
  const wasBadPostureRef = useRef<boolean>(false);
  const wasStandingRef = useRef<boolean>(false);
  const lastPostureCorrectVoiceRef = useRef<number>(0);
  const lastStandingVoiceRef = useRef<number>(0);
  const lastAbsentVoiceRef = useRef<number>(0);
  const lastAlertPlayedRef = useRef<number>(0);
  const lastPostureVoiceRef = useRef<number>(0);
  const lastZoneVoiceRef = useRef<number>(0);
  const lastVitalVoiceRef = useRef<number>(0);
  const lastBrowserNotifRef = useRef<number>(0);
  const lastInZoneStatusRef = useRef<boolean>(true);
  const lastFirebaseHistorySaveRef = useRef<number>(0);
  const lastSavedMetricsRef = useRef<{ bpm: number; spo2: number }>({ bpm: 0, spo2: 0 });
  const lastPostureStatusRef = useRef<number>(-1);
  const lastLongSittingAlertRef = useRef<boolean | null>(null);
  const simLongSittingAlertRef = useRef<boolean>(false);
  const webLongSittingAlertRef = useRef<boolean>(false);
  webLongSittingAlertRef.current = webLongSittingAlert;
  const lastUserPresenceWriteAtRef = useRef<number>(0);
  const lastUserPresenceSignatureRef = useRef<string>('');
  const lastUserPresenceVitalsRef = useRef<{ bpm: number; spo2: number }>({ bpm: 0, spo2: 0 });
  const lastSentWebTftStatusRef = useRef<{ key: string; status_code: number } | null>(null);

  // Refs for MAX30102, camera error, stranger, and welcome back audio alerts
  const lastFingerPlacedRef = useRef<boolean>(false);
  const fingerPlacementStartTimeRef = useRef<number | null>(null);
  const hasAnnouncedCompleteRef = useRef<boolean>(false);
  const lastPulseTickRef = useRef<number>(0);
  const lastCameraErrorVoiceRef = useRef<number>(0);
  const wasCameraErrorRef = useRef<boolean>(false);
  const lastWelcomeBackVoiceRef = useRef<number>(0);
  const lastBiometricMeasureAtRef = useRef<number>(Date.now());
  const lastBiometricReminderRef = useRef<number>(0);
  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const thresholdsRef = useRef(thresholds);
  thresholdsRef.current = thresholds;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const timeStatsRef = useRef(timeStats);
  timeStatsRef.current = timeStats;
  const piTimeSourceReadyRef = useRef(false);
  const hasHydratedPiTimeRef = useRef(false);
  const lastPiTimeRef = useRef<{uid:string; day:string; sitting:number; standing:number; bad:number} | null>(null);
  const isSimulatingRef = useRef(isSimulating);
  isSimulatingRef.current = isSimulating;
  const isPiOnlineRef = useRef(isPiOnline);
  isPiOnlineRef.current = isPiOnline;
  const isTelemetryFreshRef = useRef(isTelemetryFresh);
  isTelemetryFreshRef.current = isTelemetryFresh;
  const isPiCounterFreshRef = useRef(isPiCounterFresh);
  isPiCounterFreshRef.current = isPiCounterFresh;
  const lastPiHeartbeatMsRef = useRef<number | null>(lastPiHeartbeatMs);
  lastPiHeartbeatMsRef.current = lastPiHeartbeatMs;
  const lastTelemetryPacketMsRef = useRef<number | null>(lastTelemetryPacketMs);
  lastTelemetryPacketMsRef.current = lastTelemetryPacketMs;
  const currentVietnamDateKeyRef = useRef<string>(currentVietnamDateKey);
  currentVietnamDateKeyRef.current = currentVietnamDateKey;
  const lastProcessedPacketTimestampRef = useRef<string>('');
  const faceSessionIdRef = useRef<string | null>(null);
  const isFaceSessionVerifiedRef = useRef<boolean>(false);
  const isPiStoppedRef = useRef<boolean>(isPiStopped);
  isPiStoppedRef.current = isPiStopped;
  const deviceConnectionStatusRef = useRef<DeviceConnectionStatus>(deviceConnectionStatus);
  deviceConnectionStatusRef.current = deviceConnectionStatus;
  const firebaseConfigRef = useRef(firebaseConfig);
  firebaseConfigRef.current = firebaseConfig;
  const prevTelemetrySubScopeRef = useRef<{ device: string; isSim: boolean } | null>(null);
  const tabIdRef = useRef<string>(`tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const [allRegisteredUsers, setAllRegisteredUsers] = useState<AuthUser[]>([]);

  useEffect(() => {
    if (!currentUser?.id || isQuotaExceeded) return;
    fetchAllUsers().then(users => {
      if (users && users.length > 0) {
        setAllRegisteredUsers(users);
      }
    }).catch(() => {});
  }, [currentUser?.id, isQuotaExceeded, firebaseConfig.projectId]);

  // Save thresholds & zone when changed
  useEffect(() => {
    localStorage.setItem(`theodoisk_thresholds_${currentUser?.id || 'anonymous'}`, JSON.stringify(thresholds));
  }, [thresholds, currentUser?.id]);

  // Load the saved settings for the Firebase Auth UID (not global localStorage).
  useEffect(() => {
    if (!currentUser?.id || isQuotaExceeded) return;
    const uid = currentUser.id;
    const stop = watchPiSettings(uid, saved => {
      setThresholds(prev => ({ ...prev, ...DEFAULT_PI_THRESHOLDS, ...saved }));
    }, err => console.warn('[PI SETTINGS]', err.message));
    return stop;
  }, [currentUser?.id, isQuotaExceeded]);

  useEffect(() => {
    lastBiometricMeasureAtRef.current = Date.now();
    lastBiometricReminderRef.current = 0;
  }, [currentUser?.id]);

  const saveThresholdsForPi = async (newThresholds: AlertThresholds) => {
    const uid = currentUserRef.current?.id;
    if (!uid) throw new Error('Cần đăng nhập để đồng bộ ngưỡng với Raspberry Pi.');
    await savePiSettings(uid, newThresholds);
    setThresholds(newThresholds);
    setClearNotice(`Đã đồng bộ ngưỡng & nhắc đo sinh trắc học lên Firestore (users/${uid}/preferences/office_health).`);
    setTimeout(() => setClearNotice(null), 5000);
  };

  const saveThresholdsForUser = async (targetUid: string, newThresholds: AlertThresholds) => {
    const uid = targetUid || currentUserRef.current?.id;
    if (!uid) throw new Error('Cần đăng nhập để đồng bộ ngưỡng với Raspberry Pi.');
    await savePiSettings(uid, newThresholds, isManager);
    if (uid === currentUserRef.current?.id) {
      setThresholds(newThresholds);
    }
    const targetUserObj = allRegisteredUsers.find(u => u.id === uid);
    const label = targetUserObj?.fullName || targetUserObj?.email || uid;
    setClearNotice(`Đã đồng bộ ngưỡng Firestore cho ${label} (users/${uid}/preferences/office_health).`);
    setTimeout(() => setClearNotice(null), 5000);
  };

  const rawUserDevice = (currentUser?.deviceId || currentUser?.device || '').trim();
  const canUnlockMonitoring = isSimulating || (assignmentVerificationState === 'VERIFIED' && Boolean(rawUserDevice));
  const assignedDevice = canUnlockMonitoring ? rawUserDevice : '';

  // Pi is the authoritative source when office_health_time/{uid} is actively updated;
  // otherwise same-day UID-scoped Web fallback restores and runs only when telemetry is fresh and face is verified.
  useEffect(() => {
    const uid = currentUser?.id;
    const deviceForTime = assignedDevice;
    const todayKey = getVietnamDateKey();

    if (isQuotaExceeded) {
      return;
    }

    piTimeSourceReadyRef.current = false;
    setHasAuthoritativePiTimeSource(false);
    setLastPiCounterUpdatedMs(null);
    hasHydratedPiTimeRef.current = false;
    lastPiTimeRef.current = null;
    setHasTodayPiData(false);
    setWaitingForTodayData(false);
    setLastPiTimeSyncAt(null);
    setWebLongSittingAlert(false);
    webLongSittingAlertRef.current = false;

    if (!uid || !deviceForTime || isSimulating) {
      if (assignmentVerificationState === 'UNASSIGNED' || !uid || isSimulating) {
        setTimeStats({ ...EMPTY_TIME_STATS });
      }
      return;
    }

    const restoredFallback = loadSameDayFallbackStats(uid, deviceForTime, todayKey);
    if (restoredFallback) {
      setTimeStats(restoredFallback.counters);
      setWebLongSittingAlert(Boolean(restoredFallback.longSittingAlert));
      webLongSittingAlertRef.current = Boolean(restoredFallback.longSittingAlert);
      setHasTodayPiData(true);
    } else {
      // Prevent transient display of previous signed-in user's or previous day's counters.
      setTimeStats({ ...EMPTY_TIME_STATS });
    }

    const onStorageSync = (e: StorageEvent) => {
      const expectedKey = buildFallbackStorageKey(uid, deviceForTime, currentVietnamDateKeyRef.current);
      if (e.key !== expectedKey || piTimeSourceReadyRef.current) return;
      const latest = loadSameDayFallbackStats(uid, deviceForTime, currentVietnamDateKeyRef.current);
      if (latest) {
        setTimeStats(latest.counters);
        setWebLongSittingAlert(Boolean(latest.longSittingAlert));
        webLongSittingAlertRef.current = Boolean(latest.longSittingAlert);
        setHasTodayPiData(true);
      }
    };
    window.addEventListener('storage', onStorageSync);

    const unwatch = watchPiTimeStats(uid, snap => {
      if (!snap) {
        hasHydratedPiTimeRef.current = true;
        if (!piTimeSourceReadyRef.current) {
          const fallbackCheck = loadSameDayFallbackStats(uid, deviceForTime, currentVietnamDateKeyRef.current);
          setHasTodayPiData(Boolean(fallbackCheck));
          setWaitingForTodayData(false);
        }
        return;
      }

      const nowMs = Date.now();
      const timeoutSec = normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec);
      const validation = evaluatePiTimeSnapshot({
        snapshotUid: snap.uid,
        expectedUid: uid,
        snapshotDeviceId: snap.deviceId,
        expectedDeviceId: deviceForTime,
        snapshotDateKey: snap.dateKey,
        snapshotUpdatedAtMs: snap.updatedAtMs,
        snapshotSessionId: snap.sessionId,
        expectedSessionId: faceSessionIdRef.current,
        nowMs,
        offlineTimeoutSec: timeoutSec,
      });

      if (!validation.accepted) return;

      if (snap.updatedAtMs !== null) {
        if (validation.acceptDailyTotals && validation.isPiCounterFresh && !isPiStoppedRef.current) {
          setLastPiHeartbeatMs(prev => (prev === null || snap.updatedAtMs! > prev ? snap.updatedAtMs! : prev));
        }
        setLastPiCounterUpdatedMs(prev => (prev === null || snap.updatedAtMs! > prev ? snap.updatedAtMs! : prev));
        setLastPiTimeSyncAt(new Date(snap.updatedAtMs).toLocaleTimeString('vi-VN'));
      }

      const counters = snap.counters;

      if (!validation.acceptDailyTotals) {
        // Snapshot is from a previous day (after 00:00 Asia/Ho_Chi_Minh before Pi writes today's doc)
        setHasTodayPiData(false);
        setWaitingForTodayData(true);
        piTimeSourceReadyRef.current = true;
        setHasAuthoritativePiTimeSource(true);
        setTimeStats(prev => ({
          ...EMPTY_TIME_STATS,
          continuousSittingSeconds: validation.preserveContinuousCycleFromYesterday
            ? counters.continuousSittingSeconds
            : prev.continuousSittingSeconds,
          continuousStandingSeconds: validation.preserveContinuousCycleFromYesterday
            ? counters.continuousStandingSeconds
            : prev.continuousStandingSeconds,
          continuousBadPostureSeconds: validation.preserveContinuousCycleFromYesterday
            ? (counters.continuousBadPostureSeconds ?? 0)
            : (prev.continuousBadPostureSeconds ?? 0),
          nextStandReminderAt: validation.preserveContinuousCycleFromYesterday
            ? (counters.nextStandReminderAt ?? null)
            : (prev.nextStandReminderAt ?? null),
          nextStandReminderInSec: validation.preserveContinuousCycleFromYesterday
            ? (counters.nextStandReminderInSec ?? null)
            : (prev.nextStandReminderInSec ?? null),
        }));
        hasHydratedPiTimeRef.current = true;
        return;
      }

      piTimeSourceReadyRef.current = true;
      setHasAuthoritativePiTimeSource(true);
      setHasTodayPiData(true);
      setWaitingForTodayData(false);

      const prev = lastPiTimeRef.current;
      const currentThresholds = thresholdsRef.current;
      const snapContinuousBad = counters.continuousBadPostureSeconds ?? counters.badPostureSeconds;
      // Only fire notifications/audio on live transitions after hydration AND while Pi counter doc is fresh & verified
      if (
        hasHydratedPiTimeRef.current &&
        validation.isPiCounterFresh &&
        isFaceSessionVerifiedRef.current &&
        prev &&
        prev.uid === uid &&
        prev.day === snap.dateKey
      ) {
        if (prev.bad < currentThresholds.incorrectPostureSec &&
            snapContinuousBad >= currentThresholds.incorrectPostureSec) {
          if (currentThresholds.soundEnabled || currentThresholds.voiceAlertEnabled)
            playErgonomicVoiceAlert('long_incorrect', {
              playChime: currentThresholds.soundEnabled,
              playVoice: currentThresholds.voiceAlertEnabled,
            });
          if (currentThresholds.browserNotificationEnabled) {
            notificationManager.sendNotification({title:'⚠️ Sai tư thế kéo dài',body:'Vui lòng điều chỉnh tư thế ngồi.',tag:'pi-bad-posture'});
          }
        }
        // Khi kết nối Pi 4 thật: Pi chịu trách nhiệm phát âm thanh nhắc đứng lặp lại; Web chỉ gửi thông báo trình duyệt nhẹ nếu được bật
        if (prev.sitting < currentThresholds.longSittingSec &&
            counters.continuousSittingSeconds >= currentThresholds.longSittingSec) {
          if (currentThresholds.browserNotificationEnabled) {
            notificationManager.sendNotification({title:'⏰ Đã ngồi quá lâu',body:'Hãy đứng lên và vận động để giảm áp lực cột sống.',tag:'pi-long-sitting'});
          }
        }
        if (prev.standing < currentThresholds.standingTargetSec &&
            counters.continuousStandingSeconds >= currentThresholds.standingTargetSec) {
          if (currentThresholds.soundEnabled || currentThresholds.voiceAlertEnabled) playErgonomicVoiceAlert('standing_goal_reached', {
            playChime: currentThresholds.soundEnabled,
            playVoice: currentThresholds.voiceAlertEnabled,
          });
          if (currentThresholds.browserNotificationEnabled) {
            notificationManager.sendNotification({title:'🎉 Đạt mục tiêu đứng',body:'Bạn đã hoàn thành thời gian đứng được khuyến nghị.',tag:'pi-standing-goal'});
          }
        }
      }
      lastPiTimeRef.current = {
        uid,
        day: snap.dateKey,
        sitting: counters.continuousSittingSeconds,
        standing: counters.continuousStandingSeconds,
        bad: snapContinuousBad,
      };
      if (snap.longSittingAlert !== undefined) {
        setWebLongSittingAlert(snap.longSittingAlert);
        webLongSittingAlertRef.current = snap.longSittingAlert;
      }
      hasHydratedPiTimeRef.current = true;
      setTimeStats({ ...counters });
    }, err => console.warn('[PI TIME]', err.message));

    return () => {
      window.removeEventListener('storage', onStorageSync);
      unwatch();
      releaseFallbackTickLock(uid, deviceForTime, tabIdRef.current);
    };
  }, [currentUser?.id, assignedDevice, isSimulating, isQuotaExceeded, assignmentVerificationState]);

  // Persist history records to localStorage on every state change (strictly scoped per user)
  useEffect(() => {
    if (!currentUser) return;
    try {
      const storageKey = `theodoisk_history_${currentUser.id}`;
      const userOnly = history.filter(l => 
        !l.userId || l.userId === currentUser.id || 
        (l.userEmail && l.userEmail.toLowerCase() === currentUser.email.toLowerCase())
      );
      localStorage.setItem(storageKey, JSON.stringify(userOnly.slice(0, 200)));
    } catch (e) {
      console.error('Error saving history to localStorage:', e);
    }
  }, [history, currentUser?.id]);

  // Handle new incoming telemetry packet (8-step validation & audio/telemetry gating pipeline)
  const handleIncomingTelemetry = useCallback((data: HealthTelemetry) => {
    // 1. Deduplicate exact same snapshot emitted repeatedly by Firestore cache
    const packetDedupKey = [
      data.timestamp || '',
      data.postureStatus,
      data.postureLabel || '',
      data.trackingActive ? '1' : '0',
      data.inZone ? '1' : '0',
      data.faceVerified ? '1' : '0',
      data.bpm,
      data.spo2,
      data.longSittingAlert ? '1' : '0',
      data.piSessionStatus || '',
      data.piSessionId || '',
      data.piHeartbeatAt || '',
      data.userId || '',
      data.isStopped ? '1' : '0',
      data.isExplicitlyCleared ? '1' : '0',
      data.clearedAtMs ?? '',
      data.isStale ? '1' : '0',
    ].join('|');
    if (packetDedupKey === lastProcessedPacketTimestampRef.current) {
      return;
    }
    lastProcessedPacketTimestampRef.current = packetDedupKey;
    setSnapshotsReceived(c => c + 1);

    const nowMs = Date.now();
    const timeoutSec = normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec);
    const freshnessSec = normalizeTelemetryFreshnessSec(thresholdsRef.current.telemetryFreshnessSec);

    // 2. Reject explicit STOPPED / shutdown docs unconditionally
    if (!isSimulatingRef.current && (data.isStopped || isPiStoppedSignal(data as Record<string, any>))) {
      setSnapshotsRejected(c => c + 1);
      setLastRejectionReason('PI_STOPPED');
      setIsPiStopped(true);
      isPiStoppedRef.current = true;
      lastPiHeartbeatMsRef.current = null;
      lastTelemetryPacketMsRef.current = null;
      setLastPiHeartbeatMs(null);
      setLastTelemetryPacketMs(null);
      setHeartbeatResetCount(c => c + 1);
      setLastHeartbeatResetReason('PI_STOPPED');
      wasAbsentRef.current = null;
      stopVoiceAlert();
      setLastAudioEvent('BLOCKED');
      setLastAudioReason('PI_STOPPED');
      setDeviceConnectionStatus('OFFLINE');
      setIsConnected(true);
      setTelemetry(prev => ({
        ...prev,
        ...data,
        postureStatus: -1,
        postureLabel: 'Đã kết thúc phiên',
        trackingActive: false,
        inZone: false,
        faceVerified: false,
        bpm: 0,
        spo2: 0,
        isStale: true,
        isStopped: true,
        piTimestampValid: false,
      }));
      return;
    }

    // 3. Reject payloads authored for a different user UID
    const currentUid = currentUserRef.current?.id || null;
    if (!isSimulatingRef.current && currentUid && data.userId && data.userId !== currentUid) {
      setSnapshotsRejected(c => c + 1);
      setLastRejectionReason('UID_MISMATCH');
      return;
    }

    // 4. Respect explicit Web clear ONLY when cleared_at is not older than a newer live Pi heartbeat
    const rawLabelLower = String(data.postureLabel || '').toLowerCase();
    const isFaceAuthWaitLabel =
      rawLabelLower.includes('xác thực') ||
      rawLabelLower.includes('xac thuc') ||
      rawLabelLower.includes('verified') ||
      rawLabelLower.includes('đang xác nhận') ||
      rawLabelLower.includes('chờ');

    const isCameraError =
      Boolean(
        data.postureLabel &&
          (rawLabelLower.includes('lỗi') ||
            rawLabelLower.includes('error') ||
            rawLabelLower.includes('mất camera') ||
            rawLabelLower.includes('ngắt kết nối'))
      ) ||
      (data.postureStatus === -1 &&
        !data.trackingActive &&
        !isFaceAuthWaitLabel &&
        data.postureLabel !== 'Chưa có dữ liệu' &&
        !data.source?.includes('Đã xóa'));

    const isExplicitlyCleared =
      Boolean(data.isExplicitlyCleared) ||
      Boolean((data as any).cleared_at && !data.piTimestampValid) ||
      Boolean(data.source?.includes('Đã xóa') && !data.piTimestampValid) ||
      (data.postureStatus === -1 &&
        data.postureLabel === 'Chưa có dữ liệu' &&
        data.bpm === 0 &&
        data.spo2 === 0 &&
        !data.trackingActive &&
        !data.image);

    if (isExplicitlyCleared && !isCameraError) {
      const existingHb = lastPiHeartbeatMsRef.current;
      const clearedMs = data.clearedAtMs ?? parsePiTimestampMs((data as any).cleared_at, nowMs);
      if (existingHb !== null && clearedMs !== null && existingHb > clearedMs + 1000) {
        setSnapshotsRejected(c => c + 1);
        setLastRejectionReason('STALE_CLEARED_OVERRIDE');
        return;
      }
      setSnapshotsAccepted(c => c + 1);
      setTelemetry({ ...data, isStale: true, piTimestampValid: false });
      setHasReceivedData(false);
      setLastUpdate(null);
      lastPiHeartbeatMsRef.current = null;
      lastTelemetryPacketMsRef.current = null;
      setLastPiHeartbeatMs(null);
      setLastTelemetryPacketMs(null);
      wasAbsentRef.current = null;
      stopVoiceAlert();
      setDeviceConnectionStatus('OFFLINE');
      setIsConnected(true);
      return;
    }

    // 5. Extract genuine Pi heartbeat vs sensor telemetry write timestamp separately
    const packetHeartbeatMs = !isSimulatingRef.current
      ? parsePiTimestampMs(data.piHeartbeatAt ?? data.timestamp, nowMs)
      : nowMs;
    const packetTelemetryMs = !isSimulatingRef.current
      ? parsePiTimestampMs(data.timestamp, nowMs)
      : nowMs;

    const effectiveHeartbeatMs = !isSimulatingRef.current
      ? (Math.max(packetHeartbeatMs ?? 0, lastPiHeartbeatMsRef.current ?? 0) || null)
      : nowMs;

    const packetLiveness = computePiOnlineStatus({
      lastPiTimestampMs: effectiveHeartbeatMs,
      nowMs,
      timeoutSec,
      isSimulating: isSimulatingRef.current,
    });

    const isWaitingSessionStatus =
      data.piSessionStatus === 'WAIT_LOGIN' || data.piSessionStatus === 'STOPPED';
    const hasSensorTelemetryWrite =
      !isWaitingSessionStatus &&
      packetTelemetryMs !== null &&
      (data.postureStatus >= 0 || data.faceVerified || data.bpm > 0 || data.spo2 > 0 || data.trackingActive);

    const effectiveTelemetryMs = !isSimulatingRef.current
      ? (Math.max(hasSensorTelemetryWrite ? packetTelemetryMs! : 0, lastTelemetryPacketMsRef.current ?? 0) || null)
      : nowMs;

    const packetFreshness = computeTelemetryFreshness({
      lastTelemetryMs: !isSimulatingRef.current ? (hasSensorTelemetryWrite ? packetTelemetryMs : effectiveTelemetryMs) : nowMs,
      nowMs,
      freshnessSec,
      isSimulating: isSimulatingRef.current,
    });

    setSnapshotsAccepted(c => c + 1);

    if (!isSimulatingRef.current) {
      if (packetHeartbeatMs !== null) {
        const nextHb = Math.max(packetHeartbeatMs, lastPiHeartbeatMsRef.current ?? 0);
        lastPiHeartbeatMsRef.current = nextHb;
        setLastPiHeartbeatMs(nextHb);
      }
      if (hasSensorTelemetryWrite && packetTelemetryMs !== null) {
        const nextTel = Math.max(packetTelemetryMs, lastTelemetryPacketMsRef.current ?? 0);
        lastTelemetryPacketMsRef.current = nextTel;
        setLastTelemetryPacketMs(nextTel);
      }
      if (packetLiveness.isPiOnline) {
        setIsPiStopped(false);
        isPiStoppedRef.current = false;
        setDeviceConnectionStatus('ONLINE');
      } else {
        setDeviceConnectionStatus('OFFLINE');
      }
      if (data.piSessionId !== undefined) {
        setPiSessionId(data.piSessionId ?? null);
      }
    }

    const isVerifying = !isCameraError && data.postureStatus === -1 && (isFaceAuthWaitLabel || data.trackingActive);
    void isVerifying;

    // 6. Freeze UI without audio alerts or Supabase writes if Pi offline OR telemetry packet is stale
    if (!isSimulatingRef.current && (!packetLiveness.isPiOnline || !packetFreshness.isTelemetryFresh)) {
      const hasMeaningfulSnapshot = Boolean(
        data.bpm > 0 ||
          data.spo2 > 0 ||
          data.postureStatus >= 0 ||
          data.image ||
          (data.postureLabel && data.postureLabel !== 'Chưa có dữ liệu')
      );
      wasAbsentRef.current = null;
      stopVoiceAlert();
      setLastAudioEvent('BLOCKED');
      setLastAudioReason(!packetLiveness.isPiOnline ? 'PI_OFFLINE' : 'TELEMETRY_STALE');
      setTelemetry({
        ...data,
        isStale: true,
        packetAgeSeconds: packetLiveness.ageSeconds ?? packetFreshness.ageSeconds ?? data.packetAgeSeconds,
      });
      setHasReceivedData(hasMeaningfulSnapshot);
      setLastUpdate(
        (packetTelemetryMs ?? packetHeartbeatMs) !== null
          ? new Date((packetTelemetryMs ?? packetHeartbeatMs)!).toLocaleTimeString('vi-VN')
          : null
      );
      setIsConnected(true);
      return;
    }

    setTelemetry({
      ...data,
      isStale: false,
      packetAgeSeconds: packetFreshness.ageSeconds ?? 0,
    });
    setHasReceivedData(true);
    setLastUpdate(
      (packetTelemetryMs ?? packetHeartbeatMs) !== null
        ? new Date((packetTelemetryMs ?? packetHeartbeatMs)!).toLocaleTimeString('vi-VN')
        : null
    );
    setIsConnected(true);

    // Lưu vào kho nhật ký lịch sử
    appendTelemetryToHistory(data);

    // Evaluate for immediate alerts (decoupled posture alerts + independent longSittingAlert)
    const currentThresholds = thresholdsRef.current;
    const isAbsent = !isCameraError && (data.postureStatus === 2 || (data.postureStatus !== -1 && data.postureStatus !== 5 && data.trackingActive === false));
    const isStanding = !isCameraError && !isAbsent && (data.postureStatus === 5 || rawLabelLower.includes('đứng'));
    const isBadPosture = !isCameraError && !isAbsent && !isStanding && (data.postureStatus === 1 || data.postureStatus === 3);
    const isCorrectPosture = !isCameraError && !isAbsent && !isStanding && data.postureStatus === 0;
    const isOutOfZone = !isCameraError && !isAbsent && !isStanding && data.inZone === false;
    const isAbnormalHR = data.bpm > 0 && (data.bpm < currentThresholds.hrMin || data.bpm > currentThresholds.hrMax);
    const isAbnormalSpO2 = data.spo2 > 0 && data.spo2 < currentThresholds.spo2Min;

    const effectiveLongSittingAlert =
      !isCameraError &&
      !isAbsent &&
      data.postureStatus !== -1 &&
      (Boolean(data.longSittingAlert) ||
        data.postureStatus === 4 ||
        (isSimulatingRef.current && simLongSittingAlertRef.current) ||
        (!isSimulatingRef.current && !piTimeSourceReadyRef.current && webLongSittingAlertRef.current));

    const sessionVerifiedNow = isSimulatingRef.current || (isFaceSessionVerifiedRef.current && data.piSessionStatus !== 'WAIT_LOGIN');
    const isFaceMismatch = !sessionVerifiedNow && (
      Boolean(data.faceVerified === false && (data.bpm > 0 || data.inZone || data.postureStatus >= 0)) ||
      Boolean(data.postureLabel && (
        rawLabelLower.includes('người lạ') ||
        rawLabelLower.includes('không khớp') ||
        rawLabelLower.includes('reverify') ||
        rawLabelLower.includes('sai khuôn mặt')
      ))
    );

    const alertParts: string[] = [];
    if (isAbnormalHR) {
      alertParts.push(data.bpm < currentThresholds.hrMin ? 'Nhịp tim chậm' : 'Nhịp tim nhanh');
    }
    if (isAbnormalSpO2) {
      alertParts.push('Thiếu oxy SpO₂');
    }
    if (isFaceMismatch) {
      alertParts.push('Khuôn mặt không khớp');
      setUnauthorizedFaceAlert({
        active: true,
        message: 'Khuôn mặt trước camera Pi 4 không khớp với tài khoản được gán (hoặc phát hiện người lạ).',
        time: new Date().toLocaleTimeString('vi-VN')
      });
    }
    if (data.postureStatus === 3) {
      alertParts.push('Sai tư thế lâu (>2 phút)');
    }
    if (effectiveLongSittingAlert) {
      alertParts.push(isStanding ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu');
    }
    if (isOutOfZone && currentThresholds.outOfZoneAlertEnabled) {
      alertParts.push('Ngoài vùng quan sát');
    }

    const hasAlert = alertParts.length > 0;
    const alertType = alertParts.join(' • ');

    if ((sessionVerifiedNow || data.faceVerified === true) && !isFaceMismatch) {
      setUnauthorizedFaceAlert(null);
    }

    // Audio chime & Vietnamese voice alert triggers với cơ chế giãn cách (Throttling) chuẩn y tế công thái học
    const now = Date.now();
    const canPlayAudio = currentThresholds.soundEnabled;
    const canPlayVoice = currentThresholds.voiceAlertEnabled;

    if (canPlayAudio || canPlayVoice) {
      // 0. Cảnh báo an ninh: Khuôn mặt không khớp / Người lạ (giãn cách 30 giây)
      if (isFaceMismatch && now - lastAlertPlayedRef.current > 30000) {
        lastAlertPlayedRef.current = now;
        playStrangerAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
          customMessage: 'Cảnh báo an ninh: Phát hiện khuôn mặt không khớp hoặc người lạ trước trạm làm việc! Hệ thống đã tạm dừng ghi nhận dữ liệu.'
        });
      }
      // 0.1 Cảnh báo phần cứng: Lỗi camera USB (giãn cách 40 giây)
      else if (isCameraError && (!wasCameraErrorRef.current || now - lastCameraErrorVoiceRef.current > 40000)) {
        lastCameraErrorVoiceRef.current = now;
        lastAlertPlayedRef.current = now;
        playCameraErrorAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
        });
      }
      // 1. Cảnh báo tư thế sai ("Xin hãy ngồi thẳng lưng lên!" hoặc "Bạn đang ngồi sai tư thế quá lâu!")
      else if (isBadPosture) {
        const isProlongedBad = data.postureStatus === 3;
        const timeSinceLastVoice = now - lastPostureVoiceRef.current;
        // Giãn cách: Sai lâu nhắc sau mỗi 30s, sai mới phát hiện nhắc sau mỗi 45s (tránh spam âm thanh liên tục)
        const voiceCooldown = isProlongedBad ? 30000 : 45000;
        if (timeSinceLastVoice > voiceCooldown) {
          lastPostureVoiceRef.current = now;
          lastAlertPlayedRef.current = now;
          playErgonomicVoiceAlert(isProlongedBad ? 'long_incorrect' : 'posture_incorrect', {
            playChime: canPlayAudio,
            playVoice: canPlayVoice,
          });
        }
      }
      // 1.1 Khích lệ khi ngồi đúng tư thế trở lại sau khi sai tư thế (giãn cách 20 giây)
      else if (wasBadPostureRef.current && isCorrectPosture && now - lastPostureCorrectVoiceRef.current > 20000) {
        lastPostureCorrectVoiceRef.current = now;
        playPostureCorrectAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
        });
      }
      // 1.2 Nhận diện chuyển sang trạng thái đứng làm việc (giãn cách 30 giây)
      else if (!wasStandingRef.current && isStanding && now - lastStandingVoiceRef.current > 30000) {
        lastStandingVoiceRef.current = now;
        playStandingActiveAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
        });
      }
      // 2. Nhắc nhở ngồi ngoài vùng quan sát camera (chỉ nhắc khi tính năng bật và cách nhau tối thiểu 60 giây)
      else if (isOutOfZone && currentThresholds.outOfZoneAlertEnabled) {
        const timeSinceLastZoneVoice = now - lastZoneVoiceRef.current;
        if (timeSinceLastZoneVoice > 60000) {
          lastZoneVoiceRef.current = now;
          lastAlertPlayedRef.current = now;
          playErgonomicVoiceAlert('out_of_zone', {
            playChime: canPlayAudio,
            playVoice: canPlayVoice,
          });
        }
      }
      // 3. Cảnh báo chỉ số sinh tồn bất thường (Nhịp tim / SpO2 - giãn cách 45 giây)
      else if ((isAbnormalHR || isAbnormalSpO2) && now - lastVitalVoiceRef.current > 45000) {
        lastVitalVoiceRef.current = now;
        lastAlertPlayedRef.current = now;
        playErgonomicVoiceAlert('vital_abnormal', {
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
          customMessage: `Cảnh báo: ${alertType}! Xin hãy kiểm tra lại trạng thái cơ thể!`,
        });
      }
    }

    wasCameraErrorRef.current = isCameraError;
    wasBadPostureRef.current = isBadPosture;
    wasStandingRef.current = isStanding;

    // === TƯƠNG TÁC ÂM THANH CẢM BIẾN MAX30102 (ĐẶT TAY, ĐANG ĐO, ĐÃ ĐO XONG, BỎ TAY) ===
    const hasFinger = Boolean(data.bpm > 0 || data.spo2 > 0);
    if (hasFinger) {
      lastBiometricMeasureAtRef.current = now;
    }
    const wasFingerPlaced = lastFingerPlacedRef.current;

    if (canPlayAudio || canPlayVoice) {
      // 1. Đặt tay vào cảm biến MAX30102
      if (!wasFingerPlaced && hasFinger) {
        lastFingerPlacedRef.current = true;
        fingerPlacementStartTimeRef.current = now;
        hasAnnouncedCompleteRef.current = false;
        playFingerPlacedAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
        });
      }
      // 2. Bỏ tay khỏi cảm biến MAX30102
      else if (wasFingerPlaced && !hasFinger) {
        lastFingerPlacedRef.current = false;
        fingerPlacementStartTimeRef.current = null;
        hasAnnouncedCompleteRef.current = false;
        playFingerRemovedAlert({
          playChime: canPlayAudio,
          playVoice: canPlayVoice,
        });
      }
      // 3. Đang giữ tay trên cảm biến (ĐANG ĐO & ĐÃ ĐO XONG)
      else if (wasFingerPlaced && hasFinger) {
        // Tiếng nhịp tim PPG y tế trong lúc đang đo (khoảng cách tối thiểu 1.4s)
        if (canPlayAudio && now - lastPulseTickRef.current >= 1400) {
          lastPulseTickRef.current = now;
          playMeasuringPulseSound();
        }

        // Đã đo xong: Giữ tay ổn định ≥ 3.5s và có chỉ số sinh trắc học hợp lệ
        const holdDuration = fingerPlacementStartTimeRef.current ? (now - fingerPlacementStartTimeRef.current) : 0;
        if (!hasAnnouncedCompleteRef.current && holdDuration >= 3500 && data.bpm >= 45 && data.spo2 >= 85) {
          hasAnnouncedCompleteRef.current = true;
          playMeasureCompleteAlert(data.bpm, data.spo2, {
            playChime: canPlayAudio,
            playVoice: canPlayVoice,
          });
        }
      }
    } else {
      lastFingerPlacedRef.current = hasFinger;
    }

    // 4. Browser Notification API (Giãn cách tối thiểu 45 giây để tránh bắn thông báo dồn dập vào màn hình)
    if (hasAlert && currentThresholds.browserNotificationEnabled && now - lastBrowserNotifRef.current > 45000) {
      let notifTitle = '⚠️ Cảnh Báo Sức Khỏe - HealthOffice';
      let notifBody = '';

      if (isBadPosture) {
        notifTitle = data.postureStatus === 3 ? '🚨 Cảnh Báo: Sai Tư Thế Quá Lâu!' : '⚠️ Nhắc Nhở Tư Thế Ngồi';
        notifBody = data.postureStatus === 3
          ? 'Bạn đang ngồi sai tư thế liên tục hơn 2 phút. Hãy ngồi thẳng lưng để bảo vệ cột sống!'
          : 'Phát hiện tư thế gù lưng hoặc nghiêng vẹo. Xin hãy điều chỉnh lại tư thế ngồi!';
      } else if (isAbnormalHR) {
        notifTitle = '❤️ Cảnh Báo Nhịp Tim Bất Thường';
        notifBody = `Nhịp tim hiện tại là ${data.bpm} bpm (${alertType}). Hãy thả lỏng và hít thở đều!`;
      } else if (isAbnormalSpO2) {
        notifTitle = '🫁 Cảnh Báo Nồng Độ Oxy SpO₂ Thấp';
        notifBody = `Nồng độ oxy SpO₂ đang ở mức ${data.spo2}%. Hãy hít thở sâu hoặc kiểm tra lại cảm biến!`;
      } else if (isOutOfZone && currentThresholds.outOfZoneAlertEnabled) {
        notifTitle = '👀 Nhắc Nhở Vùng Giám Sát';
        notifBody = 'Bạn đang ngồi lệch hoặc ra ngoài vùng camera AI. Hãy ngồi vào vị trí để tiếp tục đo!';
      }

      if (notifBody) {
        lastBrowserNotifRef.current = now;
        notificationManager.sendNotification({
          title: notifTitle,
          body: notifBody,
          tag: alertType || 'health_alert',
        });
      }
    }

    lastInZoneStatusRef.current = data.inZone;

    // Create telemetry log entry with full date and time
    const packetDate = data.timestamp ? new Date(data.timestamp) : new Date();
    const validPacketDate = isNaN(packetDate.getTime()) ? new Date() : packetDate;
    const timeFormatted = validPacketDate.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const dateFormatted = normalizeDateFormatted(validPacketDate);
    const dateTimeFormatted = `${dateFormatted} ${timeFormatted}`;

    const activeUser = currentUserRef.current;
    const continuousSittingSeconds =
      data.continuousSittingSeconds ?? timeStatsRef.current.continuousSittingSeconds ?? 0;
    const newEntry: TelemetryLog = {
      id: `rec-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      timestamp: validPacketDate.toISOString(),
      timeFormatted,
      dateFormatted,
      dateTimeFormatted,
      bpm: data.bpm,
      spo2: data.spo2,
      postureStatus: data.postureStatus,
      postureLabel: data.postureStatus === 4 ? 'Không xác định (dữ liệu cũ)' : data.postureLabel,
      trackingActive: data.trackingActive,
      hasAlert,
      longSittingAlert: effectiveLongSittingAlert,
      continuousSittingSeconds,
      nextStandReminderAt: data.nextStandReminderAt ?? null,
      nextStandReminderInSec: data.nextStandReminderInSec ?? null,
      alertType,
      inZone: data.inZone,
      userId: activeUser?.id,
      userEmail: activeUser?.email,
      userName: activeUser?.fullName || activeUser?.username,
      device: activeUser?.device || ''
    };

    // === BỎ QUA GHI NHẬT KÝ KHI ĐANG CHỜ XÁC THỰC KHUÔN MẶT ===
    const pStatus = Number(data.postureStatus ?? -1);
    const pLabel = String(data.postureLabel || '').toLowerCase();
    const isWaitingFaceAuth =
      pStatus === -1 ||
      isWaitingSessionStatus ||
      pLabel.includes('chờ xác thực') ||
      pLabel.includes('chưa verified') ||
      pLabel.includes('phân công cho tài khoản khác');

    // 7. Strict Absent / Return audio & presence log gate via canonical state machine
    const absentDecision = shouldTriggerAbsentAudio({
      isSimulating: isSimulatingRef.current,
      isPiOnline: packetLiveness.isPiOnline,
      isTelemetryFresh: packetFreshness.isTelemetryFresh,
      isFaceVerified: sessionVerifiedNow,
      isWaitingFaceAuth,
      isCameraError,
      isExplicitlyCleared,
      isStopped: Boolean(data.isStopped),
      postureStatus: pStatus,
      inZone: Boolean(data.inZone),
      trackingActive: Boolean(data.trackingActive),
      prevWasAbsent: wasAbsentRef.current,
      currentUid,
      telemetryUid: data.userId ?? null,
      activeSessionId: faceSessionIdRef.current,
      telemetrySessionId: data.piSessionId ?? null,
    });

    if (absentDecision.triggerAbsent || absentDecision.triggerReturn) {
      const isCurrentlyAbsent = absentDecision.triggerAbsent;
      const presenceText = isCurrentlyAbsent ? 'Vắng mặt (Rời ghế làm việc)' : 'Quay lại bàn làm việc';
      const presenceStatus = isCurrentlyAbsent ? 2 : (data.postureStatus >= 0 ? data.postureStatus : 0);
      const presenceTime = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const presenceEvent: TelemetryLog = {
        id: `rec-pres-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        timestamp: new Date().toISOString(),
        timeFormatted: presenceTime,
        dateFormatted,
        dateTimeFormatted: `${dateFormatted} ${presenceTime}`,
        bpm: isCurrentlyAbsent ? 0 : data.bpm,
        spo2: isCurrentlyAbsent ? 0 : data.spo2,
        postureStatus: presenceStatus,
        postureLabel: presenceText,
        trackingActive: !isCurrentlyAbsent,
        hasAlert: false,
        longSittingAlert: false,
        userId: activeUser?.id,
        userEmail: activeUser?.email,
        userName: activeUser?.fullName || activeUser?.username,
        device: activeUser?.device || ''
      };

      setHistory(prev => [presenceEvent, ...prev.slice(0, 299)]);
      if (activeUser) {
        insertTelemetryToSupabase(presenceEvent, activeUser).catch(() => {});
      }

      if (absentDecision.triggerAbsent) {
        if ((canPlayAudio || canPlayVoice) && now - lastAbsentVoiceRef.current > 30000) {
          lastAbsentVoiceRef.current = now;
          setLastAudioEvent('ABSENT_PLAYED');
          setLastAudioReason(absentDecision.reason);
          playUserAbsentAlert({
            playChime: canPlayAudio,
            playVoice: canPlayVoice,
          });
        } else {
          setLastAudioEvent('ABSENT_THROTTLED');
          setLastAudioReason(absentDecision.reason);
        }
      }

      if (absentDecision.triggerReturn) {
        if ((canPlayAudio || canPlayVoice) && now - lastWelcomeBackVoiceRef.current > 30000) {
          lastWelcomeBackVoiceRef.current = now;
          setLastAudioEvent('RETURN_PLAYED');
          setLastAudioReason(absentDecision.reason);
          playWelcomeBackAlert(activeUser?.fullName || activeUser?.username, {
            playChime: canPlayAudio,
            playVoice: canPlayVoice,
          });
        } else {
          setLastAudioEvent('RETURN_THROTTLED');
          setLastAudioReason(absentDecision.reason);
        }
      }
    } else if (absentDecision.nextWasAbsent === null && wasAbsentRef.current !== null) {
      setLastAudioEvent('BASELINE_RESET');
      setLastAudioReason(absentDecision.reason);
    }

    wasAbsentRef.current = absentDecision.nextWasAbsent;

    // Chỉ ghi vào nhật ký lịch sử cục bộ khi ĐÃ XÁC THỰC thành công
    if (!isWaitingFaceAuth && !isCameraError) {
      setHistory(prev => {
        const active = currentUserRef.current;
        const userOnlyPrev = active
          ? prev.filter(l => !l.userId || l.userId === active.id || (l.userEmail && l.userEmail.toLowerCase() === active.email.toLowerCase()))
          : prev;

        if (userOnlyPrev.length > 0) {
          const first = userOnlyPrev[0];
          const sameMetrics =
            first.bpm === newEntry.bpm &&
            first.spo2 === newEntry.spo2 &&
            first.postureStatus === newEntry.postureStatus &&
            Boolean(first.longSittingAlert) === Boolean(newEntry.longSittingAlert);
          const timeDiff = Math.abs(new Date(newEntry.timestamp).getTime() - new Date(first.timestamp).getTime());
          if (sameMetrics && timeDiff < 2000) {
            return userOnlyPrev;
          }
        }
        return [newEntry, ...userOnlyPrev.slice(0, 299)];
      });
    }

    // Đồng bộ presence & live metrics lên users/{uid} được xử lý tập trung tại useEffect state-driven & throttled
    // (loại bỏ ghi trùng lặp trên mỗi packet telemetry để tiết kiệm quota Firestore)

    // === SUPABASE-FIRST STORAGE STRATEGY ===
    const isSimulated = isSimulatingRef.current || data.source?.includes('Giả Lập') || data.source?.includes('Simulated');
    const isStale = Boolean(data.isStale);

    const nowTime = Date.now();
    const timeSinceLastRemote = nowTime - lastFirebaseHistorySaveRef.current;
    const postureChanged = lastPostureStatusRef.current !== -1 && lastPostureStatusRef.current !== data.postureStatus;
    lastPostureStatusRef.current = data.postureStatus;

    const longSittingChanged =
      lastLongSittingAlertRef.current !== null &&
      lastLongSittingAlertRef.current !== effectiveLongSittingAlert;
    lastLongSittingAlertRef.current = effectiveLongSittingAlert;

    const metricsChanged =
      Math.abs(data.bpm - lastSavedMetricsRef.current.bpm) >= 2 ||
      Math.abs(data.spo2 - lastSavedMetricsRef.current.spo2) >= 1;

    const hasValidMetrics = data.bpm > 0 || data.spo2 > 0 || (data.postureStatus !== undefined && data.postureStatus >= 0);

    // 8. Ghi vào Supabase PostgreSQL chỉ khi phiên hợp lệ, Pi online, telemetry tươi & không lỗi
    const stateTransitioned = postureChanged || longSittingChanged;
    const shouldSaveSupabase =
      activeUser &&
      !data.isStopped &&
      !isExplicitlyCleared &&
      !isCameraError &&
      !isWaitingFaceAuth &&
      sessionVerifiedNow &&
      hasValidMetrics &&
      !isStale &&
      packetLiveness.isPiOnline &&
      packetFreshness.isTelemetryFresh &&
      (
        stateTransitioned ||
        (hasAlert && timeSinceLastRemote >= 3000) ||
        metricsChanged ||
        timeSinceLastRemote >= (isSimulated ? 6000 : 5000)
      );

    if (shouldSaveSupabase) {
      lastFirebaseHistorySaveRef.current = nowTime;
      lastSavedMetricsRef.current = { bpm: data.bpm, spo2: data.spo2 };
      insertTelemetryToSupabase(newEntry, activeUser).catch(() => {});
    }
  }, []);

  const isAdminUser = currentUser?.role === 'admin';

  const [isFaceSessionVerified, setIsFaceSessionVerified] = useState<boolean>(() => !isSimulating ? false : true);
  const [faceSessionStatus, setFaceSessionStatus] = useState<string | null>(null);
  isFaceSessionVerifiedRef.current = isFaceSessionVerified;

  // Theo dõi trạng thái phiên xác thực khuôn mặt SFace thời gian thực (Fail-closed khi chưa xác thực hoặc chưa VERIFIED thiết bị)
  useEffect(() => {
    if (!assignedDevice || isSimulating || isQuotaExceeded) {
      const nextVerified = Boolean(isSimulating);
      setIsFaceSessionVerified(nextVerified);
      isFaceSessionVerifiedRef.current = nextVerified;
      setFaceSessionStatus(isSimulating ? 'SIMULATION' : isQuotaExceeded ? 'QUOTA_PAUSED' : null);
      faceSessionIdRef.current = null;
      setPiSessionId(null);
      wasAbsentRef.current = null;
      return;
    }

    setIsFaceSessionVerified(false);
    isFaceSessionVerifiedRef.current = false;
    wasAbsentRef.current = null;

    try {
      const unsub = watchFaceSession(assignedDevice, data => {
        const stopped = isPiStoppedSignal(data as Record<string, any> | null);
        const status = stopped ? 'STOPPED' : String(data?.status || 'WAIT_LOGIN');
        const reason = String(data?.reason || '');
        const rawErr = String(data?.error || '');
        const sessId = stopped ? null : (data?.session_id ?? data?.sessionId ?? data?.assignment_id ?? null);
        const sessUid = data?.uid ? String(data.uid) : null;
        const currentUid = currentUserRef.current?.id || null;
        const uidMatches = !currentUid || !sessUid || sessUid === currentUid;

        faceSessionIdRef.current = sessId ? String(sessId) : null;
        setPiSessionId(faceSessionIdRef.current);
        setFaceSessionStatus(status);
        const isVerified = !stopped && status === 'VERIFIED' && uidMatches;
        setIsFaceSessionVerified(isVerified);
        isFaceSessionVerifiedRef.current = isVerified;

        if (!isVerified) {
          wasAbsentRef.current = null;
          stopVoiceAlert();
        }

        if (stopped) {
          return;
        }

        // KHI ĐÃ XÁC THỰC THÀNH CÔNG: TẮT NGAY LẬP TỨC MỌI CẢNH BÁO AN NINH
        if (isVerified) {
          setUnauthorizedFaceAlert(null);
          return;
        }

        // Phát hiện khi người khác ngồi vào hoặc quét khuôn mặt thất bại / cần xác thực lại
        const progressStr = String(data?.progress || '');
        const isAuthFailed = 
          status === 'VERIFY_FAILED' || 
          status === 'REVERIFY_REQUIRED' ||
          status === 'STRANGER' ||
          status === 'MISMATCH' ||
          status === 'UNVERIFIED' ||
          reason === 'OTHER_USER' || 
          reason === 'MISMATCH' || 
          reason === 'STRANGER' || 
          reason === 'REVERIFY_REQUIRED' ||
          (status !== 'WAIT_LOGIN' && progressStr.includes('0/3')) ||
          rawErr.toUpperCase().includes('VERIFY_FAILED') ||
          rawErr.toUpperCase().includes('KHÔNG KHỚP') ||
          rawErr.toUpperCase().includes('NGƯỜI LẠ') ||
          rawErr.toUpperCase().includes('REVERIFY');

        if (isAuthFailed) {
          const sessionHbMs = extractPiHeartbeatMs(data || {});
          const sessionLiveness = computePiOnlineStatus({
            lastPiTimestampMs: sessionHbMs ?? lastPiHeartbeatMsRef.current,
            timeoutSec: normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec),
            isSimulating: false,
          });
          if (!sessionLiveness.isPiOnline) {
            return;
          }

          const alertMsg = (reason === 'OTHER_USER' || status === 'STRANGER')
            ? 'Phát hiện người khác đang ngồi trước trạm! Khuôn mặt không khớp với chủ tài khoản.'
            : status === 'REVERIFY_REQUIRED'
            ? 'Khuôn mặt trước camera Pi 4 không khớp với mẫu đã lưu. Vui lòng bấm Quét Lại Khuôn Mặt.'
            : 'Quét khuôn mặt không thành công: Khuôn mặt trước Camera Pi 4 không khớp với dữ liệu mẫu của bạn.';

          setUnauthorizedFaceAlert({
            active: true,
            message: alertMsg,
            time: new Date().toLocaleTimeString('vi-VN')
          });

          if (thresholdsRef.current.soundEnabled || thresholdsRef.current.voiceAlertEnabled) {
            playStrangerAlert({
              playChime: thresholdsRef.current.soundEnabled,
              playVoice: thresholdsRef.current.voiceAlertEnabled
            });
          }

          const active = currentUserRef.current;
          if (active) {
            const dateStr = normalizeDateFormatted(new Date());
            const timeStr = new Date().toLocaleTimeString('vi-VN');
            const secLog: TelemetryLog = {
              id: `sec-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
              timestamp: new Date().toISOString(),
              timeFormatted: timeStr,
              dateFormatted: dateStr,
              dateTimeFormatted: `${dateStr} ${timeStr}`,
              bpm: 0,
              spo2: 0,
              postureStatus: -1,
              postureLabel: 'Cảnh báo an ninh: Quét khuôn mặt thất bại / Người lạ',
              trackingActive: false,
              hasAlert: true,
              alertType: 'Khuôn mặt không khớp',
              userId: active.id,
              userEmail: active.email,
              userName: active.fullName,
              device: active.device || ''
            };
            setHistory(prev => [secLog, ...prev.slice(0, 299)]);
            insertTelemetryToSupabase(secLog, active).catch(() => {});
          }
        }
      }, _err => {
        // Keep verification locked safely on Cloud/Quota errors without resetting state into flicker loops
        setIsFaceSessionVerified(false);
        isFaceSessionVerifiedRef.current = false;
      });
      return () => unsub();
    } catch {
      setIsFaceSessionVerified(false);
      isFaceSessionVerifiedRef.current = false;
    }
  }, [assignedDevice, isSimulating, currentUser?.id, isQuotaExceeded]);

  // Theo dõi assignment_id của thiết bị trạm (Dành cho đồng bộ cảnh báo màn hình TFT Pi 4)
  const [currentAssignment, setCurrentAssignment] = useState<{ uid: string; assignment_id: string } | null>(null);

  useEffect(() => {
    if (!assignedDevice || isSimulating || isQuotaExceeded) {
      if (!isQuotaExceeded) {
        setCurrentAssignment(null);
      }
      return;
    }
    const unsub = watchDeviceAssignment(assignedDevice, data => {
      setCurrentAssignment(data);
    }, _err => {
      // Preserve last assignment info safely on Firestore/quota error
    });
    return () => unsub();
  }, [assignedDevice, isSimulating, isQuotaExceeded]);

  // Tính toán mã trạng thái TFT rời rạc (0 | 3 | 4) từ bộ đếm để useEffect không chạy lại mỗi giây
  const tftAlertState = useMemo(() => {
    if (!assignedDevice || !currentUser?.id || !currentAssignment?.assignment_id || isSimulating) {
      return null;
    }
    if (currentAssignment.uid !== currentUser.id) {
      return null;
    }
    if (!isPiOnline || !isTelemetryFresh || !isFaceSessionVerified || telemetry.isStale) {
      return null;
    }
    const isSeated = Boolean(telemetry.trackingActive) && telemetry.postureStatus !== -1 && telemetry.postureStatus !== 2 && telemetry.postureStatus !== 5;
    const isBad = isSeated && (telemetry.postureStatus === 1 || telemetry.postureStatus === 3);
    return calculateTftStatusCode(
      isSeated,
      isBad,
      effectiveContinuousBadSeconds,
      timeStats.continuousSittingSeconds,
      thresholds.incorrectPostureSec,
      thresholds.longSittingSec
    );
  }, [
    assignedDevice,
    currentUser?.id,
    currentAssignment?.assignment_id,
    currentAssignment?.uid,
    isSimulating,
    isPiOnline,
    isTelemetryFresh,
    isFaceSessionVerified,
    telemetry.isStale,
    telemetry.trackingActive,
    telemetry.postureStatus,
    effectiveContinuousBadSeconds,
    timeStats.continuousSittingSeconds,
    thresholds.incorrectPostureSec,
    thresholds.longSittingSec,
  ]);

  // Đồng bộ cảnh báo tư thế thời gian thực Web -> TFT Pi 4 (chỉ ghi khi chuyển trạng thái hoặc giữ heartbeat 10s khi đang có mã 3/4)
  useEffect(() => {
    if (!tftAlertState || !assignedDevice || !currentUser?.id || !currentAssignment?.assignment_id) {
      if (lastSentWebTftStatusRef.current && lastSentWebTftStatusRef.current.status_code !== 0) {
        const prev = lastSentWebTftStatusRef.current;
        const [prevDevice, prevUid, prevAssignmentId] = prev.key.split(':');
        if (prevDevice && prevUid && prevAssignmentId) {
          pushWebTftAlert(prevDevice, {
            uid: prevUid,
            assignment_id: prevAssignmentId,
            status_code: 0,
            base_posture_status: 0,
          }).catch(() => {});
        }
        lastSentWebTftStatusRef.current = null;
      }
      return;
    }

    if (checkIsQuotaExceeded()) return;

    const sessionKey = `${assignedDevice}:${currentUser.id}:${currentAssignment.assignment_id}`;
    const { status_code, base_posture_status } = tftAlertState;
    const prevSent = lastSentWebTftStatusRef.current;

    if (status_code === 0) {
      // Chỉ ghi mã 0 một lần khi vừa thoát khỏi cảnh báo (3 hoặc 4 -> 0); ngồi bình thường liên tục không ghi thêm
      if (prevSent && prevSent.key === sessionKey && prevSent.status_code !== 0) {
        pushWebTftAlert(assignedDevice, {
          uid: currentUser.id,
          assignment_id: currentAssignment.assignment_id,
          status_code: 0,
          base_posture_status,
        }).catch(() => {});
      }
      lastSentWebTftStatusRef.current = { key: sessionKey, status_code: 0 };
      return;
    }

    pushWebTftAlert(assignedDevice, {
      uid: currentUser.id,
      assignment_id: currentAssignment.assignment_id,
      status_code,
      base_posture_status,
    }).catch(() => {});
    lastSentWebTftStatusRef.current = { key: sessionKey, status_code };

    // Heartbeat 10s trong khung TTL 18s của Pi khi đang có cảnh báo (mã 3 hoặc 4)
    const heartbeatTimer = setInterval(() => {
      if (checkIsQuotaExceeded()) return;
      pushWebTftAlert(assignedDevice, {
        uid: currentUser.id,
        assignment_id: currentAssignment.assignment_id,
        status_code,
        base_posture_status,
      }).catch(() => {});
    }, 10000);

    return () => {
      clearInterval(heartbeatTimer);
    };
  }, [
    assignedDevice,
    currentUser?.id,
    currentAssignment?.assignment_id,
    tftAlertState?.status_code,
    tftAlertState?.base_posture_status,
  ]);

  // Xóa cảnh báo TFT khi đổi thiết bị / đổi phiên / unmount
  useEffect(() => {
    return () => {
      const prev = lastSentWebTftStatusRef.current;
      if (prev && prev.status_code !== 0) {
        const [prevDevice, prevUid, prevAssignmentId] = prev.key.split(':');
        if (prevDevice && prevUid && prevAssignmentId) {
          pushWebTftAlert(prevDevice, {
            uid: prevUid,
            assignment_id: prevAssignmentId,
            status_code: 0,
            base_posture_status: 0,
          }).catch(() => {});
        }
        lastSentWebTftStatusRef.current = null;
      }
    };
  }, [assignedDevice, currentUser?.id, currentAssignment?.assignment_id]);

  // Đồng bộ thời gian thực hồ sơ currentUser (tuân thủ Ownership & cache/pendingWrite/error guards)
  // Deps chỉ phụ thuộc UID / config nguyên thủy / quota — TUYỆT ĐỐI KHÔNG phụ thuộc device/deviceId để tránh teardown/re-init vòng lặp.
  useEffect(() => {
    const uid = currentUser?.id;
    if (!uid) {
      setAssignmentVerificationState('UNASSIGNED');
      return;
    }
    if (!firebaseConfig.autoConnect || isQuotaExceeded) {
      if (isQuotaExceeded) {
        setAssignmentVerificationState(prev => (prev === 'UNASSIGNED' ? 'UNASSIGNED' : 'UNVERIFIED_ERROR'));
      }
      return;
    }

    let cancelled = false;
    setAssignmentVerificationState(prev => {
      const hasKnown = Boolean((currentUserRef.current?.deviceId || currentUserRef.current?.device || '').trim());
      return hasKnown ? (prev === 'VERIFIED' ? 'VERIFIED' : 'CHECKING') : 'CHECKING';
    });

    try {
      const cfg = firebaseConfigRef.current;
      const app = initializeFirebaseApp(cfg);
      const db = getAppFirestore(app, cfg);
      const userRef = doc(db, 'users', uid);
      trackListenerInit('users');
      let tornDown = false;

      const unsub = onSnapshot(
        userRef,
        { includeMetadataChanges: true },
        async (snap) => {
          if (cancelled) return;
          const hasPendingWrites = Boolean(snap.metadata?.hasPendingWrites);
          const fromCache = Boolean(snap.metadata?.fromCache);
          const snapExists = snap.exists();
          const snapData = snapExists ? (snap.data() as Record<string, any>) : null;
          const prevUser = currentUserRef.current;

          const cachedAuth =
            authoritativeCheckCacheRef.current && authoritativeCheckCacheRef.current.uid === uid &&
            Date.now() - authoritativeCheckCacheRef.current.checkedAtMs < 5000
              ? authoritativeCheckCacheRef.current.record
              : null;

          let result = reconcileUserProfileSnapshot({
            prevUser,
            authUid: uid,
            snapshotExists: snapExists,
            snapshotData: snapData,
            hasPendingWrites,
            fromCache,
            authoritativeAssignment: cachedAuth,
            quotaExceeded: checkIsQuotaExceeded(),
          });

          if (result.shouldVerifyAuthoritativeDevice) {
            const targetDevice = result.shouldVerifyAuthoritativeDevice;
            if (checkIsQuotaExceeded()) {
              result = reconcileUserProfileSnapshot({
                prevUser,
                authUid: uid,
                snapshotExists: snapExists,
                snapshotData: snapData,
                hasPendingWrites,
                fromCache,
                quotaExceeded: true,
              });
            } else {
              try {
                trackFirestoreOp('assignment', 'getDoc');
                const assignSnap = await getDoc(doc(db, 'devices', targetDevice, 'assignment', 'current'));
                if (cancelled) return;
                const assignData = assignSnap.exists() ? assignSnap.data() : null;
                const authRecord: AuthoritativeAssignmentRecord = {
                  deviceId: targetDevice,
                  uid: assignData?.uid ? String(assignData.uid) : null,
                  assignmentId: assignData?.assignment_id ? String(assignData.assignment_id) : null,
                  exists: assignSnap.exists(),
                  fromCache: Boolean(assignSnap.metadata?.fromCache),
                };
                authoritativeCheckCacheRef.current = {
                  uid,
                  deviceId: targetDevice,
                  record: authRecord,
                  checkedAtMs: Date.now(),
                };
                result = reconcileUserProfileSnapshot({
                  prevUser,
                  authUid: uid,
                  snapshotExists: snapExists,
                  snapshotData: snapData,
                  hasPendingWrites,
                  fromCache,
                  authoritativeAssignment: authRecord,
                  quotaExceeded: checkIsQuotaExceeded(),
                });
              } catch (err) {
                markQuotaExceeded(err, 'assignment');
                result = reconcileUserProfileSnapshot({
                  prevUser,
                  authUid: uid,
                  snapshotExists: snapExists,
                  snapshotData: snapData,
                  hasPendingWrites,
                  fromCache,
                  quotaExceeded: checkIsQuotaExceeded(),
                  readError: err,
                });
              }
            }
          }

          if (cancelled) return;

          recordAssignmentTransition({
            beforeDevice: result.beforeDevice,
            beforeDeviceId: result.beforeDeviceId,
            afterDevice: result.afterDevice,
            afterDeviceId: result.afterDeviceId,
            source: result.source,
            hasPendingWrites,
            fromCache,
            verificationState: result.verificationState,
            reason: result.transitionReason,
          });

          setAssignmentVerificationState(result.verificationState);

          if (result.changedUserState && result.nextUser) {
            saveCurrentUserLocal(result.nextUser);
            trackSetCurrentUser();
            setCurrentUser(result.nextUser);
          }
        },
        (err) => {
          if (cancelled) return;
          markQuotaExceeded(err, 'users');
          const prevUser = currentUserRef.current;
          const prevDev = (prevUser?.device || '').trim();
          const prevDevId = (prevUser?.deviceId || '').trim();
          recordAssignmentTransition({
            beforeDevice: prevDev,
            beforeDeviceId: prevDevId,
            afterDevice: prevDev,
            afterDeviceId: prevDevId,
            source: 'QUOTA_GUARD',
            hasPendingWrites: false,
            fromCache: false,
            verificationState: 'UNVERIFIED_ERROR',
            reason: 'USER_LISTENER_ERROR_PRESERVE_ASSIGNMENT',
          });
          setAssignmentVerificationState('UNVERIFIED_ERROR');
        }
      );

      return () => {
        cancelled = true;
        if (!tornDown) {
          tornDown = true;
          trackListenerTeardown('users');
        }
        unsub();
      };
    } catch (e) {
      markQuotaExceeded(e, 'users');
      setAssignmentVerificationState('UNVERIFIED_ERROR');
    }
  }, [currentUser?.id, firebaseConfig.autoConnect, firebaseConfig.projectId, isQuotaExceeded]);

  // Heartbeat duy nhất chu kỳ 30s duy trì trạng thái Trực Tuyến (Presence leader-locked & KHÔNG BAO GIỜ ghi device/deviceId/role)
  useEffect(() => {
    const uid = currentUser?.id;
    if (!uid || !firebaseConfig.autoConnect || isQuotaExceeded) return;

    const HEARTBEAT_INTERVAL_MS = 30000;
    const PRESENCE_COOLDOWN_MS = 25000;

    const pushPresence = (online: boolean, force = false) => {
      const activeUser = currentUserRef.current;
      if (!activeUser?.id || checkIsQuotaExceeded()) return;
      const now = Date.now();
      if (online && !force && now - lastUserPresenceWriteAtRef.current < PRESENCE_COOLDOWN_MS) {
        return;
      }
      lastUserPresenceWriteAtRef.current = now;
      updateUserRealtimePresence(firebaseConfigRef.current, activeUser.id, {
        isOnline: online,
        lastActive: new Date().toISOString(),
        currentPresence: online ? 'Present' : 'Away',
      }, {
        tabId: tabIdRef.current,
        force,
        minIntervalMs: PRESENCE_COOLDOWN_MS,
      }).catch(() => {});
    };

    pushPresence(true);

    let bgWorker: Worker | null = null;
    let workerUrl: string | null = null;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;

    try {
      const workerBlob = new Blob([
        `setInterval(function() { postMessage('heartbeat'); }, ${HEARTBEAT_INTERVAL_MS});`
      ], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(workerBlob);
      bgWorker = new Worker(workerUrl);
      bgWorker.onmessage = () => {
        pushPresence(true);
      };
    } catch {
      fallbackTimer = setInterval(() => {
        pushPresence(true);
      }, HEARTBEAT_INTERVAL_MS);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        pushPresence(true);
      }
    };

    const onFocus = () => {
      pushPresence(true);
    };

    const onUnload = () => {
      pushPresence(false, true);
      releasePresenceLeaderLock(uid, tabIdRef.current);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);

    return () => {
      if (bgWorker) bgWorker.terminate();
      if (workerUrl) URL.revokeObjectURL(workerUrl);
      if (fallbackTimer) clearInterval(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
      releasePresenceLeaderLock(uid, tabIdRef.current);
    };
  }, [
    currentUser?.id,
    firebaseConfig.autoConnect,
    firebaseConfig.projectId,
    firebaseConfig.useRealtimeDb,
    firebaseConfig.databaseURL,
    isQuotaExceeded,
  ]);

  // Luồng Realtime Dashboard:
  // 1. Kiểm tra currentUser.device:
  //   + Nếu có gán node (VD: pi4_node_1): Gọi onSnapshot lắng nghe đúng devices/${currentUser.device} để cập nhật nhịp tim, SpO2, tư thế lên màn hình.
  //   + Nếu không gán (rỗng): Đưa số liệu về -- và hiển thị thông báo "Tài khoản chưa được gán thiết bị".
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let checkingFallbackTimer: number | null = null;
    const prevScope = prevTelemetrySubScopeRef.current;
    const scopeChanged =
      !prevScope || prevScope.device !== assignedDevice || prevScope.isSim !== isSimulating;
    prevTelemetrySubScopeRef.current = { device: assignedDevice, isSim: isSimulating };

    if (scopeChanged) {
      lastProcessedPacketTimestampRef.current = '';
      wasAbsentRef.current = null;
      stopVoiceAlert();
      if (!isSimulating) {
        lastPiHeartbeatMsRef.current = null;
        lastTelemetryPacketMsRef.current = null;
        setLastPiHeartbeatMs(null);
        setLastTelemetryPacketMs(null);
        setIsPiStopped(false);
        isPiStoppedRef.current = false;
        setHeartbeatResetCount(c => c + 1);
        setLastHeartbeatResetReason(
          !prevScope ? 'INITIAL_SCOPE' : prevScope.device !== assignedDevice ? 'DEVICE_CHANGED' : 'MODE_CHANGED'
        );
      }
    }

    if (isQuotaExceeded && !isSimulating) {
      setDeviceConnectionStatus('UNREACHABLE');
      setIsConnected(false);
      return;
    }

    if (!assignedDevice && !isSimulating) {
      const isPendingVerify =
        Boolean(rawUserDevice) &&
        (assignmentVerificationState === 'CHECKING' || assignmentVerificationState === 'UNVERIFIED_CACHE');
      const isReadErr = Boolean(rawUserDevice) && assignmentVerificationState === 'UNVERIFIED_ERROR';
      setDeviceConnectionStatus(isPendingVerify ? 'CHECKING' : isReadErr ? 'UNREACHABLE' : 'OFFLINE');
      setTelemetry({
        bpm: 0,
        spo2: 0,
        postureStatus: -1,
        postureLabel: isPendingVerify
          ? 'Đang xác minh thiết bị từ máy chủ...'
          : isReadErr
          ? 'Lỗi đọc máy chủ — Tạm khóa giám sát'
          : 'Tài khoản chưa được gán thiết bị',
        trackingActive: false,
        inZone: false,
        timestamp: '',
        piHeartbeatAt: null,
        piTimestampValid: false,
        isStale: true,
        source: isPendingVerify ? 'Đang xác minh...' : isReadErr ? 'Lỗi đồng bộ Cloud' : 'Chưa gán thiết bị',
        confidence: 0,
      });
      setHasReceivedData(false);
      setIsConnected(false);
      setLastUpdate(null);
      return;
    }

    const activeFbConfig = firebaseConfigRef.current;
    if (activeFbConfig.autoConnect && !isSimulating) {
      setDeviceConnectionStatus('CHECKING');
      setListenerInitCount(c => c + 1);
      setListenerInitTimeMs(Date.now());

      checkingFallbackTimer = window.setTimeout(() => {
        if (deviceConnectionStatusRef.current === 'CHECKING' && !isPiOnlineRef.current) {
          setDeviceConnectionStatus('OFFLINE');
        }
      }, 10000);

      const effectiveConfig = {
        ...activeFbConfig,
        collectionName: 'devices',
        documentId: assignedDevice,
      };

      unsubscribe = subscribeToFirebaseTelemetry(
        effectiveConfig,
        data => {
          handleIncomingTelemetry(data);
        },
        err => {
          markQuotaExceeded(err, 'devices');
          console.warn('Firebase sync warning (fallback to active state):', err);
          setIsConnected(false);
          setDeviceConnectionStatus('UNREACHABLE');
        },
        assignedDevice,
        event => {
          setIsConnected(true);
          if (event.sessionId !== undefined) {
            setPiSessionId(event.sessionId ?? null);
          }

          if (event.isStopped) {
            setIsPiStopped(true);
            isPiStoppedRef.current = true;
            lastPiHeartbeatMsRef.current = null;
            lastTelemetryPacketMsRef.current = null;
            setLastPiHeartbeatMs(null);
            setLastTelemetryPacketMs(null);
            setHeartbeatResetCount(c => c + 1);
            setLastHeartbeatResetReason('SESSION_OR_DOC_STOPPED');
            wasAbsentRef.current = null;
            stopVoiceAlert();
            setLastAudioEvent('BLOCKED');
            setLastAudioReason('PI_STOPPED');
            setDeviceConnectionStatus('OFFLINE');
            return;
          }

          const nowCheckMs = Date.now();
          const currentTimeoutSec = normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec);

          if (event.heartbeatAtMs !== null) {
            const nextHb = Math.max(event.heartbeatAtMs, lastPiHeartbeatMsRef.current ?? 0);
            lastPiHeartbeatMsRef.current = nextHb;
            setLastPiHeartbeatMs(nextHb);

            const hbLiveness = computePiOnlineStatus({
              lastPiTimestampMs: nextHb,
              nowMs: nowCheckMs,
              timeoutSec: currentTimeoutSec,
              isSimulating: false,
            });
            if (hbLiveness.isPiOnline) {
              setIsPiStopped(false);
              isPiStoppedRef.current = false;
              setDeviceConnectionStatus('ONLINE');
            } else {
              setDeviceConnectionStatus('OFFLINE');
            }
          } else if (deviceConnectionStatusRef.current === 'CHECKING') {
            setDeviceConnectionStatus('OFFLINE');
          }

          if (
            event.telemetryTimestampMs !== undefined &&
            event.telemetryTimestampMs !== null &&
            (event.sessionStatus === 'VERIFIED' || !event.sessionStatus)
          ) {
            const nextTel = Math.max(event.telemetryTimestampMs, lastTelemetryPacketMsRef.current ?? 0);
            lastTelemetryPacketMsRef.current = nextTel;
            setLastTelemetryPacketMs(nextTel);
          }
        },
        normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec)
      );
    } else if (isSimulating) {
      setDeviceConnectionStatus('ONLINE');
      setIsPiStopped(false);
      isPiStoppedRef.current = false;
    }

    return () => {
      if (checkingFallbackTimer !== null) window.clearTimeout(checkingFallbackTimer);
      if (unsubscribe) {
        unsubscribe();
        setListenerTeardownCount(c => c + 1);
      }
    };
  }, [
    assignedDevice,
    rawUserDevice,
    assignmentVerificationState,
    isSimulating,
    isQuotaExceeded,
    firebaseConfig.autoConnect,
    firebaseConfig.projectId,
    firebaseConfig.collectionName,
    firebaseConfig.useRealtimeDb,
    firebaseConfig.databaseURL,
    firebaseConfig.firestoreDatabaseId,
  ]);

  // Kiểm tra định kỳ heartbeat Pi 4 (150s), độ tươi telemetry (15s) & chuyển ngày 00:00 Asia/Ho_Chi_Minh
  // Chạy ngay khi tab active lại (visibilitychange / focus) để đóng băng tức thì sau sleep/background
  useEffect(() => {
    if (isSimulating) return;

    const tickLivenessAndRollover = () => {
      const nowMs = Date.now();
      setNowHeartbeatCheckMs(nowMs);

      const nextDateKey = getVietnamDateKey(nowMs);
      if (nextDateKey !== currentVietnamDateKeyRef.current) {
        currentVietnamDateKeyRef.current = nextDateKey;
        setCurrentVietnamDateKey(nextDateKey);
        setHasTodayPiData(false);
        setWaitingForTodayData(true);
        lastPiTimeRef.current = null;
        setTimeStats(prev => {
          const rolled = applyMidnightRolloverToTimeStats(prev);
          const uid = currentUserRef.current?.id;
          const dev = (currentUserRef.current?.deviceId || currentUserRef.current?.device || '').trim();
          if (uid && dev && !piTimeSourceReadyRef.current) {
            saveSameDayFallbackStats(uid, dev, nextDateKey, rolled, webLongSittingAlertRef.current, nowMs);
          }
          return rolled;
        });
      }

      const timeoutSec = normalizePiOfflineTimeoutSec(thresholdsRef.current.piOfflineTimeoutSec);
      const freshnessSec = normalizeTelemetryFreshnessSec(thresholdsRef.current.telemetryFreshnessSec);
      const liveness = computePiOnlineStatus({
        lastPiTimestampMs: lastPiHeartbeatMsRef.current,
        nowMs,
        timeoutSec,
        isSimulating: false,
      });
      const freshness = computeTelemetryFreshness({
        lastTelemetryMs: lastTelemetryPacketMsRef.current,
        nowMs,
        freshnessSec,
        isSimulating: false,
      });

      if (!liveness.isPiOnline || isPiStoppedRef.current) {
        if (deviceConnectionStatusRef.current === 'ONLINE') {
          setDeviceConnectionStatus('OFFLINE');
        }
        wasAbsentRef.current = null;
        stopVoiceAlert();
      } else if (!freshness.isTelemetryFresh) {
        wasAbsentRef.current = null;
      }

      if (!liveness.isPiOnline || !freshness.isTelemetryFresh || isPiStoppedRef.current) {
        setTelemetry(prev => {
          if (!prev.source || prev.source === 'Chờ Raspberry Pi 4...' || prev.source === 'Chưa gán thiết bị') {
            return prev;
          }
          const ageSec = liveness.ageSeconds ?? freshness.ageSeconds ?? prev.packetAgeSeconds;
          if (prev.isStale && prev.packetAgeSeconds === ageSec) {
            return prev;
          }
          return { ...prev, isStale: true, packetAgeSeconds: ageSec };
        });
      }
    };

    const handleVisibilityOrFocus = () => {
      tickLivenessAndRollover();
    };

    tickLivenessAndRollover();
    const timer = window.setInterval(tickLivenessAndRollover, 5000);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [isSimulating]);

  // Subscribe to Supabase Realtime Telemetry (WebSocket / postgres_changes)
  useEffect(() => {
    if (isSimulating) return;

    const unsubSupabase = subscribeToSupabaseRealtime(
      undefined, // Không nạp audit log làm dữ liệu cảm biến live để tránh lỗi tự nhảy số
      (newLog) => {
        if (!currentUser) return;
        const isEmployee = currentUser.role === 'employee';
        const matchesUser = (newLog.userId && newLog.userId === currentUser.id) ||
          (newLog.userEmail && currentUser.email && newLog.userEmail.toLowerCase() === currentUser.email.toLowerCase());

        // Cả Admin và Nhân viên tại tab Nhật Ký đều chỉ nhận bản ghi của chính tài khoản mình
        // Muốn xem người khác thì vào mục Danh Mục Quản Trị
        if (matchesUser) {
          setHistory(prev => {
            if (prev.some(l => l.id === newLog.id || (l.id && l.id === newLog.id))) return prev;
            return [newLog, ...prev.filter(l => l.id !== newLog.id).slice(0, 299)];
          });
        }
      },
      currentUser?.id,
      currentUser?.email,
      (deletedId) => {
        // Khi một bản ghi bị xóa trên Supabase Table Editor -> xóa ngay tức thì trên Web!
        setHistory(prev => {
          const updated = prev.filter(l => l.id !== deletedId);
          if (currentUser?.id) {
            try {
              localStorage.setItem(`theodoisk_history_${currentUser.id}`, JSON.stringify(updated));
            } catch {}
          }
          return updated;
        });
      }
    );

    return () => {
      unsubSupabase();
    };
  }, [isSimulating, currentUser?.id, currentUser?.email]);

  // Fetch lịch sử từ Supabase PostgreSQL khi đăng nhập / khi user thay đổi
  // Supabase PostgreSQL là nguồn dữ liệu chuẩn duy nhất (Single Source of Truth)
  useEffect(() => {
    if (!currentUser) return;

    setIsSyncingHistory(true);
    const curId = currentUser.id;
    const curEmail = (currentUser.email || '').toLowerCase().trim();

    fetchSupabaseHistory('all', curId, currentUser.email)
      .then(result => {
        if (result.error) {
          console.warn('[Supabase] Lỗi tải lịch sử:', result.error);
          return;
        }
        if (result.data) {
          // Lấy đúng danh sách bản ghi từ Supabase PostgreSQL
          const userOnly = result.data.filter(l =>
            !curId || !l.userId || l.userId === curId ||
            (l.userEmail && l.userEmail.toLowerCase() === curEmail)
          );

          setHistory(userOnly);
          syncHistoricalLogs(userOnly);

          try {
            if (userOnly.length > 0) {
              localStorage.setItem(`theodoisk_history_${curId}`, JSON.stringify(userOnly));
            } else {
              localStorage.removeItem(`theodoisk_history_${curId}`);
            }
          } catch {}
        }
      })
      .finally(() => {
        setIsSyncingHistory(false);
      });
  }, [currentUser?.id]);

  // Second timer loop for periodic biometric reminder + Simulation / Guarded Web Fallback activity timers
  useEffect(() => {
    const timer = setInterval(() => {
      const nowMs = Date.now();
      const curTelemetry = telemetryRef.current;
      const curThresh = thresholdsRef.current;
      const bioReminderSec = Number(curThresh.biometricReminderSec ?? 1800);

      // Re-evaluate freshness inline so a suddenly stopped Pi freezes within 1 second
      const freshnessSec = normalizeTelemetryFreshnessSec(curThresh.telemetryFreshnessSec);
      const timeoutSec = normalizePiOfflineTimeoutSec(curThresh.piOfflineTimeoutSec);
      const livePiOnline = isSimulatingRef.current
        ? true
        : computePiOnlineStatus({
            lastPiTimestampMs: lastPiHeartbeatMsRef.current,
            nowMs,
            timeoutSec,
            isSimulating: false,
          }).isPiOnline;
      const liveTelemetryFresh = isSimulatingRef.current
        ? true
        : computeTelemetryFreshness({
            lastTelemetryMs: lastTelemetryPacketMsRef.current,
            nowMs,
            freshnessSec,
            isSimulating: false,
          }).isTelemetryFresh;

      const labelLower = String(curTelemetry.postureLabel || '').toLowerCase();
      const isFaceAuthWaitLabel =
        labelLower.includes('xác thực') ||
        labelLower.includes('xac thuc') ||
        labelLower.includes('verified') ||
        labelLower.includes('đang xác nhận') ||
        labelLower.includes('chờ');
      const isCameraError =
        Boolean(
          curTelemetry.postureLabel &&
            (labelLower.includes('lỗi') ||
              labelLower.includes('error') ||
              labelLower.includes('mất camera') ||
              labelLower.includes('ngắt kết nối'))
        ) ||
        (curTelemetry.postureStatus === -1 &&
          !curTelemetry.trackingActive &&
          !isFaceAuthWaitLabel &&
          curTelemetry.postureLabel !== 'Chưa có dữ liệu' &&
          !curTelemetry.source?.includes('Đã xóa'));

      const canMonitorLive =
        isSimulatingRef.current ||
        (livePiOnline && liveTelemetryFresh && isFaceSessionVerifiedRef.current && !curTelemetry.isStale && !isCameraError);

      const isWorkingActive =
        canMonitorLive &&
        curTelemetry.trackingActive &&
        curTelemetry.postureStatus !== -1 &&
        curTelemetry.postureStatus !== 2;
      const isHoldingFinger = Boolean(curTelemetry.bpm > 0 || curTelemetry.spo2 > 0);

      if (bioReminderSec > 0 && isWorkingActive && !isHoldingFinger) {
        const elapsedSinceMeasure = nowMs - lastBiometricMeasureAtRef.current;
        const elapsedSinceReminder = nowMs - lastBiometricReminderRef.current;
        if (elapsedSinceMeasure >= bioReminderSec * 1000 && elapsedSinceReminder >= bioReminderSec * 1000) {
          lastBiometricReminderRef.current = nowMs;
          if (curThresh.soundEnabled || curThresh.voiceAlertEnabled) {
            playBiometricReminderAlert({
              playChime: curThresh.soundEnabled,
              playVoice: curThresh.voiceAlertEnabled,
            });
          }
          if (curThresh.browserNotificationEnabled) {
            notificationManager.sendNotification({
              title: '💓 Đến giờ đo nhịp tim & SpO₂',
              body: 'Hãy đặt ngón tay lên cảm biến MAX30102 để kiểm tra chỉ số sinh trắc học định kỳ.',
              tag: 'biometric-reminder',
            });
          }
        }
      }

      // If Pi's office_health_time/{uid} is authoritative for this user/day, NEVER self-increment on Web
      // (and if Pi stops updating office_health_time/{uid}, stay paused at last Pi values).
      if (!isSimulatingRef.current && piTimeSourceReadyRef.current) {
        return;
      }

      const activeUid = currentUserRef.current?.id || '';
      const activeDevice = (currentUserRef.current?.deviceId || currentUserRef.current?.device || '').trim();
      if (!isSimulatingRef.current) {
        if (!activeUid || !activeDevice) return;
        const isLeader = tryAcquireFallbackTickLock(activeUid, activeDevice, tabIdRef.current, nowMs);
        if (!isLeader) return;
      }

      const currentLongSitting = isSimulatingRef.current
        ? simLongSittingAlertRef.current
        : webLongSittingAlertRef.current;

      const stepResult = advanceActivityTimeStats(timeStatsRef.current, curTelemetry, curThresh, {
        isSimulating: isSimulatingRef.current,
        isPiOnline: livePiOnline,
        isTelemetryFresh: liveTelemetryFresh,
        isFaceVerified: isFaceSessionVerifiedRef.current,
        isCameraError,
        piCounterAuthoritativeActive: !isSimulatingRef.current && piTimeSourceReadyRef.current,
        currentLongSittingAlert: currentLongSitting,
        nowMs,
      });

      if (!stepResult.didAdvance) {
        return;
      }

      timeStatsRef.current = stepResult.nextStats;
      setTimeStats(stepResult.nextStats);
      setLastTimerTickMs(nowMs);
      setHasTodayPiData(true);
      setWaitingForTodayData(false);

      const targetStandingSec = curThresh.standingTargetSec || 300;
      const targetStandingMin = Math.max(1, Math.round(targetStandingSec / 60));

      let nextLongSitting = currentLongSitting;
      if (stepResult.shouldSetLongSittingAlert) {
        nextLongSitting = true;
        if (isSimulatingRef.current) {
          simLongSittingAlertRef.current = true;
          setSimLongSittingAlert(true);
        } else {
          webLongSittingAlertRef.current = true;
          setWebLongSittingAlert(true);
        }
      } else if (stepResult.shouldClearLongSittingAlert) {
        nextLongSitting = false;
        if (isSimulatingRef.current) {
          simLongSittingAlertRef.current = false;
          setSimLongSittingAlert(false);
        } else {
          webLongSittingAlertRef.current = false;
          setWebLongSittingAlert(false);
        }
      }

      if (stepResult.reachedBadPostureThreshold && (curThresh.soundEnabled || curThresh.voiceAlertEnabled)) {
        playErgonomicVoiceAlert('long_incorrect', {
          playChime: curThresh.soundEnabled,
          playVoice: curThresh.voiceAlertEnabled,
        });
      } else if (
        stepResult.reachedLongSittingThreshold &&
        (curThresh.soundEnabled || curThresh.voiceAlertEnabled)
      ) {
        playErgonomicVoiceAlert('long_sitting', {
          playChime: curThresh.soundEnabled,
          playVoice: curThresh.voiceAlertEnabled,
        });
        if (curThresh.browserNotificationEnabled) {
          notificationManager.sendNotification({
            title: '⏰ Hãy đứng dậy làm việc!',
            body: `Bạn đã ngồi liên tục ${Math.floor(curThresh.longSittingSec / 60)} phút. Khuyến nghị đứng dậy làm việc trong ${targetStandingMin} phút nhé!`,
            tag: 'sit_to_stand_alert',
            requireInteraction: true,
          });
        }
      } else if (
        stepResult.reachedStandingGoalThreshold &&
        (curThresh.soundEnabled || curThresh.voiceAlertEnabled)
      ) {
        playErgonomicVoiceAlert('standing_goal_reached', {
          playChime: curThresh.soundEnabled,
          playVoice: curThresh.voiceAlertEnabled,
        });
        if (curThresh.browserNotificationEnabled) {
          notificationManager.sendNotification({
            title: '🎉 Hoàn thành mục tiêu đứng!',
            body: `Bạn đã đứng đủ ${targetStandingMin} phút. Cột sống đã được giải phóng áp lực, bạn có thể ngồi xuống tiếp tục làm việc!`,
            tag: 'standing_goal_reached',
          });
        }
      }

      if (!isSimulatingRef.current && activeUid && activeDevice) {
        saveSameDayFallbackStats(
          activeUid,
          activeDevice,
          currentVietnamDateKeyRef.current,
          stepResult.nextStats,
          nextLongSitting,
          nowMs
        );
      }
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  // Simulation mode (generates realistic Raspberry Pi 4 sensor fluctuations)
  useEffect(() => {
    if (!isSimulating) {
      simLongSittingAlertRef.current = false;
      setSimLongSittingAlert(false);
      setTelemetry(prev => {
        if (prev.source?.includes('Giả Lập') || prev.source?.includes('Simulated')) {
          setHasReceivedData(false);
          setLastUpdate(null);
          setTimeStats({ ...EMPTY_TIME_STATS });
          return {
            bpm: 0,
            spo2: 0,
            postureStatus: -1,
            postureLabel: 'Chưa có dữ liệu',
            trackingActive: false,
            inZone: false,
            timestamp: '',
            piHeartbeatAt: null,
            piTimestampValid: false,
            isStale: true,
            source: 'Chờ Raspberry Pi 4...',
            confidence: 0,
          };
        }
        return prev;
      });
      return;
    }

    setIsConnected(true);
    let step = 0;

    // Immediately emit initial sample so user doesn't wait 2 seconds for feedback
    const initialSim = generateSimulatedTelemetry(0, simPostureMode);
    handleIncomingTelemetry({
      ...initialSim,
      timestamp: new Date().toISOString(),
    });

    const simInterval = setInterval(() => {
      step++;
      const simData = generateSimulatedTelemetry(step, simPostureMode);
      handleIncomingTelemetry({
        ...simData,
        timestamp: new Date().toISOString(),
      });
    }, 2000);

    return () => clearInterval(simInterval);
  }, [isSimulating, simPostureMode, handleIncomingTelemetry]);

  // Synchronize presence and live metrics to Firestore user account (single source, event-driven, NEVER writes device/deviceId)
  useEffect(() => {
    const uid = currentUser?.id;
    if (!uid || !firebaseConfig.autoConnect || isQuotaExceeded || checkIsQuotaExceeded()) return;

    const isTelemetryStale = Boolean(telemetry.isStale) || (!isSimulating && !isPiOnline);
    const presenceLabelLower = String(telemetry.postureLabel || '').toLowerCase();
    const isPresenceFaceWait =
      presenceLabelLower.includes('xác thực') ||
      presenceLabelLower.includes('xac thuc') ||
      presenceLabelLower.includes('verified') ||
      presenceLabelLower.includes('đang xác nhận') ||
      presenceLabelLower.includes('chờ');

    const isCameraError =
      Boolean(
        telemetry.postureLabel &&
          (presenceLabelLower.includes('lỗi') ||
            presenceLabelLower.includes('error') ||
            presenceLabelLower.includes('mất camera') ||
            presenceLabelLower.includes('ngắt kết nối'))
      ) ||
      (telemetry.postureStatus === -1 &&
        !telemetry.trackingActive &&
        !isPresenceFaceWait &&
        telemetry.postureLabel !== 'Chưa có dữ liệu');

    const isVerifying = !isCameraError && telemetry.postureStatus === -1 &&
      Boolean(isPresenceFaceWait || telemetry.trackingActive);

    const hasLiveSignal = !isTelemetryStale && Boolean(
      telemetry && (
        telemetry.postureStatus >= 0 ||
        telemetry.bpm > 0 ||
        telemetry.spo2 > 0 ||
        (telemetry.inZone && telemetry.trackingActive) ||
        isCameraError
      )
    );

    const isOutOfZone = !isCameraError && (telemetry.inZone === false || telemetry.trackingActive === false);
    const isAbsent = hasLiveSignal && !isCameraError && (telemetry.postureStatus === 2 || isOutOfZone);
    const isStanding = hasLiveSignal && !isAbsent && !isCameraError &&
      (telemetry.postureStatus === 5 || Boolean(telemetry.postureLabel?.toLowerCase().includes('đứng')));
    const isBad = hasLiveSignal && !isAbsent && !isStanding && !isCameraError &&
      (telemetry.postureStatus === 1 || telemetry.postureStatus === 3);

    const presence: 'Present' | 'Away' = 'Present';
    const posture: 'correct' | 'incorrect' | 'absent' | 'waiting' | 'standing' = isTelemetryStale
      ? 'waiting'
      : isCameraError
      ? 'waiting'
      : !hasLiveSignal
      ? 'waiting'
      : isVerifying
      ? 'waiting'
      : isStanding
      ? 'standing'
      : isAbsent
      ? 'absent'
      : isBad
      ? 'incorrect'
      : 'correct';
    const postureText = isTelemetryStale
      ? '– Thiết bị Offline'
      : isCameraError
      ? '⚠️ Lỗi Camera'
      : !hasLiveSignal
      ? '– Chờ kết nối'
      : isVerifying
      ? '– Đang xác nhận'
      : isStanding
      ? '↑ Đứng'
      : isAbsent
      ? '– Ngoài vùng'
      : isBad
      ? '⚠ Sai'
      : '✓ Đúng';

    const effectiveBpm = (!hasLiveSignal || isAbsent || isTelemetryStale) ? 0 : Math.round(telemetry.bpm || 0);
    const effectiveSpo2 = (!hasLiveSignal || isAbsent || isTelemetryStale) ? 0 : Number((telemetry.spo2 || 0).toFixed(1));
    const hasVitalAlert = effectiveBpm > 0 && (effectiveBpm < thresholds.hrMin || effectiveBpm > thresholds.hrMax);
    const hasLongSitting = hasLiveSignal && !isAbsent && !isVerifying && Boolean(effectiveTelemetry.longSittingAlert);
    const hasAlert = hasLiveSignal && !isAbsent && (isBad || hasVitalAlert || hasLongSitting);

    const stateSignature = [
      uid,
      presence,
      posture,
      telemetry.postureStatus,
      isTelemetryStale ? 'stale' : 'fresh',
      isSimulating ? 'sim' : 'live',
      hasAlert ? 'alert' : 'ok',
      hasLongSitting ? 'ls1' : 'ls0',
      effectiveBpm > 0 ? 'hr1' : 'hr0',
      effectiveSpo2 > 0 ? 'sp1' : 'sp0',
    ].join('|');

    const now = Date.now();
    const isStateChanged = lastUserPresenceSignatureRef.current !== stateSignature;
    const prevVitals = lastUserPresenceVitalsRef.current;
    const vitalsChanged = !isTelemetryStale && (
      Math.abs(effectiveBpm - prevVitals.bpm) >= 3 ||
      Math.abs(effectiveSpo2 - prevVitals.spo2) >= 1
    );
    const isIntervalElapsed = (now - lastUserPresenceWriteAtRef.current) >= 30000;

    if (!isStateChanged && !vitalsChanged && !isIntervalElapsed) {
      return;
    }

    lastUserPresenceSignatureRef.current = stateSignature;
    lastUserPresenceVitalsRef.current = { bpm: effectiveBpm, spo2: effectiveSpo2 };
    lastUserPresenceWriteAtRef.current = now;

    const alertReasons: string[] = [];
    if (hasLiveSignal && !isAbsent && isBad) {
      alertReasons.push(telemetry.postureWarning || 'Cột sống đang bị gù hoặc cúi cổ');
    }
    if (hasLongSitting) {
      alertReasons.push(isStanding ? 'Đang trong chu kỳ nghỉ' : 'Ngồi quá lâu');
    }

    updateUserRealtimePresence(firebaseConfigRef.current, uid, {
      isOnline: true,
      lastActive: new Date().toISOString(),
      currentPresence: presence,
      currentPosture: posture,
      currentPostureText: postureText,
      posture_status: isTelemetryStale ? -1 : telemetry.postureStatus,
      postureStatus: isTelemetryStale ? -1 : telemetry.postureStatus,
      posture_label: isTelemetryStale ? 'Thiết bị Pi 4 Offline' : telemetry.postureLabel,
      postureLabel: isTelemetryStale ? 'Thiết bị Pi 4 Offline' : telemetry.postureLabel,
      in_zone: isTelemetryStale ? false : telemetry.inZone,
      inZone: isTelemetryStale ? false : telemetry.inZone,
      tracking_active: isTelemetryStale ? false : telemetry.trackingActive,
      trackingActive: isTelemetryStale ? false : telemetry.trackingActive,
      long_sitting_alert: isTelemetryStale ? false : hasLongSitting,
      longSittingAlert: isTelemetryStale ? false : hasLongSitting,
      continuous_sitting_seconds: isTelemetryStale ? 0 : (effectiveTelemetry.continuousSittingSeconds ?? 0),
      continuousSittingSeconds: isTelemetryStale ? 0 : (effectiveTelemetry.continuousSittingSeconds ?? 0),
      posture_warning: hasLiveSignal && !isAbsent ? (telemetry.postureWarning || '') : '',
      postureWarning: hasLiveSignal && !isAbsent ? (telemetry.postureWarning || '') : '',
      angle_neck: isTelemetryStale ? 0 : (telemetry.angleNeck || 0),
      angleNeck: isTelemetryStale ? 0 : (telemetry.angleNeck || 0),
      isSimulating: isSimulating,
      is_simulating: isSimulating,
      sittingMinutes: Math.floor((timeStatsRef.current.sittingSeconds || 0) / 60),
      bpm: effectiveBpm,
      spo2: effectiveSpo2,
      hasAlert,
      alertReason: alertReasons.join(' • '),
      timestamp: new Date().toISOString()
    }, {
      tabId: tabIdRef.current,
      minIntervalMs: 25000,
    }).catch(() => {});
  }, [
    currentUser?.id,
    firebaseConfig.autoConnect,
    firebaseConfig.projectId,
    firebaseConfig.useRealtimeDb,
    firebaseConfig.databaseURL,
    isQuotaExceeded,
    telemetry.postureStatus,
    telemetry.postureLabel,
    telemetry.postureWarning,
    telemetry.angleNeck,
    telemetry.inZone,
    telemetry.trackingActive,
    telemetry.bpm,
    telemetry.spo2,
    telemetry.isStale,
    effectiveTelemetry.longSittingAlert,
    effectiveTelemetry.continuousSittingSeconds,
    thresholds.hrMin,
    thresholds.hrMax,
    isSimulating,
    isPiOnline,
  ]);

  const handleResetTimers = () => {
    simLongSittingAlertRef.current = false;
    setSimLongSittingAlert(false);
    webLongSittingAlertRef.current = false;
    setWebLongSittingAlert(false);
    lastPiTimeRef.current = null;
    setTimeStats({ ...EMPTY_TIME_STATS });
    const uid = currentUserRef.current?.id;
    const dev = (currentUserRef.current?.deviceId || currentUserRef.current?.device || '').trim();
    if (uid && dev) {
      clearSameDayFallbackStats(uid, dev, currentVietnamDateKeyRef.current);
    }
  };

  const handleClearFirebaseData = async () => {
    setIsClearingFirebase(true);
    try {
      await clearFirebaseTelemetry(firebaseConfig);
      stopVoiceAlert();
      wasAbsentRef.current = null;
      lastProcessedPacketTimestampRef.current = '';
      lastPiHeartbeatMsRef.current = null;
      lastTelemetryPacketMsRef.current = null;
      setLastPiHeartbeatMs(null);
      setLastTelemetryPacketMs(null);
      setDeviceConnectionStatus('OFFLINE');
      setLastUpdate(null);
      setTelemetry({
        bpm: 0,
        spo2: 0,
        postureStatus: -1,
        postureLabel: 'Chưa có dữ liệu',
        trackingActive: false,
        inZone: false,
        timestamp: '',
        piHeartbeatAt: null,
        piTimestampValid: false,
        isStale: true,
        source: 'Chờ Raspberry Pi 4...',
        confidence: 0,
      });
      setHasReceivedData(false);
      setClearNotice('Đã xóa dữ liệu cũ trên Firebase Firestore! Màn hình đã quay về trạng thái rỗng chờ thiết bị kết nối.');
      setTimeout(() => setClearNotice(null), 6000);
    } catch (err: any) {
      alert(`Lỗi xóa dữ liệu trên Firebase: ${err.message || 'Kiểm tra quyền ghi'}`);
    } finally {
      setIsClearingFirebase(false);
    }
  };

  const handleSaveFirebaseConfig = (newCfg: FirebaseConnectionConfig) => {
    setFirebaseConfig(newCfg);
    saveFirebaseConfig(newCfg);
  };

  const handleRefreshHistory = async () => {
    setIsSyncingHistory(true);
    try {
      const curId = currentUser?.id;
      const curEmail = (currentUser?.email || '').toLowerCase();
      // Tải lịch sử mới nhất từ Supabase PostgreSQL (nguồn chính)
      const result = await fetchSupabaseHistory('all', curId, currentUser?.email);

      if (result.error) {
        setClearNotice(`Lỗi tải lịch sử từ Supabase: ${result.error}`);
        setTimeout(() => setClearNotice(null), 4000);
        return;
      }

      if (result.data) {
        // Lấy đúng danh sách bản ghi chuẩn từ Supabase PostgreSQL
        const userOnly = result.data.filter(l =>
          !curId || !l.userId || l.userId === curId ||
          (l.userEmail && l.userEmail.toLowerCase() === curEmail)
        );

        setHistory(userOnly);
        syncHistoricalLogs(userOnly);

        if (curId) {
          try {
            if (userOnly.length > 0) {
              localStorage.setItem(`theodoisk_history_${curId}`, JSON.stringify(userOnly));
            } else {
              localStorage.removeItem(`theodoisk_history_${curId}`);
            }
          } catch {}
        }

        if (userOnly.length > 0) {
          setClearNotice(`Đã đồng bộ thành công ${userOnly.length} bản ghi từ Supabase PostgreSQL! (TB: ${result.stats.avgBpm} BPM • ${result.stats.avgSpo2}% SpO₂)`);
        } else {
          setClearNotice('Đã đồng bộ với Supabase: Bảng dữ liệu hiện đang trống (0 bản ghi).');
        }
        setTimeout(() => setClearNotice(null), 4500);
      }
    } catch (err: any) {
      console.warn('Lỗi tải lịch sử Supabase:', err);
      setClearNotice(`Lỗi tải lịch sử: ${err.message || 'Kiểm tra kết nối Supabase'}`);
      setTimeout(() => setClearNotice(null), 4000);
    } finally {
      setIsSyncingHistory(false);
    }
  };

  const handleBatchUploadAllToSupabase = async () => {
    if (history.length === 0) {
      setClearNotice('Chưa có dữ liệu nào trong lịch sử để lưu lên Supabase!');
      setTimeout(() => setClearNotice(null), 3000);
      return;
    }
    setIsSyncingHistory(true);
    try {
      const activeUser = currentUserRef.current;
      let successCount = 0;
      // Gửi tuần tự để tránh rate limit, giới hạn 50 bản ghi mỗi lần batch
      const batch = history.slice(0, 50);
      await Promise.allSettled(
        batch.map(entry =>
          insertTelemetryToSupabase(entry, activeUser).then(ok => { if (ok) successCount++; })
        )
      );
      setClearNotice(`Đã đẩy thành công ${successCount}/${batch.length} bản ghi lên Supabase PostgreSQL!`);
      setTimeout(() => setClearNotice(null), 5000);
    } catch (err: any) {
      setClearNotice(`Lỗi đẩy dữ liệu lên Supabase: ${err?.message || 'Kiểm tra mạng'}`);
      setTimeout(() => setClearNotice(null), 4000);
    } finally {
      setIsSyncingHistory(false);
    }
  };

  const handleDeleteSingleLog = async (logId: string) => {
    const targetLog = history.find(item => item.id === logId);
    const logOwnerId = targetLog?.userId || (targetLog as any)?.user_id || currentUser?.id;

    setHistory(prev => {
      const updated = prev.filter(item => item.id !== logId);
      if (logOwnerId) {
        try {
          localStorage.setItem(
            `theodoisk_history_${logOwnerId}`,
            JSON.stringify(updated.filter(i => (i.userId || (i as any).user_id) === logOwnerId))
          );
        } catch {}
      }
      if (currentUser && currentUser.id !== logOwnerId) {
        try {
          localStorage.setItem(
            `theodoisk_history_${currentUser.id}`,
            JSON.stringify(updated.filter(i => (i.userId || (i as any).user_id) === currentUser.id))
          );
        } catch {}
      }
      return updated;
    });
    try {
      await Promise.allSettled([
        deleteSingleTelemetryLogFromFirebase(firebaseConfig, logId, logOwnerId),
        deleteSingleLogFromSupabase(logId)
      ]);
      setClearNotice('Đã xóa bản ghi thành công khỏi thiết bị, Firebase và Supabase.');
      setTimeout(() => setClearNotice(null), 3000);
    } catch (err: any) {
      console.warn('Lỗi khi xóa bản ghi đơn lẻ:', err);
      setClearNotice('Đã xóa bản ghi khỏi thiết bị.');
      setTimeout(() => setClearNotice(null), 3000);
    }
  };

  const handleClearHistory = async (targetAccount?: string) => {
    setIsClearingFirebase(true);
    // BẢO VỆ TUYỆT ĐỐI: Chỉ khi targetAccount === 'all' mới là xóa tất cả!
    // Mặc định nếu không truyền hoặc undefined thì CHỈ xóa cho tài khoản cá nhân hiện tại (currentUser.id)
    const isClearingAll = targetAccount === 'all';
    const rawTarget = isClearingAll ? undefined : (targetAccount || currentUser?.id);

    const targetUserObj = rawTarget
      ? allRegisteredUsers.find(u => u.id === rawTarget || u.email?.toLowerCase() === rawTarget.toLowerCase())
      : undefined;
    const targetUserId = targetUserObj?.id || (rawTarget && !rawTarget.includes('@') ? rawTarget : currentUser?.id);
    const targetEmail = targetUserObj?.email || (rawTarget && rawTarget.includes('@') ? rawTarget : currentUser?.email);

    if (isClearingAll) {
      setHistory([]);
    } else if (targetUserId || targetEmail) {
      setHistory(prev => prev.filter(item => {
        const uId = item.userId || (item as any).user_id;
        const uEmail = (item.userEmail || '').toLowerCase();
        const matchId = targetUserId && uId === targetUserId;
        const matchEmail = targetEmail && uEmail && uEmail === targetEmail.toLowerCase();
        return !(matchId || matchEmail);
      }));
    }

    try {
      if (isClearingAll) {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('theodoisk_history_') || k.startsWith('theodoisk_historical_records') || k.startsWith('theodoisk_telemetry_history'))) {
            keysToRemove.push(k);
          }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
        clearLocalHistoricalRecords('all');
      } else if (targetUserId || targetEmail) {
        if (targetUserId) {
          localStorage.removeItem(`theodoisk_history_${targetUserId}`);
        }
        clearLocalHistoricalRecords(targetUserId, targetEmail);
      }
    } catch (e) {
      console.warn('Lỗi dọn dẹp localStorage:', e);
    }

    try {
      if (isClearingAll) {
        await Promise.allSettled([
          clearFirebaseHistory(firebaseConfig, undefined, true),
          clearSupabaseHistory('all')
        ]);
        setClearNotice('Đã dọn sạch hoàn toàn lịch sử của tất cả tài khoản.');
      } else if (targetUserId || targetEmail) {
        await Promise.allSettled([
          clearFirebaseHistory(firebaseConfig, targetUserId, false, targetEmail),
          clearSupabaseHistory(targetUserId, targetEmail)
        ]);
        setClearNotice(`Đã xóa sạch lịch sử của tài khoản ${targetUserObj?.fullName || targetEmail || targetUserId || 'được chọn'}.`);
      }
      setTimeout(() => setClearNotice(null), 4500);
    } catch (err: any) {
      console.warn('Lỗi xóa lịch sử:', err);
      setClearNotice('Đã xóa lịch sử bộ nhớ trong máy.');
      setTimeout(() => setClearNotice(null), 4000);
    } finally {
      setIsClearingFirebase(false);
    }
  };

  // Task notification filtering
  // Task notification filtering - Loại bỏ trùng lặp bản ghi
  const seenUserTaskIds = new Set<string>();
  const userTasks = (taskNotifications || []).filter(n => {
    if (!currentUser) return false;
    const isTarget = n.targetUserId === 'all' || 
           n.targetUserId === currentUser.id || 
           n.targetUserId === currentUser.email ||
           n.targetUserId === currentUser.username;
    if (!isTarget) return false;
    if (seenUserTaskIds.has(n.id)) return false;
    seenUserTaskIds.add(n.id);
    return true;
  });
  const pendingTasksCount = userTasks.filter(t => t.status !== 'completed').length;

  const handleCompleteTask = async (taskId: string) => {
    await updateTaskStatusInFirebase(firebaseConfig, taskId, 'completed');
    setTaskNotifications(prev => prev.map(t => t.id === taskId ? { ...t, status: 'completed', completedAt: new Date().toISOString() } : t));
  };

  const handleAcknowledgeTask = async (taskId: string) => {
    await updateTaskStatusInFirebase(firebaseConfig, taskId, 'acknowledged');
    setTaskNotifications(prev => prev.map(t => t.id === taskId ? { ...t, status: 'acknowledged', acknowledgedAt: new Date().toISOString() } : t));
  };

  const handleDeleteTask = async (taskId: string) => {
    try {
      await deleteTaskFromFirebase(firebaseConfig, taskId);
    } catch {}
    setTaskNotifications(prev => prev.filter(t => t.id !== taskId));
  };

  const handleAddTask = async (title: string, priority: 'normal' | 'high' | 'urgent' = 'normal') => {
    if (!currentUser) return;
    try {
      const newTask = await sendTaskNotificationToFirebase(firebaseConfig, {
        targetUserId: currentUser.id,
        targetUserName: currentUser.fullName || currentUser.username,
        senderId: currentUser.id,
        senderName: currentUser.fullName || currentUser.username,
        type: 'task',
        title: title.trim(),
        content: 'Nhiệm vụ cá nhân tự tạo trong ngày',
        priority,
        isPersonal: true
      });
      // Deduplicate: tránh việc thêm 1 task lại nhảy ra 2 lần
      setTaskNotifications(prev => {
        if (prev.some(t => t.id === newTask.id || (t.title === newTask.title && Math.abs(new Date(t.createdAt).getTime() - new Date(newTask.createdAt).getTime()) < 3000))) {
          return prev;
        }
        return [newTask, ...prev];
      });
    } catch (e) {
      console.warn('Lỗi thêm nhiệm vụ:', e);
    }
  };

  const handleCreateTaskFromAI = async (taskPayload: {
    title: string;
    content: string;
    priority: 'normal' | 'high' | 'urgent';
    targetUserName?: string;
    deadline?: string;
  }) => {
    if (!currentUser) throw new Error('Vui lòng đăng nhập để tạo nhiệm vụ.');
    let targetUser = currentUser;
    if (isManager && taskPayload.targetUserName) {
      const needle = taskPayload.targetUserName.toLowerCase().trim();
      const matched = allRegisteredUsers.find(
        u =>
          (u.fullName || '').toLowerCase().includes(needle) ||
          (u.username || '').toLowerCase().includes(needle) ||
          (u.email || '').toLowerCase().includes(needle)
      );
      if (matched) targetUser = matched;
    }

    const newTask = await sendTaskNotificationToFirebase(firebaseConfig, {
      targetUserId: targetUser.id,
      targetUserName: targetUser.fullName || targetUser.username,
      senderId: currentUser.id,
      senderName: currentUser.fullName || currentUser.username,
      type: 'task',
      title: taskPayload.title.trim(),
      content: taskPayload.content.trim() || 'Nhắc nhở công thái học tạo từ Trợ lý AI',
      priority: taskPayload.priority || 'normal',
      deadline: taskPayload.deadline,
      isPersonal: targetUser.id === currentUser.id && !isManager,
    });

    setTaskNotifications(prev => {
      if (
        prev.some(
          t =>
            t.id === newTask.id ||
            (t.title === newTask.title &&
              Math.abs(new Date(t.createdAt).getTime() - new Date(newTask.createdAt).getTime()) < 3000)
        )
      ) {
        return prev;
      }
      return [newTask, ...prev];
    });
  };

  // If user is not authenticated, show LoginScreen
  if (!currentUser) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  // Tactile theme tokens calculation (Clean Solid Cream default vs Optional Photo Wallpaper)
  const cardGlassBg = isCleanCanvas
    ? isDarkGlassActive
      ? '#162033'
      : '#ffffff'
    : cardOpacity === 0
    ? 'rgba(255, 255, 255, 0)'
    : isNegativeGlass || glassTone === 'dark'
    ? `rgba(22, 32, 51, ${absOpacity})`
    : `rgba(255, 255, 255, ${absOpacity})`;
  const cardGlassBorder = isDarkGlassActive ? '#475569' : '#1e293b';
  const cardShadow = isDarkGlassActive ? '0 4px 0 #020617' : '0 4px 0 #1e293b';
  const cardGlassBlur = isCleanCanvas || cardOpacity === 0 || absOpacity >= 0.95 ? '0px' : `${Math.round(absOpacity * 8)}px`;

  return (
    <div 
      className={`relative min-h-screen text-slate-900 flex selection:bg-[#16B364] selection:text-white w-full max-w-full overflow-x-hidden ${isDarkGlassActive ? 'theme-dark-glass dark' : 'theme-light-glass'}`}
      style={{
        '--card-glass-bg': cardGlassBg,
        '--card-glass-border': cardGlassBorder,
        '--card-shadow': cardShadow,
        '--card-glass-blur': cardGlassBlur,
      } as React.CSSProperties}
    >
      {/* 0. Clean Warm Cream Tactile Canvas (Default) OR Optional Custom Ambient Wallpaper */}
      {isCleanCanvas ? (
        <div
          className={`fixed inset-0 w-full h-full z-0 pointer-events-none transition-colors duration-300 ${
            isDarkGlassActive ? 'bg-[#0B1120]' : 'bg-[#FDFBF7]'
          }`}
        />
      ) : (
        <div className="fixed inset-0 w-full h-full z-0 overflow-hidden pointer-events-none bg-slate-900">
          <img 
            src={dashboardWallpaper} 
            alt="Dashboard Ambient Wallpaper" 
            referrerPolicy="no-referrer"
            className={`w-full h-full object-cover object-center pointer-events-none transition-all duration-700 ${
              wallpaperBlur > 0 ? 'scale-105' : ''
            }`}
            style={{
              filter: wallpaperBlur > 0 ? `blur(${wallpaperBlur}px)` : 'none',
            }}
            onError={(e) => {
              (e.target as HTMLImageElement).src = '/nenweb.png';
            }}
          />
          {wallpaperOpacity > 0 && (
            <div 
              className="absolute inset-0 transition-opacity duration-300"
              style={{
                backgroundColor: glassTone === 'dark' 
                  ? `rgba(11, 17, 32, ${Math.max(0, Math.min(1, wallpaperOpacity / 100))})` 
                  : `rgba(253, 251, 247, ${Math.max(0, Math.min(1, wallpaperOpacity / 100))})`,
              }}
            />
          )}
        </div>
      )}

      {/* 1. Left Vertical Sidebar: Fixed on desktop, Drawer on mobile */}
      <Sidebar
        activeTab={mainNavTab}
        setActiveTab={setMainNavTab}
        currentUser={currentUser}
        isManager={isManager}
        pendingTasksCount={pendingTasksCount}
        totalLogsCount={history.length}
        isConnected={isConnected}
        isQuotaExceeded={isQuotaExceeded}
        isPiOnline={isPiOnline}
        isTelemetryFresh={isTelemetryFresh}
        isFaceSessionVerified={isFaceSessionVerified}
        deviceConnectionStatus={deviceConnectionStatus}
        isStopped={isPiStopped}
        isSimulating={isSimulating}
        toggleSimulation={() => setIsSimulating(!isSimulating)}
        soundEnabled={thresholds.soundEnabled}
        toggleSound={() => setThresholds(t => ({ ...t, soundEnabled: !t.soundEnabled }))}
        onOpenUserManagement={() => isManager && setIsUserManagementOpen(true)}
        onOpenSettings={() => {
          if (!isManager) return;
          setThresholdTargetUserId(currentUser?.id || '');
          setIsSettingsModalOpen(true);
        }}
        onOpenFirebase={() => isManager && setIsFirebaseModalOpen(true)}
        onOpenSupabase={() => setIsSupabaseModalOpen(true)}
        onOpenProfile={() => setIsProfileModalOpen(true)}
        onLogout={handleLogout}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onOpenMobile={() => setMobileSidebarOpen(true)}
        isCollapsed={sidebarCollapsed}
        setIsCollapsed={setSidebarCollapsed}
        onToggleChatbot={() => setIsChatbotOpen(!isChatbotOpen)}
        isChatbotOpen={isChatbotOpen}
      />

      {/* 2. Main Content Wrapper: Accommodates sidebar width on desktop */}
      <div className={`relative z-10 flex-1 flex flex-col min-w-0 w-full transition-[padding] duration-300 ${sidebarCollapsed ? 'lg:pl-[72px]' : 'lg:pl-64'}`}>
        {/* Top Header Bar */}
        <TopNav
          activeTab={mainNavTab}
          onOpenMobileMenu={() => setMobileSidebarOpen(true)}
          currentUser={currentUser}
          isConnected={isConnected}
          isQuotaExceeded={isQuotaExceeded}
          isPiOnline={isPiOnline}
          isTelemetryFresh={isTelemetryFresh}
          isFaceSessionVerified={isFaceSessionVerified}
          deviceConnectionStatus={deviceConnectionStatus}
          isStopped={isPiStopped}
          isSimulating={isSimulating}
          toggleSimulation={() => setIsSimulating(!isSimulating)}
          soundEnabled={thresholds.soundEnabled}
          toggleSound={() => setThresholds(t => ({ ...t, soundEnabled: !t.soundEnabled }))}
          lastUpdate={lastUpdate}
          pendingTasksCount={pendingTasksCount}
          onOpenTasks={() => setMainNavTab('tasks')}
          onOpenProfile={() => setIsProfileModalOpen(true)}
          onOpenWallpaper={() => setIsWallpaperModalOpen(true)}
          onLogout={handleLogout}
          supabaseConfig={supabaseConfig}
          onToggleSupabaseConnection={handleToggleSupabaseConnection}
          onOpenSupabaseModal={() => setIsSupabaseModalOpen(true)}
          onToggleChatbot={() => setIsChatbotOpen(!isChatbotOpen)}
        />

        {/* Main Content Dashboard */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 pb-24 sm:pb-8 space-y-4 sm:space-y-6">
          {/* Firestore Quota Exceeded Notification (Stable, pauses sync cleanly, does not infer UNASSIGNED/OFFLINE) */}
          {isQuotaExceeded && (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-950 text-xs shadow-xs">
              <div className="flex items-start gap-2.5">
                <span className="text-base shrink-0">⚡</span>
                <div>
                  <span className="font-extrabold text-sm block">Firebase đã vượt hạn mức — Tạm dừng đồng bộ</span>
                  <span className="text-amber-900 block mt-0.5 leading-relaxed">
                    Hệ thống đã tạm dừng các listener và tác vụ ghi Firestore để bảo vệ quota, đồng thời giữ nguyên thông tin thiết bị gần nhất ở trạng thái khóa tạm thời.
                  </span>
                  {quotaRecoveryNotice && (
                    <span className="text-amber-800 font-semibold block mt-1">{quotaRecoveryNotice}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={handleManualQuotaRecovery}
                disabled={isRecoveringQuota}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 transition cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                {isRecoveringQuota ? 'Đang kiểm tra...' : 'Thử đồng bộ lại'}
              </button>
            </div>
          )}

          {/* Success clear notification */}
          {clearNotice && (
            <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs shadow-xs">
              <span className="flex items-center gap-2 font-medium">
                <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                {clearNotice}
              </span>
              <button onClick={() => setClearNotice(null)} className="text-emerald-700 hover:text-emerald-900 font-bold ml-2 cursor-pointer">✕</button>
            </div>
          )}

          {/* Cảnh Báo An Ninh: Quét Khuôn Mặt Thất Bại / Phát Hiện Người Lạ */}
          {unauthorizedFaceAlert?.active && (
            <div className="p-4 sm:p-5 rounded-2xl bg-rose-50 border-2 border-rose-500 shadow-lg text-slate-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-fadeIn">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-md">
                  <ShieldAlert className="w-6 h-6 animate-pulse" />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-sm sm:text-base text-rose-700 tracking-tight">
                      🚨 CẢNH BÁO AN NINH: KHUÔN MẶT KHÔNG TRÙNG KHỚP
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white shadow-xs">
                      {unauthorizedFaceAlert.time}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-700 font-medium leading-relaxed">
                    {unauthorizedFaceAlert.message}
                  </p>
                  <p className="text-[11px] text-rose-700 font-semibold">
                    Hệ thống đã tạm dừng ghi nhận dữ liệu tư thế & sinh trắc học vào tài khoản của bạn để bảo vệ tính chính xác.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto shrink-0 self-end sm:self-center">
                {assignedDevice && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await requestFaceAction(assignedDevice, 'VERIFY_FACE');
                        setUnauthorizedFaceAlert(null);
                      } catch (e: any) {
                        alert(e?.message || 'Lỗi gửi lệnh quét lại');
                      }
                    }}
                    className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition shadow-sm cursor-pointer whitespace-nowrap active:scale-95"
                  >
                    Quét Lại Khuôn Mặt
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setUnauthorizedFaceAlert(null)}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 transition shadow-sm cursor-pointer whitespace-nowrap active:scale-95"
                >
                  Đã Rõ
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: OVERVIEW (Trang chủ) */}
          {mainNavTab === 'overview' && (
            <div className="space-y-4 sm:space-y-6">
              {/* Banner driven by canonical deriveSystemUiStatus state machine */}
              {hasReceivedData && !isSimulating && !isQuotaExceeded && (() => {
                const bannerState = deriveSystemUiStatus({
                  isSimulating: false,
                  isQuotaExceeded,
                  connectionStatus: deviceConnectionStatus,
                  isFirebaseConnected: isConnected,
                  isPiOnline,
                  isTelemetryFresh,
                  isFaceSessionVerified,
                  isStopped: isPiStopped,
                  assignedDevice,
                });
                const isOfflineOrUnreachable =
                  bannerState.uiStatus === 'OFFLINE' || bannerState.uiStatus === 'UNREACHABLE';
                const isStaleOnline = bannerState.uiStatus === 'ONLINE_STALE_TELEMETRY';
                const isCheckingState = bannerState.uiStatus === 'CHECKING';
                const isWaitFaceState = bannerState.uiStatus === 'ONLINE_WAIT_FACE';
                const isTelemetryCameraError =
                  !isOfflineOrUnreachable &&
                  !isCheckingState &&
                  !isWaitFaceState &&
                  ((telemetry.postureStatus === -1 && telemetry.trackingActive === false && telemetry.postureLabel !== 'Chưa có dữ liệu' && telemetry.postureLabel !== 'Đã kết thúc phiên') ||
                    Boolean(telemetry.postureLabel && (
                      telemetry.postureLabel.toLowerCase().includes('lỗi') ||
                      telemetry.postureLabel.toLowerCase().includes('error') ||
                      telemetry.postureLabel.toLowerCase().includes('mất camera') ||
                      telemetry.postureLabel.toLowerCase().includes('cam')
                    )));

                return (
                  <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl border-2 border-slate-800 shadow-[0_4px_0_#1E293B] text-xs transition-all ${
                    isOfflineOrUnreachable || isStaleOnline
                      ? 'bg-[#FDE68A]/55 text-slate-900'
                      : isTelemetryCameraError
                      ? 'bg-[#FBC2C8]/55 text-slate-900'
                      : isCheckingState || isWaitFaceState
                      ? 'bg-sky-50/90 text-slate-900'
                      : 'glass-panel text-slate-900'
                  }`}>
                    <div className="flex items-center gap-3">
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border-[1.5px] border-slate-800 shadow-[0_2px_0_#1E293B] ${
                        isOfflineOrUnreachable || isStaleOnline
                          ? 'bg-[#FDE68A] text-slate-900'
                          : isTelemetryCameraError
                          ? 'bg-[#FBC2C8] text-slate-900'
                          : 'bg-[#BAE0EC] text-slate-900'
                      }`}>
                        {isOfflineOrUnreachable || isStaleOnline ? (
                          <AlertTriangle className="w-4 h-4 text-slate-900" />
                        ) : isTelemetryCameraError ? (
                          <CameraOff className="w-4 h-4 text-slate-900 animate-pulse" />
                        ) : (
                          <Radio className="w-4 h-4 text-slate-900 animate-pulse" />
                        )}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-extrabold text-slate-900 text-xs sm:text-sm">
                            {isTelemetryCameraError
                              ? 'Cảnh Báo: Camera Đang Ngắt Kết Nối'
                              : bannerState.bannerTitle}
                          </span>
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border border-slate-800 whitespace-nowrap ${
                            isOfflineOrUnreachable || isStaleOnline
                              ? 'bg-[#FDE68A] text-slate-900'
                              : isTelemetryCameraError
                              ? 'bg-[#FBC2C8] text-slate-900'
                              : isCheckingState || isWaitFaceState
                              ? 'bg-sky-100 text-sky-900'
                              : 'bg-[#B2F5BE] text-slate-900'
                          }`}>
                            {isTelemetryCameraError ? '⚠️ Lỗi USB Camera' : bannerState.bannerBadge}
                          </span>
                        </div>
                        <p className="text-xs text-slate-800 font-medium mt-1 leading-relaxed">
                          {bannerState.uiStatus === 'CHECKING'
                            ? `Đang kiểm tra tín hiệu trực tiếp từ devices/${assignedDevice || firebaseConfig.documentId || 'pi4_node_1'}. Bộ đếm tạm giữ nguyên cho tới khi xác nhận heartbeat.`
                            : bannerState.uiStatus === 'UNREACHABLE'
                            ? 'Không thể kết nối Firebase Firestore. Bộ đếm thời gian và cảnh báo âm thanh đã tạm dừng an toàn.'
                            : bannerState.uiStatus === 'OFFLINE'
                            ? isPiStopped
                              ? `Raspberry Pi 4 đã dừng phiên làm việc trên devices/${assignedDevice || firebaseConfig.documentId || 'pi4_node_1'}. Bộ đếm và cảnh báo đã tạm dừng.`
                              : `Chưa nhận heartbeat mới từ devices/${assignedDevice || firebaseConfig.documentId || 'pi4_node_1'} trong ${piOfflineTimeoutSec}s. Bộ đếm thời gian và cảnh báo trên Web đã được đóng băng để tránh sai lệch.`
                            : bannerState.uiStatus === 'ONLINE_WAIT_FACE'
                            ? `Raspberry Pi 4 đang trực tuyến và chờ xác thực khuôn mặt SFace cho trạm ${assignedDevice || firebaseConfig.documentId || 'pi4_node_1'}.`
                            : bannerState.uiStatus === 'ONLINE_STALE_TELEMETRY'
                            ? `Raspberry Pi 4 vẫn kết nối nhưng chưa có gói telemetry mới quá ${telemetryFreshnessSec}s. Bộ đếm tạm dừng chờ dữ liệu mới.`
                            : isTelemetryCameraError
                            ? `Raspberry Pi 4 đang trực tuyến và phát hiện ngắt kết nối Camera USB. Luồng sinh trắc học MAX30102 vẫn hoạt động bình thường. Hãy kiểm tra lại dây cáp Camera trên Pi 4.`
                            : `Đồng bộ từ document "${assignedDevice || firebaseConfig.documentId || 'pi4_node_1'}".${lastUpdate ? ` Cập nhật lúc ${lastUpdate}.` : ''}`}
                        </p>
                      </div>
                    </div>
                  {isManager && (
                    <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                      <button
                        onClick={handleClearFirebaseData}
                        disabled={isClearingFirebase}
                        title="Xóa bản ghi cũ trên Firestore và đưa màn hình về trạng thái chờ (--)"
                        className="w-full sm:w-auto justify-center min-h-[38px] px-3.5 py-1.5 rounded-xl font-bold bg-[#FBC2C8] hover:bg-[#f8a9b2] text-slate-900 border-[1.5px] border-slate-800 shadow-[0_2px_0_#1E293B] active:translate-y-[1px] transition flex items-center gap-1.5 text-xs cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className={`w-3.5 h-3.5 ${isClearingFirebase ? 'animate-spin' : ''}`} />
                        <span>{isClearingFirebase ? 'Đang xóa...' : 'Xóa Về Trống (--)'}</span>
                      </button>
                    </div>
                  )}
                </div>
                );
              })()}

              {/* Thông báo trạng thái gán thiết bị (chỉ báo chưa gán khi server xác nhận UNASSIGNED) */}
              {!assignedDevice && !isSimulating && !isQuotaExceeded ? (
                assignmentVerificationState === 'UNASSIGNED' && !rawUserDevice ? (
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-3.5 sm:px-4 py-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs shadow-xs animate-fadeIn">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0 border border-amber-300">
                        <AlertTriangle className="w-5 h-5 text-amber-600" />
                      </div>
                      <div>
                        <span className="font-bold text-amber-950 block text-xs sm:text-sm">
                          Tài khoản chưa được gán thiết bị
                        </span>
                        <span className="text-amber-800 text-[11px] block mt-0.5">
                          Tài khoản của bạn ({currentUser?.fullName || currentUser?.email}) hiện chưa được gán trạm đo Raspberry Pi 4 nào. Các chỉ số hiển thị ở trạng thái chờ (--).
                        </span>
                      </div>
                    </div>
                    {isManager && (
                      <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                        <button
                          onClick={() => setIsUserManagementOpen(true)}
                          className="w-full sm:w-auto justify-center px-3.5 py-2 rounded-xl font-bold bg-amber-600 hover:bg-amber-700 text-white transition shadow-xs text-xs cursor-pointer active:scale-95 whitespace-nowrap"
                        >
                          Gán Thiết Bị Ngay
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-3.5 sm:px-4 py-3.5 rounded-2xl bg-sky-50 border border-sky-200 text-sky-900 text-xs shadow-xs">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-sky-100 text-sky-800 flex items-center justify-center shrink-0 border border-sky-200">
                        <Radio className="w-4 h-4 text-sky-600 animate-pulse" />
                      </div>
                      <div>
                        <span className="font-bold text-sky-950 block text-xs sm:text-sm">
                          {assignmentVerificationState === 'UNVERIFIED_ERROR'
                            ? `Lỗi kết nối Cloud — Tạm khóa giám sát trạm ${rawUserDevice}`
                            : `Đang xác minh quyền trạm ${rawUserDevice || '...'} từ máy chủ Firebase...`}
                        </span>
                        <span className="text-sky-800 text-[11px] block mt-0.5">
                          Hệ thống chỉ mở khóa telemetry và xác thực khuôn mặt sau khi máy chủ xác nhận phân công hợp lệ (không dùng cache cũ).
                        </span>
                      </div>
                    </div>
                  </div>
                )
              ) : !hasReceivedData && !isSimulating && !isQuotaExceeded ? (
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-3.5 sm:px-4 py-3 rounded-2xl glass-panel border border-white/60 ring-1 ring-sky-200/70 text-slate-800 text-xs shadow-sm">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-sky-50 text-sky-600 flex items-center justify-center shrink-0 border border-sky-200">
                      <Radio className="w-4 h-4 animate-pulse text-sky-600" />
                    </div>
                    <div>
                      <span className="font-bold text-slate-900 block text-xs sm:text-sm">
                        {deviceConnectionStatus === 'CHECKING'
                          ? `Đang kiểm tra kết nối từ trạm ${assignedDevice} (Collection: devices • Doc: ${assignedDevice})`
                          : isPiStopped || deviceConnectionStatus === 'OFFLINE'
                          ? `Raspberry Pi 4 (${assignedDevice}) đang ngoại tuyến hoặc chưa khởi động phiên`
                          : `Đang chờ luồng dữ liệu từ trạm ${assignedDevice} (Collection: devices • Doc: ${assignedDevice})`}
                      </span>
                      <span className="text-slate-500 text-[11px]">
                        Màn hình đang ở chế độ chờ sạch sẽ. Khi có dữ liệu gửi lên từ cảm biến, các chỉ số sẽ tự động cập nhật ngay tức thì.
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                    <button
                      onClick={() => setIsSimulating(true)}
                      className="w-full sm:w-auto justify-center px-3.5 py-2 rounded-xl font-bold tactile-btn-primary text-xs cursor-pointer"
                    >
                      Bật Giả Lập Thử Nghiệm
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Notification bar if simulation is active */}
              {isSimulating && (
                <div className="p-3.5 sm:p-4 rounded-2xl bg-amber-50/90 border border-amber-200/90 text-amber-900 shadow-xs space-y-2.5">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-amber-600 shrink-0" />
                      <span className="text-xs sm:text-sm font-semibold text-slate-800">
                        <b>Chế độ giả lập Pi 4 đang bật:</b> Thử nghiệm các trạng thái tư thế và cảm biến đo đạc.
                      </span>
                    </div>
                    <button
                      onClick={() => setIsSimulating(false)}
                      className="px-3 py-1 rounded-xl text-xs font-bold text-amber-900 bg-white hover:bg-amber-100 border border-amber-300 shadow-2xs transition cursor-pointer self-end sm:self-auto"
                    >
                      Dừng giả lập
                    </button>
                  </div>

                  {/* Posture Scenario Switcher */}
                  <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-amber-200/70 text-xs">
                    <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider mr-1">
                      Kịch bản kiểm thử:
                    </span>
                    <button
                      onClick={() => setSimPostureMode('auto')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                        simPostureMode === 'auto'
                          ? 'bg-amber-600 text-white shadow-2xs'
                          : 'bg-white text-slate-700 hover:bg-amber-100/70 border border-amber-200'
                      }`}
                      title="Tự động luân phiên: Đúng (12s) -> Sai (12s) -> Không có người (12s)"
                    >
                      🔄 Vòng lặp tự động (Đúng ⇄ Sai ⇄ Vắng)
                    </button>

                    <button
                      onClick={() => setSimPostureMode('correct')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'correct'
                          ? 'bg-emerald-600 text-white shadow-2xs'
                          : 'bg-white text-emerald-800 hover:bg-emerald-50 border border-emerald-200'
                      }`}
                      title="Giả lập tư thế ngồi chuẩn thẳng lưng, nhịp tim và SpO2 ổn định"
                    >
                      ✓ Tư thế Đúng
                    </button>

                    <button
                      onClick={() => setSimPostureMode('standing')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'standing'
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'bg-white text-indigo-700 hover:bg-indigo-50 border border-indigo-200'
                      }`}
                      title="Giả lập tư thế đứng làm việc (Sit-stand, giải phóng cột sống, nhịp tim ~82)"
                    >
                      🚶 Tư thế Đứng
                    </button>

                    <button
                      onClick={() => setSimPostureMode('incorrect')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'incorrect'
                          ? 'bg-rose-600 text-white shadow-2xs'
                          : 'bg-white text-rose-800 hover:bg-rose-50 border border-rose-200'
                      }`}
                      title="Giả lập tư thế ngồi gù lưng, cúi đầu kích hoạt cảnh báo giọng nói"
                    >
                      ⚠ Tư thế Sai (Cúi gù)
                    </button>

                    <button
                      onClick={() => setSimPostureMode('absent')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'absent'
                          ? 'bg-slate-700 text-white shadow-2xs'
                          : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-300'
                      }`}
                      title="Giả lập không có người tại bàn làm việc (Rời khỏi ghế, nhịp tim 0, SpO2 0)"
                    >
                      🚫 Rời khỏi ghế (Ngoài vùng)
                    </button>

                    <button
                      onClick={() => setSimPostureMode('long_incorrect')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'long_incorrect'
                          ? 'bg-rose-800 text-white shadow-2xs'
                          : 'bg-white text-rose-900 hover:bg-rose-50 border border-rose-300'
                      }`}
                      title="Giả lập ngồi sai tư thế kéo dài quá ngưỡng cho phép"
                    >
                      🚨 Sai tư thế lâu
                    </button>

                    <button
                      onClick={() => setSimPostureMode('camera_error')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 ${
                        simPostureMode === 'camera_error'
                          ? 'bg-rose-600 text-white shadow-2xs'
                          : 'bg-white text-rose-700 hover:bg-rose-50 border border-rose-300'
                      }`}
                      title="Giả lập camera Pi 4 bị rút cáp USB (posture_status: -1, tracking_active: false)"
                    >
                      <CameraOff className="w-3.5 h-3.5" />
                      <span>Rút Cam (-1)</span>
                    </button>

                    <button
                      onClick={() => {
                        setUnauthorizedFaceAlert({
                          active: true,
                          message: 'Phát hiện người khác đang ngồi trước trạm! Khuôn mặt trước Camera Pi 4 không khớp với chủ tài khoản.',
                          time: new Date().toLocaleTimeString('vi-VN')
                        });
                        if (thresholdsRef.current.soundEnabled || thresholdsRef.current.voiceAlertEnabled) {
                          playStrangerAlert({
                            playChime: thresholdsRef.current.soundEnabled,
                            playVoice: thresholdsRef.current.voiceAlertEnabled
                          });
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-rose-700 hover:bg-rose-50 border border-rose-300 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                      title="Giả lập người khác ngồi vào trạm và quét khuôn mặt không khớp"
                    >
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                      <span>Thử Quét Lỗi (Lạ)</span>
                    </button>

                    <div className="h-4 w-px bg-amber-300 mx-1 hidden sm:block" />

                    <button
                      onClick={() => {
                        playFingerPlacedAlert();
                        setTelemetry(prev => ({ ...prev, bpm: 72, spo2: 98 }));
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-emerald-700 hover:bg-emerald-50 border border-emerald-300 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                      title="Thử âm thanh và giọng nói khi người dùng vừa đặt ngón tay lên cảm biến MAX30102"
                    >
                      <span>👆 Đặt tay MAX</span>
                    </button>

                    <button
                      onClick={() => {
                        playMeasureCompleteAlert(76, 98);
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-sky-700 hover:bg-sky-50 border border-sky-300 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                      title="Thử âm thanh và giọng nói khi đã đo xong nhịp tim và SpO2"
                    >
                      <span>🎯 Đo xong MAX</span>
                    </button>

                    <button
                      onClick={() => {
                        playFingerRemovedAlert();
                        setTelemetry(prev => ({ ...prev, bpm: 0, spo2: 0 }));
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-slate-700 hover:bg-slate-100 border border-slate-300 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                      title="Thử âm thanh khi người dùng nhấc tay ra khỏi cảm biến MAX30102"
                    >
                      <span>🖐️ Bỏ tay MAX</span>
                    </button>

                    <button
                      onClick={() => {
                        playWelcomeBackAlert(currentUser?.fullName || currentUser?.username);
                        setSimPostureMode('correct');
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-indigo-700 hover:bg-indigo-50 border border-indigo-300 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                      title="Thử âm thanh chào mừng khi quay lại bàn làm việc"
                    >
                      <span>🪑 Quay lại bàn</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Mobile Thumb Navigation Segmented Tabs */}
              <div className="sm:hidden flex items-center gap-1 p-1.5 rounded-2xl glass-subcard border overflow-x-auto scrollbar-none">
                {[
                  { id: 'all', label: 'Tất Cả' },
                  { id: 'posture', label: 'Tư Thế' },
                  { id: 'biometrics', label: 'Chỉ Số' },
                  { id: 'tasks', label: 'Nhiệm Vụ' },
                  { id: 'timers', label: 'Thời Gian' },
                ].map(tab => (
                  <button
                    key={tab.id}
                    onClick={() => setMobileActiveTab(tab.id as any)}
                    className={`flex-1 min-w-[64px] py-2 px-2.5 rounded-xl text-xs font-extrabold whitespace-nowrap transition cursor-pointer text-center shrink-0 ${
                      mobileActiveTab === tab.id
                        ? 'bg-[#16B364] text-white border-[1.5px] border-slate-900 shadow-[0_2px_0_#0F172A]'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* ==================================================
                  1. HÀNG TRÊN CÙNG (TOP ROW - 2 CỘT):
                  - CỘT TRÁI (LỚN): Thẻ "Lời Chào & Mục Tiêu Thời Gian"
                    + Nền mờ từ /nenweb.png (LoginScreen)
                    + Lời chào, ngày tháng, nút thao tác
                    + Widget hình tròn/donut đếm ngược mục tiêu đứng/ngồi
                  - CỘT PHẢI (NHỎ): Thẻ "Xác Thực Khuôn Mặt Camera Pi 4 (SFace YuNet)"
                  ================================================== */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch">
                {/* CỘT TRÁI (LỚN): Lời Chào & Mục Tiêu Thời Gian */}
                <div className="lg:col-span-7 xl:col-span-8 flex flex-col">
                  <GreetingGoalCard
                    currentUser={currentUser}
                    timeStats={timeStats}
                    thresholds={thresholds}
                    onResetTimers={handleResetTimers}
                    wallpaperUrl={dashboardWallpaper}
                    ohpsData={ohpsData}
                    onOpenOHPSModal={() => setIsOHPSModalOpen(true)}
                    className="h-full"
                  />
                </div>

                {/* CỘT PHẢI (NHỎ): Xác Thực Khuôn Mặt Camera Pi 4 (SFace YuNet) */}
                <div className="lg:col-span-5 xl:col-span-4 flex flex-col">
                  {!isSimulating ? (
                    <FaceControlPanel 
                      deviceId={assignedDevice} 
                      telemetry={telemetry}
                      hasReceivedData={hasReceivedData}
                      className="h-full flex flex-col justify-between"
                    />
                  ) : (
                    <div className="h-full rounded-2xl glass-panel border border-white/60 p-4 sm:p-5 shadow-lg flex flex-col justify-between">
                      <div className="flex items-center gap-3 pb-3 border-b border-slate-200/70">
                        <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 flex items-center justify-center shrink-0">
                          <Activity className="w-5 h-5 text-amber-600" />
                        </div>
                        <div>
                          <h3 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">Chế Độ Giả Lập Dữ Liệu</h3>
                          <p className="text-xs text-slate-500">Camera Pi 4 tạm tắt khi đang bật chế độ giả lập test</p>
                        </div>
                      </div>
                      <div className="py-4 text-xs text-slate-600 leading-relaxed">
                        Đang phát dữ liệu mô phỏng để kiểm tra giao diện và chuông cảnh báo. Bấm &quot;Tắt giả lập&quot; ở thanh điều hướng trên cùng để kết nối lại camera Pi 4 thực tế.
                      </div>
                      <div className="pt-3 border-t border-slate-200/70 flex items-center justify-between text-xs text-slate-500">
                        <span>Trạng thái: Test cục bộ</span>
                        <span className="font-mono font-bold text-amber-700">SIMULATED</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* ==================================================
                  2. HÀNG DƯỚI (BOTTOM ROW - BENTO GRID CÂN BẰNG TỶ LỆ):
                  - CỘT TRÁI (LỚN - 7 CỘT): "Mô Hình & Chẩn Đoán Tư Thế"
                    (Nhiều nội dung, phân tích cột sống & khung xương, không bị tràn chữ)
                  - CỘT PHẢI (5 CỘT):
                    + TRÊN: Cụm 4 Thẻ Sinh Hiệu (Lưới 2x2, chiều cao tự nhiên, hết khoảng trắng dư)
                    + DƯỚI: "Nhiệm Vụ Hôm Nay (Daily Tasks)" (Có nút thu gọn / mở rộng)
                  ================================================== */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch">
                {/* CỘT TRÁI (LỚN - 7 CỘT): Mô Hình & Chẩn Đoán Tư Thế (Cân bằng chiều cao với Cụm 4 ô + Nhiệm vụ) */}
                <div className={`lg:col-span-7 flex flex-col h-full ${mobileActiveTab !== 'all' && mobileActiveTab !== 'posture' ? 'hidden sm:flex' : 'flex'}`}>
                  <PostureVisualizer 
                    telemetry={effectiveTelemetry} 
                    hasData={hasReceivedData} 
                    className="w-full h-full flex flex-col justify-between"
                  />
                </div>

                {/* CỘT PHẢI (5 CỘT): Cụm 4 Sinh Hiệu + Nhiệm Vụ Hôm Nay */}
                <div className="lg:col-span-5 flex flex-col gap-4 sm:gap-5">
                  {/* Cụm 4 Thẻ Sinh Hiệu (2x2 Grid) */}
                  <div className={`${mobileActiveTab !== 'all' && mobileActiveTab !== 'biometrics' ? 'hidden sm:block' : 'block'}`}>
                    <MetricCards 
                    telemetry={effectiveTelemetry} 
                    thresholds={thresholds} 
                    hasData={hasReceivedData} 
                    isSessionVerified={isFaceSessionVerified}
                    gridClassName="grid grid-cols-2 gap-2.5 sm:gap-3.5"
                  />
                </div>

                  {/* Nhiệm Vụ Hôm Nay (Daily Tasks) */}
                  <div className={`${mobileActiveTab !== 'all' && mobileActiveTab !== 'tasks' ? 'hidden sm:block' : 'block'}`}>
                    <DailyTasksCard
                      tasks={taskNotifications}
                      currentUser={currentUser}
                      onCompleteTask={handleCompleteTask}
                      onAcknowledgeTask={handleAcknowledgeTask}
                      onDeleteTask={handleDeleteTask}
                      onAddTask={handleAddTask}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* ==================================================
                  3. PHẦN DƯỚI CÙNG (BOTTOM FULL WIDTH):
                  - Giữ nguyên biểu đồ "Xu Hướng Sinh Trắc Học (HR & SpO2)"
                  - Kèm Thống kê thời gian hoạt động TimeCounters
                  ================================================== */}
              <div className={`w-full ${mobileActiveTab !== 'all' && mobileActiveTab !== 'biometrics' ? 'hidden sm:block' : 'block'}`}>
                <TrendChart
                  history={history}
                  hrMin={thresholds.hrMin}
                  hrMax={thresholds.hrMax}
                  spo2Min={thresholds.spo2Min}
                  hasData={hasReceivedData}
                />
              </div>

              {/* 4. Activity Timers (Sitting, Moving, Bad Posture, Continuous) */}
              {(() => {
                const counterSourceValue: CounterSource = isSimulating
                  ? 'SIMULATION'
                  : hasAuthoritativePiTimeSource
                  ? isPiCounterFresh && isPiOnline
                    ? 'PI'
                    : 'PAUSED'
                  : isPiOnline && isTelemetryFresh && isFaceSessionVerified && !telemetry.isStale
                  ? 'WEB_FALLBACK'
                  : 'PAUSED';

                const pauseReasonValue =
                  counterSourceValue !== 'PAUSED'
                    ? null
                    : !isPiOnline
                    ? `Pi ngoại tuyến (quá ${piOfflineTimeoutSec}s chưa có heartbeat)`
                    : hasAuthoritativePiTimeSource && !isPiCounterFresh
                    ? 'office_health_time/{uid} từ Pi chưa cập nhật mới'
                    : !isFaceSessionVerified
                    ? `Chờ xác thực khuôn mặt (${faceSessionStatus || 'WAIT_LOGIN'})`
                    : !isTelemetryFresh || telemetry.isStale
                    ? `Gói telemetry cũ quá ${telemetryFreshnessSec}s`
                    : telemetry.postureStatus === -1
                    ? 'Trạng thái tư thế đang -1 (chờ xác nhận / lỗi camera)'
                    : null;

                const counterStatus = deriveSystemUiStatus({
                  isSimulating,
                  isQuotaExceeded,
                  connectionStatus: deviceConnectionStatus,
                  isFirebaseConnected: isConnected,
                  isPiOnline,
                  isTelemetryFresh,
                  isFaceSessionVerified,
                  isStopped: isPiStopped,
                  assignedDevice,
                });

                const debugPanelData: TelemetryDebugData = {
                  uid: currentUser?.id || null,
                  assignedDevice: assignedDevice || rawUserDevice || null,
                  assignmentVerificationState,
                  isQuotaExceeded,
                  isFirebaseConnected: isConnected,
                  deviceConnectionStatus,
                  systemUiStatus: counterStatus.uiStatus,
                  isSimulating,
                  isPiOnline,
                  isTelemetryFresh,
                  isFaceVerified: isFaceSessionVerified,
                  faceSessionStatus,
                  piSessionId,
                  isPiCounterFresh,
                  counterSource: counterSourceValue,
                  piOfflineTimeoutSec,
                  telemetryFreshnessSec,
                  lastPiHeartbeatMs,
                  lastTelemetryPacketMs,
                  lastPiCounterUpdatedMs,
                  docPath: assignedDevice ? `devices/${assignedDevice}` : 'unassigned',
                  rawPostureStatus: telemetry.rawPostureStatus ?? telemetry.postureStatus,
                  normalizedPostureStatus: telemetry.postureStatus,
                  rawTrackingActive: telemetry.rawTrackingActive ?? telemetry.trackingActive,
                  normalizedTrackingActive: telemetry.trackingActive,
                  inZone: telemetry.inZone,
                  longSittingAlert: Boolean(effectiveTelemetry.longSittingAlert),
                  currentVietnamDateKey,
                  lastTimerTickMs,
                  pauseReason: pauseReasonValue,
                  listenerInitTimeMs,
                  listenerInitCount,
                  listenerTeardownCount,
                  heartbeatResetCount,
                  lastHeartbeatResetReason,
                  snapshotsReceived,
                  snapshotsAccepted,
                  snapshotsRejected,
                  lastRejectionReason,
                  lastAudioEvent,
                  lastAudioReason,
                };

                return (
                  <div className={`w-full space-y-4 ${mobileActiveTab !== 'all' && mobileActiveTab !== 'timers' ? 'hidden sm:block' : 'block'}`}>
                    <TimeCounters
                      timeStats={timeStats}
                      thresholds={thresholds}
                      onResetTimers={handleResetTimers}
                      hasData={hasReceivedData}
                      longSittingAlert={Boolean(effectiveTelemetry.longSittingAlert)}
                      postureStatus={effectiveTelemetry.postureStatus}
                      nextStandReminderAt={effectiveTelemetry.nextStandReminderAt}
                      nextStandReminderInSec={effectiveTelemetry.nextStandReminderInSec}
                      isSimulating={isSimulating}
                      isPiOnline={isPiOnline}
                      isTelemetryFresh={isTelemetryFresh}
                      isFaceVerified={isFaceSessionVerified}
                      isWaitLogin={!isSimulating && !isFaceSessionVerified}
                      isStopped={isPiStopped}
                      deviceConnectionStatus={deviceConnectionStatus}
                      isPiCounterFresh={isPiCounterFresh}
                      counterSource={counterSourceValue}
                      hasTodayPiData={hasTodayPiData}
                      waitingForTodayData={waitingForTodayData}
                      lastPiSyncAt={lastPiTimeSyncAt ?? lastUpdate}
                    />
                    <TelemetryDebugPanel
                      data={debugPanelData}
                      isOpen={isDebugPanelOpen}
                      onToggle={() => setIsDebugPanelOpen(prev => !prev)}
                    />
                  </div>
                );
              })()}

              {/* 5. Quick Access Card to AI Prediction & Data Exploitation Hub */}
              <div className="p-4 sm:p-5 rounded-2xl glass-panel flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-[#B2F5BE] text-slate-900 border-2 border-slate-800 shadow-[0_2px_0_#1E293B] flex items-center justify-center shrink-0">
                    <BrainCircuit className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight">
                      AI Dự Đoán Sức Khỏe &amp; Tối Ưu Ngưỡng Pi 4
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed font-medium">
                      Dự báo nguy cơ cổ/thắt lưng 2 giờ tới, theo dõi sinh hiệu theo giờ, tạo nhắc nhở 1 chạm và tối ưu ngưỡng Pi 4 tự động.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMainNavTab('ai_predict')}
                  className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl tactile-btn-primary text-xs sm:text-sm font-extrabold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Mở Phân Tích &amp; Dự Báo AI
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: AI PREDICTION */}
          {mainNavTab === 'ai_predict' && currentUser && (
            <AIPredictionHub
              currentUser={currentUser}
              isManager={isManager}
              allUsers={allRegisteredUsers}
              telemetry={effectiveTelemetry}
              history={history}
              timeStats={timeStats}
              thresholds={thresholds}
              ohpsData={ohpsData}
              tasks={userTasks}
              onApplyThresholds={saveThresholdsForPi}
              onCreateTask={handleCreateTaskFromAI}
              onOpenSettingsModal={() => {
                if (!isManager) return;
                setThresholdTargetUserId(currentUser?.id || '');
                setIsSettingsModalOpen(true);
              }}
            />
          )}

          {/* TAB 3: HISTORY AUDIT LOGS (Nhật ký dữ liệu) */}
          {mainNavTab === 'logs' && (
            <div className="space-y-4 sm:space-y-6">
              {/* Informative Header Card */}
              <div className="p-4 sm:p-5 rounded-2xl glass-panel border border-white/60 shadow-lg">
                <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-sky-50 text-sky-600 border border-sky-200 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5 text-sky-600" />
                    </div>
                    <div>
                      <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                        Nhật Ký Dữ Liệu & Lịch Sử Đo Đạc
                      </h2>
                      <p className="text-xs sm:text-sm text-slate-500 mt-0.5 leading-relaxed">
                        Tổng hợp lịch sử bản ghi telemetry (Nhịp tim, SpO2, Tư thế ngồi, Thời gian) được đồng bộ thời gian thực từ Raspberry Pi 4 lên Firebase Firestore.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="px-3 py-1 rounded-xl glass-subcard text-slate-700 text-xs font-mono font-bold border">
                      Tổng số bản ghi: {history.length}
                    </span>
                  </div>
                </div>
              </div>

              {/* Full Width History Audit Logs */}
              <HistoryLogs
                history={history}
                currentUser={currentUser}
                selectedAccountFilter={selectedHistoryAccount}
                onSelectAccountFilter={setSelectedHistoryAccount}
                onClearHistory={handleClearHistory}
                onDeleteSingleLog={handleDeleteSingleLog}
                onRefreshHistory={handleRefreshHistory}
                isSyncing={isSyncingHistory}
                isManager={isManager}
                onOpenSupabase={() => setIsSupabaseModalOpen(true)}
                supabaseConfig={supabaseConfig}
                onToggleSupabase={handleToggleSupabaseConnection}
              />
            </div>
          )}

          {/* TAB 4: TASKS & NOTIFICATIONS (Giao việc & Task) */}
          {mainNavTab === 'tasks' && (
            <div className="space-y-4 sm:space-y-6">
              {/* Header Card */}
              <div className="p-4 sm:p-5 rounded-2xl glass-panel border border-white/60 shadow-lg flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center shrink-0">
                    <Bell className="w-5 h-5 text-amber-600" />
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                      Giao Việc & Nhắc Nhở Nhiệm Vụ
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                      Danh sách các nhiệm vụ, bài tập công thái học hoặc cảnh báo được quản lý phân công cho tài khoản của bạn.
                    </p>
                  </div>
                </div>

                {isManager && (
                  <button
                    onClick={() => setIsUserManagementOpen(true)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl tactile-btn-primary font-extrabold text-xs sm:text-sm cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Tạo Task Mới</span>
                  </button>
                )}
              </div>

              {/* Task Cards List */}
              {userTasks.length === 0 ? (
                <div className="p-12 text-center rounded-2xl glass-panel border border-white/60 shadow-lg">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center justify-center mx-auto mb-3">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">Không có nhiệm vụ nào cần xử lý</h3>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                    Tất cả nhiệm vụ và bài tập nhắc nhở sức khỏe đã được hoàn thành. Hãy duy trì tư thế ngồi thẳng lưng!
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {userTasks.map(task => {
                    const isCompleted = task.status === 'completed';
                    const isUrgent = task.priority === 'urgent';
                    const isHigh = task.priority === 'high';

                    return (
                      <div
                        key={task.id}
                        className={`p-4 sm:p-5 rounded-2xl glass-panel border border-white/60 shadow-lg transition-all ${
                          isCompleted
                            ? 'opacity-75'
                            : isUrgent
                            ? 'ring-2 ring-rose-400/80'
                            : isHigh
                            ? 'ring-1 ring-amber-400/80'
                            : ''
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3 mb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                isUrgent
                                  ? 'bg-rose-100 text-rose-800'
                                  : isHigh
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-sky-100 text-sky-800'
                              }`}
                            >
                              {task.priority === 'urgent' ? 'Khẩn cấp' : task.priority === 'high' ? 'Ưu tiên cao' : 'Bình thường'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                isCompleted
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : task.status === 'acknowledged'
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {isCompleted ? '✓ Đã hoàn thành' : task.status === 'acknowledged' ? 'Đang thực hiện' : 'Chờ xử lý'}
                            </span>
                          </div>

                          <span className="text-[11px] text-slate-400 font-mono">
                            {new Date(task.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>

                        <h4 className={`text-sm sm:text-base font-bold text-slate-900 ${isCompleted ? 'line-through text-slate-400' : ''}`}>
                          {task.title}
                        </h4>
                        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                          {task.content}
                        </p>

                        <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                          <span className="text-[11px]">
                            {task.isPersonal || task.senderId === currentUser.id ? (
                              <span className="text-slate-500 font-medium">Phân loại: <b className="text-slate-700">Nhiệm vụ cá nhân tự tạo</b></span>
                            ) : (
                              <span>Giao bởi: <b className="text-indigo-700">{task.senderName || 'Quản trị viên'}</b></span>
                            )}
                          </span>

                          {!isCompleted && (
                            <div className="flex items-center gap-2">
                              {task.status === 'pending' && (
                                <button
                                  onClick={() => handleAcknowledgeTask(task.id)}
                                  className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 hover:bg-sky-100 transition cursor-pointer"
                                >
                                  Tiếp nhận
                                </button>
                              )}
                              <button
                                onClick={() => handleCompleteTask(task.id)}
                                className="px-3 py-1 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 transition cursor-pointer flex items-center gap-1 shadow-2xs"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Hoàn thành</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: ADMIN DASHBOARD (Danh mục quản trị) */}
          {mainNavTab === 'admin_overview' && (
            isManager && currentUser ? (
              <AdminDashboard
                currentUser={currentUser}
                firebaseConfig={firebaseConfig}
                currentTelemetry={telemetry}
                isSimulating={isSimulating}
                history={history as any}
                onOpenUserManagementModal={() => setIsUserManagementOpen(true)}
                onOpenTaskModalWithUser={(_user) => {
                  setIsUserManagementOpen(true);
                }}
                onViewUserHistory={(user) => {
                  setSelectedHistoryAccount(user.id);
                  setMainNavTab('logs');
                }}
                onWipeAllData={async () => {
                  await clearFirebaseTelemetry(firebaseConfig);
                  if (currentUser) {
                    await clearFirebaseHistory(firebaseConfig, currentUser.id, false, currentUser.email);
                    await clearSupabaseHistory(currentUser.id, currentUser.email);
                    clearLocalHistoricalRecords(currentUser.id, currentUser.email);
                    setHistory(prev => prev.filter(i => {
                      const uId = i.userId || (i as any).user_id;
                      const uEmail = (i.userEmail || '').toLowerCase();
                      return uId !== currentUser.id && uEmail !== (currentUser.email || '').toLowerCase();
                    }));
                  }
                }}
              />
            ) : (
              <div className="p-8 rounded-2xl glass-panel border border-white/60 text-center space-y-4 max-w-lg mx-auto my-12 shadow-lg">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center">
                  <Shield className="w-7 h-7 text-amber-600" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-bold text-slate-900">Khu Vực Dành Riêng Cho Quản Trị Viên</h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Tài khoản của bạn ({currentUser.fullName}) có vai trò <b>Nhân viên</b> nên không có quyền truy cập Danh mục quản trị hệ thống.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMainNavTab('overview')}
                  className="px-4 py-2 rounded-xl text-xs font-extrabold tactile-btn-primary cursor-pointer"
                >
                  Quay Lại Trang Chủ
                </button>
              </div>
            )
          )}
        </main>

        {/* Footer (Synchronized with Tactile Clean Design) */}
        <footer className="border-t-2 border-slate-800 bg-white py-4 sm:py-5 text-center text-xs text-slate-600 mt-auto">
          <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="font-semibold text-slate-700">© Hệ Thống Theo Dõi Sức Khỏe &amp; Tư Thế Thông Minh • Raspberry Pi 4 IoT</p>
            {isManager ? (
              <div className="flex items-center gap-3 text-slate-700 font-semibold">
                <button onClick={() => setIsFirebaseModalOpen(true)} className="hover:text-[#16B364] transition cursor-pointer">
                  Cấu hình Firebase
                </button>
                <span>•</span>
                <button
                  onClick={() => {
                    setThresholdTargetUserId(currentUser?.id || '');
                    setIsSettingsModalOpen(true);
                  }}
                  className="hover:text-[#16B364] transition cursor-pointer"
                >
                  Ngưỡng đo cảnh báo
                </button>
                <span>•</span>
                <button onClick={() => setIsUserManagementOpen(true)} className="text-[#16B364] hover:underline font-extrabold transition cursor-pointer">
                  Quản lý tài khoản
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-slate-700 text-xs font-semibold">
                <span>Tài khoản: <b className="text-slate-900">{currentUser.fullName}</b> (Nhân viên)</span>
                <span>•</span>
                <button onClick={() => setIsProfileModalOpen(true)} className="text-[#16B364] hover:underline cursor-pointer">
                  Hồ sơ sức khỏe
                </button>
                <span>•</span>
                <button onClick={handleLogout} className="text-rose-600 hover:underline cursor-pointer">
                  Đăng xuất
                </button>
              </div>
            )}
          </div>
        </footer>
      </div>

      {/* Floating Ergonomic Health Assistant Chatbot */}
      {currentUser && (
        <HealthChatbot
          telemetry={telemetry}
          role={currentUser.role}
          sittingSeconds={timeStats.sittingSeconds}
          badPostureSeconds={timeStats.badPostureSeconds}
          hasData={hasReceivedData}
          userName={currentUser.fullName}
          userId={currentUser.id}
          history={history}
          timeStats={timeStats}
          allUsers={allRegisteredUsers}
          isOpen={isChatbotOpen}
          onOpenChange={setIsChatbotOpen}
          initialSelectedMemberId={targetChatbotMemberId}
          thresholds={thresholds}
          ohpsData={ohpsData}
          tasks={userTasks}
          userProfile={currentUser}
          onApplyThresholds={(next, targetUid) =>
            saveThresholdsForUser(
              targetUid && targetUid !== 'all' && isManager
                ? targetUid
                : targetChatbotMemberId !== 'all' && isManager
                ? targetChatbotMemberId
                : currentUser.id,
              next
            )
          }
          onCreateTask={handleCreateTaskFromAI}
        />
      )}

      {/* On-screen Realtime Task & Broadcast Notification Banner */}
      <UserTaskAlertBanner
        notifications={taskNotifications}
        currentUser={currentUser}
        firebaseConfig={firebaseConfig}
      />

      {/* User Health Profile Modal (Age, Weight, Height, Target Metrics) */}
      <UserProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        currentUser={currentUser}
        onUpdateUser={(updated) => {
          saveCurrentUserLocal(updated);
          trackSetCurrentUser();
          setCurrentUser(updated);
          try {
            const adaptive = calculateAdaptiveThresholds(updated);
            saveThresholdsForPi(adaptive.thresholds).catch(() => {
              setThresholds(adaptive.thresholds);
            });
          } catch {}
        }}
        onOpenUserManagement={() => setIsUserManagementOpen(true)}
      />

      {/* Admin User Management Modal (List of logged-in accounts, role assignment, and task assignments) */}
      {isManager && (
        <UserManagementModal
          isOpen={isUserManagementOpen}
          onClose={() => setIsUserManagementOpen(false)}
          currentUser={currentUser}
          firebaseConfig={firebaseConfig}
          onQueryUserChatbot={(uid) => {
            setTargetChatbotMemberId(uid);
            setIsChatbotOpen(true);
          }}
          onOpenUserThresholds={(uid) => {
            setThresholdTargetUserId(uid);
            setIsSettingsModalOpen(true);
          }}
        />
      )}

      {/* Supabase Connection & Time-Series Analytics Modal */}
      <SupabaseModal
        isOpen={isSupabaseModalOpen}
        onClose={() => setIsSupabaseModalOpen(false)}
        currentUser={currentUser}
        onNavigateToAdminQuery={() => setMainNavTab('admin_overview')}
        onConfigSaved={(cfg) => setSupabaseConfig(cfg)}
      />

      {/* Wallpaper & Glassmorphism Customizer Modal */}
      <WallpaperModal
        isOpen={isWallpaperModalOpen}
        onClose={() => setIsWallpaperModalOpen(false)}
        currentWallpaperUrl={dashboardWallpaper}
        onSelectWallpaper={handleSelectWallpaper}
        blurIntensity={wallpaperBlur}
        onChangeBlur={handleChangeBlur}
        overlayOpacity={wallpaperOpacity}
        onChangeOpacity={handleChangeOpacity}
        glassTone={glassTone}
        onChangeGlassTone={handleChangeGlassTone}
        cardOpacity={cardOpacity}
        onChangeCardOpacity={handleChangeCardOpacity}
        onResetDefaults={handleResetWallpaperDefaults}
      />

      {/* Modal Chi Tiết Điểm Năng Suất (OHPS) */}
      <OHPSDetailModal
        isOpen={isOHPSModalOpen}
        onClose={() => setIsOHPSModalOpen(false)}
        ohpsData={ohpsData}
        userName={currentUser?.fullName || currentUser?.username}
        userId={currentUser?.id}
        historyLogs={history}
        onOpenSupabaseConfig={() => setIsSupabaseModalOpen(true)}
        onRefreshFromSupabase={refreshSupabaseOHPS}
        isFromSupabase={Boolean(supabaseOHPSRecord)}
        isAdmin={currentUser?.role === 'admin'}
      />

      {/* Modals (Only Manager has access) */}
      {isManager && (
        <>
          <FirebaseConfigModal
            isOpen={isFirebaseModalOpen}
            onClose={() => setIsFirebaseModalOpen(false)}
            config={firebaseConfig}
            onSaveConfig={handleSaveFirebaseConfig}
            isConnected={isConnected}
          />

          <AlertSettingsModal
            isOpen={isSettingsModalOpen}
            onClose={() => setIsSettingsModalOpen(false)}
            thresholds={thresholds}
            onSave={saveThresholdsForPi}
            currentUser={currentUser}
            allUsers={allRegisteredUsers}
            isManager={isManager}
            initialTargetUserId={thresholdTargetUserId}
            onSaveForUser={saveThresholdsForUser}
          />
        </>
      )}
    </div>
  );
}
