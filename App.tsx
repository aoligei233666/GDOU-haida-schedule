import { Ionicons } from '@expo/vector-icons';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { Component, ErrorInfo, ReactNode, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import appConfig from './app.json';
import { EphemeralSyncModal } from './src/components/EphemeralSyncModal';
import { InAppUpdateModal } from './src/components/InAppUpdateModal';
import {
  buildSampleGdouData,
  getDefaultTermStartDateForTerm,
  matchCampusPresetByName,
} from './src/constants/gdouTimetable';
import { AlarmsScreen } from './src/screens/AlarmsScreen';
import { ExamsScreen } from './src/screens/ExamsScreen';
import { GradesScreen } from './src/screens/GradesScreen';
import { ScheduleScreen } from './src/screens/ScheduleScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import {
  cancelAllScheduledAlarms,
  initializeAlarmEngine,
  mergeAlarmsIdempotently,
} from './src/services/alarmService';
import { buildSamplePartnerSchedule } from './src/services/coupleShareCodec';
import { AuxiliarySyncJob, SyncResult } from './src/services/gdouAuth';
import { syncNativeWidgetsAndLiveStatus } from './src/services/nativeWidgetBridge';
import {
  confirmActiveOtaBootIfNeeded,
  getEffectiveRunningVersion,
} from './src/services/otaUpdateService';
import {
  hydrateCachedRemoteCalendar,
  refreshRemoteCampusCalendar,
} from './src/services/remoteCalendarService';
import { computeScheduleDiff } from './src/services/scheduleDiff';
import {
  buildTermArchiveKey,
  clearAllLocalData,
  createInitialAppData,
  loadPersistedData,
  mergeCourseCustomizations,
  savePersistedData,
  snapshotActiveTermToArchive,
  switchToArchivedTerm,
} from './src/services/storageService';
import { checkForAppUpdate, normalizeVersionTag, UpdateCheckResult } from './src/services/updateService';
import { COLORS } from './src/theme/colors';
import { AppThemeProvider, useAppTheme } from './src/theme/ThemeContext';
import {
  AlarmRule,
  AppSettings,
  CampusCourseSearchQuery,
  CoupleScheduleProfile,
  CourseItem,
  EmptyClassroomQueryParams,
  ExamItem,
  PersistedAppData,
} from './src/types/models';

type TabKey = 'schedule' | 'exams' | 'grades' | 'alarms' | 'settings';

const NATIVE_APP_VERSION = appConfig.expo.version;
const NATIVE_APP_BUILD =
  Platform.OS === 'ios'
    ? String(appConfig.expo.ios.buildNumber)
    : String(appConfig.expo.android.versionCode);
const APP_DISTRIBUTION = (process.env.EXPO_PUBLIC_APP_DISTRIBUTION || 'sideload').toLowerCase();
const IS_APPLE_OFFICIAL_STORE =
  Platform.OS === 'ios' && (APP_DISTRIBUTION === 'testflight' || APP_DISTRIBUTION === 'appstore');
const IOS_APP_STORE_ID = (process.env.EXPO_PUBLIC_IOS_APP_STORE_ID || '').trim();

void SplashScreen.preventAutoHideAsync().catch(() => {});

const TABS: {
  key: TabKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}[] = [
  { key: 'schedule', label: '课表', icon: 'calendar-outline', activeIcon: 'calendar' },
  { key: 'exams', label: '考试', icon: 'school-outline', activeIcon: 'school' },
  { key: 'grades', label: '绩点学分', icon: 'ribbon-outline', activeIcon: 'ribbon' },
  { key: 'alarms', label: '闹钟日历', icon: 'alarm-outline', activeIcon: 'alarm' },
  { key: 'settings', label: '关于设置', icon: 'information-circle-outline', activeIcon: 'information-circle' },
];

class RootErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string; resetKey: number }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', resetKey: 0 };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn('RootErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorBoundary}>
          <Text style={styles.errorBoundaryTitle}>海大课表遇到异常已自动恢复保护</Text>
          <Text style={styles.errorBoundaryDesc}>{this.state.message}</Text>
          <TouchableOpacity
            style={styles.errorBoundaryBtn}
            onPress={() =>
              this.setState((prev) => ({
                hasError: false,
                message: '',
                resetKey: prev.resetKey + 1,
              }))
            }
          >
            <Text style={styles.errorBoundaryBtnText}>重新加载页面</Text>
          </TouchableOpacity>
          <Text style={styles.errorBoundaryFooter}>powered by 种果仁</Text>
        </View>
      );
    }
    return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
  }
}

function MainApp() {
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>('schedule');
  const [visitedTabs, setVisitedTabs] = useState<Record<TabKey, boolean>>({
    schedule: true,
    exams: false,
    grades: false,
    alarms: false,
    settings: false,
  });
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [updateModalVisible, setUpdateModalVisible] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<UpdateCheckResult | null>(null);
  const autoUpdateCheckedRef = useRef(false);
  const [syncTargetMode, setSyncTargetMode] = useState<{
    target: 'self' | 'partner' | 'empty_classroom' | 'campus_search';
    partnerNickname: string;
    job?: AuxiliarySyncJob;
  }>({ target: 'self', partnerNickname: 'TA' });
  const [appData, setAppData] = useState<PersistedAppData>(() => createInitialAppData());

  // Tracks user-initiated mutations so useEffect persists outside React's state updater
  const dirtyVersionRef = useRef(0);
  const savedVersionRef = useRef(0);

  useEffect(() => {
    let mounted = true;
    const calendarController = new AbortController();
    (async () => {
      try {
        await initializeAlarmEngine();
      } catch (err) {
        console.warn('Alarm init warning:', err);
      }
      try {
        await hydrateCachedRemoteCalendar();
      } catch {
        // Non-fatal offline fallback
      }
      try {
        const loaded = await loadPersistedData();
        if (!mounted) return;
        setAppData(loaded);
        setReady(true);
        void refreshRemoteCampusCalendar(calendarController.signal).catch(() => {});
      } catch {
        if (mounted) setLoadFailed(true);
      } finally {
        if (mounted) void SplashScreen.hideAsync().catch(() => {});
      }
    })();
    return () => {
      mounted = false;
      calendarController.abort();
    };
  }, [loadAttempt]);

  useEffect(() => {
    if (ready) confirmActiveOtaBootIfNeeded();
  }, [ready]);

  // Side-effect safe persistence outside setState updater (StrictMode compliant)
  useEffect(() => {
    if (!ready) return;
    const versionToSave = dirtyVersionRef.current;
    if (versionToSave === savedVersionRef.current) return;

    let cancelled = false;
    void savePersistedData(appData)
      .then(() => {
        if (!cancelled) {
          savedVersionRef.current = versionToSave;
        }
      })
      .catch((err) => {
        if (!cancelled) {
          Alert.alert(
            '本地保存失败',
            `无法写入本地存储：${err instanceof Error ? err.message : String(err)}`
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [appData, ready]);

  // Auto-sync sanitized today's schedule to Android AppWidget, Android Ongoing Notification,
  // iOS WidgetKit, and iOS Dynamic Island Live Activity whenever data changes or app returns to foreground.
  useEffect(() => {
    if (!ready) return;
    const refresh = () => {
      void syncNativeWidgetsAndLiveStatus(
        appData.courses,
        appData.exams,
        appData.settings,
        appData.termLabel
      ).catch(() => {
        console.warn('暂时无法更新桌面小组件');
      });
    };
    refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [ready, appData.courses, appData.exams, appData.settings, appData.termLabel]);

  // Silent startup version check: automatically presents centered InAppUpdateModal
  // when a newer release is published (never blocks startup or pops errors when offline).
  useEffect(() => {
    if (!ready || autoUpdateCheckedRef.current) return;
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;

    const ac = new AbortController();
    const timer = setTimeout(() => {
      if (autoUpdateCheckedRef.current) return;
      autoUpdateCheckedRef.current = true;
      const runningVer = getEffectiveRunningVersion(NATIVE_APP_VERSION);
      void checkForAppUpdate(runningVer, Platform.OS, { signal: ac.signal, timeoutMs: 8_000 })
        .then((res) => {
          if (ac.signal.aborted || !res.hasUpdate) return;
          const dismissed = normalizeVersionTag(appData.settings.dismissedUpdateVersion || '');
          if (dismissed && dismissed === normalizeVersionTag(res.latestVersion)) {
            return;
          }
          setPendingUpdate(res);
          setUpdateModalVisible(true);
        })
        .catch(() => {
          // Silent on offline / campus rate-limit / timeout
        });
    }, 1_800);

    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [ready, appData.settings.dismissedUpdateVersion]);

  // P2.1 Handle incoming `gdouschedule://` deep links from Android/iOS Home Widgets & Live Activity
  useEffect(() => {
    const routeDeepLink = (rawUrl?: string | null) => {
      if (!rawUrl) return;
      const lower = rawUrl.toLowerCase();
      if (!lower.startsWith('gdouschedule://')) return;
      const target = lower.replace(/^gdouschedule:\/\//, '').split(/[/?#]/)[0];
      const validTabs: TabKey[] = ['schedule', 'exams', 'grades', 'alarms', 'settings'];
      if (validTabs.includes(target as TabKey)) {
        const tab = target as TabKey;
        setActiveTab(tab);
        setVisitedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }));
      }
    };
    void Linking.getInitialURL().then(routeDeepLink).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => routeDeepLink(url));
    return () => sub.remove();
  }, []);

  const mutateAppData = (updater: (prev: PersistedAppData) => PersistedAppData) => {
    dirtyVersionRef.current += 1;
    setAppData(updater);
  };

  const handleSelectTab = (key: TabKey) => {
    setActiveTab(key);
    setVisitedTabs((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const handleOpenSelfSync = () => {
    setSyncTargetMode({ target: 'self', partnerNickname: 'TA', job: { kind: 'full_sync' } });
    setSyncModalOpen(true);
  };

  const handleOpenPartnerSync = (partnerNickname: string) => {
    setSyncTargetMode({
      target: 'partner',
      partnerNickname: partnerNickname.trim() || 'TA',
      job: { kind: 'full_sync' },
    });
    setSyncModalOpen(true);
  };

  const handleRequestEmptyClassroomQuery = (params: EmptyClassroomQueryParams) => {
    setSyncTargetMode({
      target: 'empty_classroom',
      partnerNickname: 'TA',
      job: { kind: 'empty_classroom', params },
    });
    setSyncModalOpen(true);
  };

  const handleRequestCampusCourseSearch = (query: CampusCourseSearchQuery) => {
    setSyncTargetMode({
      target: 'campus_search',
      partnerNickname: 'TA',
      job: { kind: 'campus_search', query },
    });
    setSyncModalOpen(true);
  };

  const handleSyncSuccess = (result: SyncResult) => {
    const { receipt } = result;
    const allVerified = Boolean(
      receipt.credentialsPurged &&
        receipt.sessionLoggedOut &&
        receipt.storageCleaned &&
        receipt.cookiesFlushed
    );
    const logoutText = receipt.sessionLoggedOut
      ? '教务与统一认证会话已通过 HTTP 校验注销。'
      : `远端注销仅确认 ${receipt.logoutDetails?.succeeded ?? 0}/${
          receipt.logoutDetails?.attempted ?? 0
        } 项（可能因网络超时），建议留意官网登录状态。`;
    const purgeText =
      receipt.credentialsPurged && receipt.storageCleaned && receipt.cookiesFlushed
        ? '本地未保存任何账号密码，WebStorage 与临时 Cookie 均已校验清理。'
        : `本地清理状态：凭据释放=${receipt.credentialsPurged ? '已校验' : '未确认'} · 存储清理=${
            receipt.storageCleaned ? '已校验' : '未确认'
          } · Cookie冲洗=${receipt.cookiesFlushed ? '已校验' : '未确认'}。`;
    const receiptText = allVerified ? '会话注销和本地清理均已核验。' : logoutText + purgeText;

    // Auxiliary Job A: Empty classroom live query (never alters schedule/grades)
    if (syncTargetMode.target === 'empty_classroom') {
      if (result.emptyClassroomSnapshot) {
        const snap = result.emptyClassroomSnapshot;
        mutateAppData((prev) => ({
          ...prev,
          emptyClassroomSnapshot: snap,
          lastSyncReceipt: result.receipt,
        }));
        Alert.alert(
          '空教室无痕查询完成',
          `共查到 ${snap.rooms.length} 间可用空闲教室（第 ${snap.params.week} 周 · 周${snap.params.dayOfWeek} · 第 ${snap.params.sections.join(',')} 节）。\n请重新点开课表页顶部「空教室」查看并筛选。\n${receiptText}`
        );
      }
      return;
    }

    // Auxiliary Job B: Campus-wide / teacher / class course search
    if (syncTargetMode.target === 'campus_search') {
      if (result.campusSearchResult) {
        const res = result.campusSearchResult;
        mutateAppData((prev) => ({
          ...prev,
          campusSearchHistory: res,
          lastSyncReceipt: result.receipt,
        }));
        Alert.alert(
          '全校课表检索完成',
          `共命中 ${res.courses.length} 条开课记录。\n请重新点开课表页顶部「蹭课搜课」查看详情并一键加入旁听。\n${receiptText}`
        );
      }
      return;
    }

    // Partner-only ephemeral sync: saves ONLY partner's courses into `coupleSchedule`
    if (syncTargetMode.target === 'partner') {
      const nickname = syncTargetMode.partnerNickname || 'TA';
      const alignedStart =
        getDefaultTermStartDateForTerm(result.academicYear, result.semesterCode) ||
        appData.settings.termStartDate;

      mutateAppData((prev) => ({
        ...prev,
        coupleSchedule: {
          partnerName: nickname,
          termLabel: result.termLabel,
          termStartDate: alignedStart,
          courses: result.courses.map((c) => ({ ...c, ownerTag: 'partner' })),
          updatedAtIso: result.receipt.syncedAtIso,
        },
        lastSyncReceipt: result.receipt,
      }));

      Alert.alert(
        '💕 TA 的课表无痕拉取成功',
        `已绑定「${nickname}」的 ${result.courses.length} 项课程排课（不影响你自己的课表与成绩）。\n${receiptText}`
      );
      return;
    }

    const isSameTermSync =
      appData.courses.length > 0 &&
      appData.academicYear === result.academicYear &&
      appData.semesterCode === result.semesterCode;
    const diffReport = isSameTermSync
      ? computeScheduleDiff(
          appData.courses,
          result.courses,
          result.termLabel,
          result.receipt.syncedAtIso
        )
      : null;

    mutateAppData((prev) => {
      const nextArchives = snapshotActiveTermToArchive(prev);
      const termChanged =
        prev.academicYear !== result.academicYear ||
        prev.semesterCode !== result.semesterCode ||
        prev.courses.length === 0;
      const targetKey = buildTermArchiveKey(result.academicYear, result.semesterCode);
      const priorCoursesForTerm = termChanged
        ? (nextArchives[targetKey]?.courses ?? [])
        : prev.courses;
      const manualCourses = priorCoursesForTerm.filter((c) => c.isManual);
      const priorExamsForTerm = termChanged ? (nextArchives[targetKey]?.exams ?? []) : prev.exams;
      const manualExams = priorExamsForTerm.filter((e) => e.isManual);
      const mergedOfficialCourses = mergeCourseCustomizations(priorCoursesForTerm, result.courses);

      const nextSettings: AppSettings = { ...prev.settings };

      // 1. Apply authoritative section bell schedule fetched from 正方 /kbcx/xskbcx_cxRjc.html when available
      if (result.syncedPeriods && result.syncedPeriods.length >= 8) {
        nextSettings.customPeriods = result.syncedPeriods;
        nextSettings.campusPreset = 'custom';
      } else if (prev.settings.campusPreset !== 'custom') {
        const matchedPreset = matchCampusPresetByName(
          result.detectedCampus || result.courses.find((c) => c.campus)?.campus
        );
        if (matchedPreset) {
          nextSettings.campusPreset = matchedPreset;
        }
      }

      // 2. Align termStartDate automatically whenever the synced term changes (or first sync)
      if (termChanged) {
        const alignedMonday = getDefaultTermStartDateForTerm(
          result.academicYear,
          result.semesterCode
        );
        if (alignedMonday) {
          nextSettings.termStartDate = alignedMonday;
        }
      }

      const combinedCourses = [...mergedOfficialCourses, ...manualCourses];
      const combinedExams = result.examQueryFailed ? priorExamsForTerm : [...result.exams, ...manualExams];
      nextArchives[targetKey] = {
        termKey: targetKey,
        termLabel: result.termLabel,
        academicYear: result.academicYear,
        semesterCode: result.semesterCode,
        termStartDate: nextSettings.termStartDate,
        courses: combinedCourses,
        exams: combinedExams,
        updatedAtIso: result.receipt.syncedAtIso,
      };

      return {
        ...prev,
        courses: combinedCourses,
        exams: combinedExams,
        grades: result.grades.length > 0 ? result.grades : prev.grades,
        graduationAudit: result.graduationAudit ?? prev.graduationAudit,
        emptyClassroomSnapshot: result.emptyClassroomSnapshot ?? prev.emptyClassroomSnapshot,
        lastScheduleDiff: termChanged ? null : (diffReport ?? prev.lastScheduleDiff),
        termLabel: result.termLabel,
        academicYear: result.academicYear,
        semesterCode: result.semesterCode,
        termArchives: nextArchives,
        lastSyncedAt: result.receipt.syncedAtIso,
        lastSyncReceipt: result.receipt,
        settings: nextSettings,
      };
    });

    const diffLine =
      diffReport && diffReport.entries.length > 0
        ? `\n• 课表变动 Diff：检测到 ${diffReport.entries.length} 处变动（已在课表顶部高亮提示）`
        : '';
    const auditLine =
      result.graduationAudit?.source === 'official_zf_curriculum'
        ? '\n• 培养方案学分：已同步官方学业核对进度'
        : '';
    const warningBlock =
      receipt.warnings && receipt.warnings.length > 0
        ? `\n\n注意事项：\n• ${receipt.warnings.slice(0, 3).join('\n• ')}`
        : '';

    Alert.alert(
      allVerified ? '同步完成 · 已核验注销' : '同步完成 · 请留意回执',
      `成功拉取：\n• 课程安排：${result.courses.length} 项\n• 考试日程：${result.examQueryFailed ? '未更新，保留原记录' : result.exams.length + ' 场'}\n• 成绩与学分：${result.grades.length} 门${auditLine}${diffLine}\n（${result.termLabel}）\n\n${logoutText}\n${purgeText}${warningBlock}`
    );
  };

  const handleLoadSample = () => {
    const sample = buildSampleGdouData();
    const samplePartner = buildSamplePartnerSchedule(
      sample.termLabel,
      appData.settings.termStartDate
    );
    mutateAppData((prev) => ({
      ...prev,
      courses: sample.courses,
      exams: sample.exams,
      grades: sample.grades,
      coupleSchedule: prev.coupleSchedule ?? samplePartner,
      termLabel: sample.termLabel,
    }));
  };

  const handleSaveCoupleSchedule = (profile: CoupleScheduleProfile | null) => {
    mutateAppData((prev) => ({
      ...prev,
      coupleSchedule: profile,
    }));
  };

  const handleAddManualCourse = (course: CourseItem) => {
    mutateAppData((prev) => ({
      ...prev,
      courses: [...prev.courses, course],
    }));
  };

  const handleUpdateCourse = (updated: CourseItem) => {
    mutateAppData((prev) => {
      const nextCourses = prev.courses.map((c) => (c.id === updated.id ? updated : c));
      const key = buildTermArchiveKey(prev.academicYear, prev.semesterCode);
      const nextArchives = { ...(prev.termArchives ?? {}) };
      if (nextArchives[key]) {
        nextArchives[key] = { ...nextArchives[key], courses: nextCourses };
      }
      return {
        ...prev,
        courses: nextCourses,
        termArchives: nextArchives,
      };
    });
  };

  const handleSwitchTermArchive = (termKey: string) => {
    mutateAppData((prev) => switchToArchivedTerm(prev, termKey));
  };

  const handleRestoreBackupData = async (restored: PersistedAppData) => {
    await savePersistedData(restored);
    savedVersionRef.current = dirtyVersionRef.current;
    setAppData(restored);
    await cancelAllScheduledAlarms().catch(() => {
      Alert.alert('请检查提醒', '数据已恢复，旧提醒可能仍然存在，请检查系统通知和闹钟。');
    });
  };

  const handleDeleteManualCourse = (courseId: string) => {
    mutateAppData((prev) => ({
      ...prev,
      courses: prev.courses.filter((c) => c.id !== courseId),
    }));
  };

  const handleAddAlarms = (newAlarms: AlarmRule[]) => {
    // The alarm service cancels superseded OS notifications after scheduling succeeds.
    mutateAppData((prev) => ({
      ...prev,
      alarms: mergeAlarmsIdempotently(prev.alarms, newAlarms).merged,
    }));
  };

  const handleReplaceAlarms = (alarms: AlarmRule[]) => {
    mutateAppData((prev) => ({
      ...prev,
      alarms,
    }));
  };

  const handleAddManualExam = (exam: ExamItem) => {
    mutateAppData((prev) => {
      const nextExams = [...prev.exams, exam];
      const key = buildTermArchiveKey(prev.academicYear, prev.semesterCode);
      const nextArchives = { ...(prev.termArchives ?? {}) };
      if (nextArchives[key]) {
        nextArchives[key] = { ...nextArchives[key], exams: nextExams };
      }
      return {
        ...prev,
        exams: nextExams,
        termArchives: nextArchives,
      };
    });
  };

  const handleDeleteExam = (examId: string) => {
    mutateAppData((prev) => {
      const nextExams = prev.exams.filter((e) => e.id !== examId);
      const key = buildTermArchiveKey(prev.academicYear, prev.semesterCode);
      const nextArchives = { ...(prev.termArchives ?? {}) };
      if (nextArchives[key]) {
        nextArchives[key] = { ...nextArchives[key], exams: nextExams };
      }
      return {
        ...prev,
        exams: nextExams,
        termArchives: nextArchives,
      };
    });
  };

  const handleDismissScheduleDiff = () => {
    mutateAppData((prev) => ({
      ...prev,
      lastScheduleDiff: prev.lastScheduleDiff
        ? { ...prev.lastScheduleDiff, dismissed: true }
        : null,
    }));
  };

  const handleSyncWidgetsNow = async () => {
    const res = await syncNativeWidgetsAndLiveStatus(
      appData.courses,
      appData.exams,
      appData.settings,
      appData.termLabel
    ).catch(() => null);
    if (!res) {
      Alert.alert('刷新失败', '无法生成或发送课表，请稍后重试。');
      return;
    }
    const iosChannelNote =
      Platform.OS === 'ios' && res.widgetSynced
        ? res.appGroupAccessible
          ? `\nApp Group 共享容器：已连通 (${res.widgetSuite || 'group'})${
              res.keychainAccessible ? '\n共享钥匙串双通道：已同步' : ''
            }`
          : res.keychainAccessible
            ? `\n共享钥匙串通道：已连通（无需 App Group，兼容侧载签名）`
            : '\n\n⚠️ 当前签名未授予 App Group 且共享钥匙串不可用，桌面小组件可能无法读取课程；请覆盖安装最新 IPA 并移除旧挂件重新添加。'
        : '';
    Alert.alert(
      '桌面小组件与实时状态已刷新',
      `桌面小组件推送：${res.widgetSynced ? '已同步（含未来 7 天滚动课表）' : '需安装含原生组件的新版安装包'}\n` +
        `常驻通知 / 灵动岛：${
          res.ongoingSynced || res.liveActivitySynced ? '已更新' : '未开启或待新版原生底座生效'
        }${iosChannelNote}`
    );
  };

  const handlePresentUpdateModal = (res: UpdateCheckResult) => {
    setPendingUpdate(res);
    setUpdateModalVisible(true);
  };

  const handleDismissUpdateVersion = (version: string) => {
    mutateAppData((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        dismissedUpdateVersion: normalizeVersionTag(version),
      },
    }));
  };

  const handleUpdateSettings = (settings: AppSettings) => {
    mutateAppData((prev) => ({
      ...prev,
      settings,
    }));
  };

  const handleClearAll = async () => {
    try {
      await clearAllLocalData();
    } catch {
      Alert.alert('清空失败', '无法清除本地存储，请检查设备存储后重试。');
      return;
    }
    savedVersionRef.current = dirtyVersionRef.current;
    setAppData(createInitialAppData());
    setLoadFailed(false);
    setReady(true);
    try {
      // With no list this also removes course assignment notifications.
      await cancelAllScheduledAlarms();
      Alert.alert('已清空', '本地课表、情侣课表、考试、成绩和闹钟数据已全部清除。');
    } catch {
      Alert.alert('本地数据已清空', '旧提醒可能仍然存在，请检查系统通知和闹钟。');
    }
  };

  if (loadFailed) {
    const retry = () => {
      setLoadFailed(false);
      setLoadAttempt((attempt) => attempt + 1);
    };
    return (
      <SafeAreaView style={styles.errorBoundary}>
        <Text style={styles.errorBoundaryTitle}>暂时无法读取本地数据</Text>
        <Text style={styles.errorBoundaryDesc}>
          已暂停保存，原记录仍保留。请先检查设备存储空间并重试。若数据已损坏，可在确认有备份后清空再导入。
        </Text>
        <TouchableOpacity style={styles.errorBoundaryBtn} onPress={retry}>
          <Text style={styles.errorBoundaryBtnText}>重新读取</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => Alert.alert(
          '清空无法读取的本地数据？',
          '将删除本机全部课表、成绩、考试、作业和设置，操作无法撤销。',
          [
            { text: '取消', style: 'cancel' },
            {
              text: '确认清空',
              style: 'destructive',
              onPress: handleClearAll,
            },
          ]
        )}>
          <Text style={styles.errorBoundaryFooter}>清空本地数据</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (!ready) {
    return (
      <SafeAreaView style={styles.splash}>
        <StatusBar style="light" />
        <ActivityIndicator size="large" color={COLORS.oceanLight} />
        <Text style={styles.splashText}>海大课表</Text>
        <Text style={styles.splashPowered}>powered by 种果仁</Text>
      </SafeAreaView>
    );
  }

  return (
    <AppThemeProvider preference={appData.settings.themePreference}>
      <ThemedMainShell
        appData={appData}
        activeTab={activeTab}
        visitedTabs={visitedTabs}
        syncModalOpen={syncModalOpen}
        syncTargetMode={syncTargetMode}
        updateModalVisible={updateModalVisible}
        pendingUpdate={pendingUpdate}
        onSelectTab={handleSelectTab}
        onOpenSelfSync={handleOpenSelfSync}
        onOpenPartnerSync={handleOpenPartnerSync}
        onLoadSample={handleLoadSample}
        onAddAlarms={handleAddAlarms}
        onReplaceAlarms={handleReplaceAlarms}
        onUpdateSettings={handleUpdateSettings}
        onSaveCoupleSchedule={handleSaveCoupleSchedule}
        onAddManualCourse={handleAddManualCourse}
        onUpdateCourse={handleUpdateCourse}
        onDeleteManualCourse={handleDeleteManualCourse}
        onSwitchTermArchive={handleSwitchTermArchive}
        onDismissScheduleDiff={handleDismissScheduleDiff}
        onRequestEmptyClassroomQuery={handleRequestEmptyClassroomQuery}
        onRequestCampusCourseSearch={handleRequestCampusCourseSearch}
        onAddManualExam={handleAddManualExam}
        onDeleteExam={handleDeleteExam}
        onClearAll={handleClearAll}
        onRestoreBackupData={handleRestoreBackupData}
        onSyncWidgetsNow={handleSyncWidgetsNow}
        onPresentUpdateModal={handlePresentUpdateModal}
        onCloseSyncModal={() => setSyncModalOpen(false)}
        onSyncSuccess={handleSyncSuccess}
        onCloseUpdateModal={() => setUpdateModalVisible(false)}
        onDismissUpdateVersion={handleDismissUpdateVersion}
      />
    </AppThemeProvider>
  );
}

const ThemedMainShell: React.FC<{
  appData: PersistedAppData;
  activeTab: TabKey;
  visitedTabs: Record<TabKey, boolean>;
  syncModalOpen: boolean;
  syncTargetMode: {
    target: 'self' | 'partner' | 'empty_classroom' | 'campus_search';
    partnerNickname: string;
    job?: AuxiliarySyncJob;
  };
  updateModalVisible: boolean;
  pendingUpdate: UpdateCheckResult | null;
  onSelectTab: (key: TabKey) => void;
  onOpenSelfSync: () => void;
  onOpenPartnerSync: (partnerNickname: string) => void;
  onLoadSample: () => void;
  onAddAlarms: (alarms: AlarmRule[]) => void;
  onReplaceAlarms: (alarms: AlarmRule[]) => void;
  onUpdateSettings: (next: AppSettings) => void;
  onSaveCoupleSchedule: (profile: CoupleScheduleProfile | null) => void;
  onAddManualCourse: (course: CourseItem) => void;
  onUpdateCourse: (updated: CourseItem) => void;
  onDeleteManualCourse: (courseId: string) => void;
  onSwitchTermArchive: (termKey: string) => void;
  onDismissScheduleDiff: () => void;
  onRequestEmptyClassroomQuery: (params: EmptyClassroomQueryParams) => void;
  onRequestCampusCourseSearch: (query: CampusCourseSearchQuery) => void;
  onAddManualExam: (exam: ExamItem) => void;
  onDeleteExam: (examId: string) => void;
  onClearAll: () => Promise<void>;
  onRestoreBackupData: (restored: PersistedAppData) => Promise<void>;
  onSyncWidgetsNow: () => void;
  onPresentUpdateModal: (res: UpdateCheckResult) => void;
  onCloseSyncModal: () => void;
  onSyncSuccess: (result: SyncResult) => void;
  onCloseUpdateModal: () => void;
  onDismissUpdateVersion: (version: string) => void;
}> = ({
  appData,
  activeTab,
  visitedTabs,
  syncModalOpen,
  syncTargetMode,
  updateModalVisible,
  pendingUpdate,
  onSelectTab,
  onOpenSelfSync,
  onOpenPartnerSync,
  onLoadSample,
  onAddAlarms,
  onReplaceAlarms,
  onUpdateSettings,
  onSaveCoupleSchedule,
  onAddManualCourse,
  onUpdateCourse,
  onDeleteManualCourse,
  onSwitchTermArchive,
  onDismissScheduleDiff,
  onRequestEmptyClassroomQuery,
  onRequestCampusCourseSearch,
  onAddManualExam,
  onDeleteExam,
  onClearAll,
  onRestoreBackupData,
  onSyncWidgetsNow,
  onPresentUpdateModal,
  onCloseSyncModal,
  onSyncSuccess,
  onCloseUpdateModal,
  onDismissUpdateVersion,
}) => {
  const { colors } = useAppTheme();
  const [scheduleTopColor, setScheduleTopColor] = useState<string | null>(null);
  const effectiveTopColor =
    activeTab === 'schedule' && scheduleTopColor ? scheduleTopColor : colors.oceanDeep;

  return (
    <SafeAreaView
      style={[styles.safeRoot, { backgroundColor: effectiveTopColor }]}
      edges={['top', 'left', 'right']}
    >
      <StatusBar style="light" />

      {/* Keep visited tabs mounted (display toggle) to preserve scroll & filter state */}
      <View style={[styles.screenContainer, { backgroundColor: colors.bg }]}>
        {visitedTabs.schedule && (
          <View style={[styles.tabPane, activeTab !== 'schedule' && styles.tabPaneHidden]}>
            <ScheduleScreen
              courses={appData.courses}
              exams={appData.exams}
              coupleSchedule={appData.coupleSchedule}
              alarms={appData.alarms}
              termLabel={appData.termLabel}
              academicYear={appData.academicYear}
              semesterCode={appData.semesterCode}
              termArchives={Object.values(appData.termArchives ?? {}).sort((a, b) =>
                b.termKey.localeCompare(a.termKey)
              )}
              settings={appData.settings}
              lastScheduleDiff={appData.lastScheduleDiff}
              emptyClassroomSnapshot={appData.emptyClassroomSnapshot}
              campusSearchHistory={appData.campusSearchHistory}
              onOpenSync={onOpenSelfSync}
              onOpenPartnerSync={onOpenPartnerSync}
              onLoadSampleData={onLoadSample}
              onAlarmsAdded={onAddAlarms}
              onUpdateSettings={onUpdateSettings}
              onSaveCoupleSchedule={onSaveCoupleSchedule}
              onAddManualCourse={onAddManualCourse}
              onUpdateCourse={onUpdateCourse}
              onDeleteManualCourse={onDeleteManualCourse}
              onSwitchTermArchive={onSwitchTermArchive}
              onDismissScheduleDiff={onDismissScheduleDiff}
              onRequestEmptyClassroomQuery={onRequestEmptyClassroomQuery}
              onRequestCampusCourseSearch={onRequestCampusCourseSearch}
              onDeleteExam={onDeleteExam}
              onOpenExamsTab={() => onSelectTab('exams')}
              onHeaderColorChange={setScheduleTopColor}
            />
          </View>
        )}

        {visitedTabs.exams && (
          <View style={[styles.tabPane, activeTab !== 'exams' && styles.tabPaneHidden]}>
            <ExamsScreen
              exams={appData.exams}
              alarms={appData.alarms}
              settings={appData.settings}
              onOpenSync={onOpenSelfSync}
              onAddManualExam={onAddManualExam}
              onDeleteExam={onDeleteExam}
              onAlarmsAdded={onAddAlarms}
            />
          </View>
        )}

        {visitedTabs.grades && (
          <View style={[styles.tabPane, activeTab !== 'grades' && styles.tabPaneHidden]}>
            <GradesScreen
              grades={appData.grades}
              graduationAudit={appData.graduationAudit}
              onOpenSync={onOpenSelfSync}
            />
          </View>
        )}

        {visitedTabs.alarms && (
          <View style={[styles.tabPane, activeTab !== 'alarms' && styles.tabPaneHidden]}>
            <AlarmsScreen
              courses={appData.courses}
              exams={appData.exams}
              alarms={appData.alarms}
              termLabel={appData.termLabel}
              settings={appData.settings}
              onAlarmsUpdated={onReplaceAlarms}
            />
          </View>
        )}

        {visitedTabs.settings && (
          <View style={[styles.tabPane, activeTab !== 'settings' && styles.tabPaneHidden]}>
            <SettingsScreen
              appData={appData}
              settings={appData.settings}
              lastSyncReceipt={appData.lastSyncReceipt}
              onUpdateSettings={onUpdateSettings}
              onClearAllData={onClearAll}
              onRestoreBackupData={onRestoreBackupData}
              onOpenSync={onOpenSelfSync}
              onSyncWidgetsNow={onSyncWidgetsNow}
              onPresentUpdateModal={onPresentUpdateModal}
            />
          </View>
        )}
      </View>

      {/* Bottom Tab Bar */}
      <SafeAreaView
        style={[
          styles.tabBarSafe,
          { backgroundColor: colors.surface, borderTopColor: colors.border },
        ]}
        edges={['bottom']}
      >
        <View style={[styles.tabBar, { backgroundColor: colors.surface }]}>
          {TABS.map((tab) => {
            const focused = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={styles.tabItem}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                accessibilityLabel={tab.label}
                onPress={() => onSelectTab(tab.key)}
              >
                <Ionicons
                  name={focused ? tab.activeIcon : tab.icon}
                  size={21}
                  color={focused ? colors.oceanPrimary : colors.textMuted}
                />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.tabLabel,
                    focused && styles.tabLabelActive,
                    { color: focused ? colors.oceanPrimary : colors.textMuted },
                  ]}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </SafeAreaView>

      <EphemeralSyncModal
        visible={syncModalOpen}
        syncJob={syncTargetMode.job}
        customHeaderTitle={
          syncTargetMode.target === 'partner'
            ? `💕 无痕拉取「${syncTargetMode.partnerNickname}」的课表`
            : syncTargetMode.target === 'empty_classroom'
              ? '无痕实时查询教务空教室'
              : syncTargetMode.target === 'campus_search'
                ? '无痕检索全校 / 教师 / 班级课表'
                : undefined
        }
        onClose={onCloseSyncModal}
        onSyncSuccess={onSyncSuccess}
      />

      <InAppUpdateModal
        visible={updateModalVisible}
        updateResult={pendingUpdate}
        currentRunningVersion={getEffectiveRunningVersion(NATIVE_APP_VERSION)}
        fallbackNativeBuild={NATIVE_APP_BUILD}
        isAppleOfficialStore={IS_APPLE_OFFICIAL_STORE}
        appStoreId={IOS_APP_STORE_ID}
        onClose={onCloseUpdateModal}
        onDismissVersion={onDismissUpdateVersion}
      />
    </SafeAreaView>
  );
};

export default function App() {
  return (
    <RootErrorBoundary>
      <SafeAreaProvider>
        <MainApp />
      </SafeAreaProvider>
    </RootErrorBoundary>
  );
}

const styles = StyleSheet.create({
  safeRoot: {
    flex: 1,
    backgroundColor: COLORS.oceanDeep,
  },
  screenContainer: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  tabPane: {
    flex: 1,
  },
  tabPaneHidden: {
    display: 'none',
  },
  splash: {
    flex: 1,
    backgroundColor: COLORS.oceanDeep,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  splashText: {
    fontSize: 20,
    color: COLORS.white,
    fontWeight: '800',
    marginTop: 6,
  },
  splashPowered: {
    fontSize: 12,
    color: '#38BDF8',
    fontWeight: '700',
  },
  tabBarSafe: {
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  tabBar: {
    flexDirection: 'row',
    height: 58,
    alignItems: 'center',
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  tabLabel: {
    fontSize: 10.5,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  tabLabelActive: {
    color: COLORS.oceanPrimary,
    fontWeight: '700',
  },
  errorBoundary: {
    flex: 1,
    backgroundColor: COLORS.oceanDeep,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  errorBoundaryTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.white,
    textAlign: 'center',
  },
  errorBoundaryDesc: {
    fontSize: 13,
    color: '#CBD5E1',
    textAlign: 'center',
    marginTop: 10,
    marginBottom: 20,
  },
  errorBoundaryBtn: {
    backgroundColor: COLORS.oceanPrimary,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 12,
  },
  errorBoundaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.white,
  },
  errorBoundaryFooter: {
    fontSize: 12,
    color: '#38BDF8',
    marginTop: 24,
    fontWeight: '700',
  },
});
