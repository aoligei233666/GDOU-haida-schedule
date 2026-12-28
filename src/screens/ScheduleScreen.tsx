import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Image,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { AcademicCalendarModal } from '../components/AcademicCalendarModal';
import { CampusCourseSearchModal } from '../components/CampusCourseSearchModal';
import { CoupleScheduleModal } from '../components/CoupleScheduleModal';
import { CourseDetailModal } from '../components/CourseDetailModal';
import { EmptyClassroomModal } from '../components/EmptyClassroomModal';
import { ActiveExamModalPayload, ExamDetailModal } from '../components/ExamDetailModal';
import { ManualCourseModal } from '../components/ManualCourseModal';
import { ScheduleAppearanceModal } from '../components/ScheduleAppearanceModal';
import { ScheduleDiffModal } from '../components/ScheduleDiffModal';
import { SchedulePosterModal } from '../components/SchedulePosterModal';
import { WeekPickerModal } from '../components/WeekPickerModal';
import {
  DAY_LABELS,
  DEFAULT_SCHEDULE_APPEARANCE,
  getActivePeriods,
  WALLPAPER_PRESETS,
} from '../constants/gdouTimetable';
import {
  formatIsoLocalDate,
  getCoursesForDate,
  resolveEffectiveScheduleDate,
} from '../services/academicCalendar';
import {
  createWeeklyMorningWakeupAlarms,
  openAppSystemSettings,
} from '../services/alarmService';
import { openSystemClockOrGuide, showAlarmErrorAlert } from '../services/alarmUiHelper';
import { syncAllCoursesToCalendar } from '../services/calendarService';
import {
  buildExamWeeksSummary,
  getShortExamBadgeLabel,
  mergeExamsIntoTimetableSlots,
  TimetableExamSlot,
} from '../services/examScheduleMapper';
import { resolveWallpaperDisplayUri } from '../services/nativeWidgetBridge';
import {
  computeTermWeek,
  formatShortDate,
  getCourseTimeSpan,
  getDateForWeekAndDay,
  getTodayDayOfWeek,
  isCourseSchedulable,
} from '../services/scheduleParser';
import { buildTermArchiveKey } from '../services/storageService';
import {
  buildTimetableClusters,
  computeCoupleScheduleInsights,
  TimetableSlotCluster,
} from '../services/timetableCluster';
import { COLORS } from '../theme/colors';
import { useAppTheme } from '../theme/ThemeContext';
import {
  AlarmRule,
  AppSettings,
  CampusCourseSearchQuery,
  CampusCourseSearchResult,
  CoupleScheduleProfile,
  CourseItem,
  EmptyClassroomQueryParams,
  EmptyClassroomSnapshot,
  ExamItem,
  ScheduleDiffReport,
  ScheduleViewMode,
  TermArchiveSnapshot,
} from '../types/models';

import { dashboardTransitionTimes, selectDayExams, selectWeekExams, startDashboardClock } from './scheduleDashboard';

const EMPTY_COURSES: CourseItem[] = [];
const TIME_COL_WIDTH = 46;
const ROW_HEIGHT = 62;
const MIN_VISIBLE_SECTIONS = 12;

const NON_CURRENT_THEME = {
  bg: '#F1F5F9',
  border: '#94A3B8',
  text: '#475569',
  subtext: '#64748B',
};

const PARTNER_CURRENT_THEME = {
  bg: '#FCE7F3',
  border: '#EC4899',
  text: '#831843',
  subtext: '#BE185D',
};

const PARTNER_CURRENT_THEME_DARK = {
  bg: '#4C1433',
  border: '#F472B6',
  text: '#FCE7F3',
  subtext: '#F9A8D4',
};

const COUPLE_TOGETHER_THEME = {
  bg: '#FFF1F2',
  border: '#E11D48',
  text: '#881337',
  subtext: '#BE123C',
};

const COUPLE_TOGETHER_THEME_DARK = {
  bg: '#4C0D23',
  border: '#FB7185',
  text: '#FFE4E6',
  subtext: '#FDA4AF',
};

const EXAM_CARD_THEME = {
  bg: '#FFF1F2',
  border: '#E11D48',
  outline: '#FECDD3',
  text: '#881337',
  subtext: '#BE123C',
  badgeBg: '#E11D48',
  pastBadgeBg: '#64748B',
};

const EXAM_CARD_THEME_DARK = {
  bg: '#4C0519',
  border: '#FB7185',
  outline: '#881337',
  text: '#FFE4E6',
  subtext: '#FDA4AF',
  badgeBg: '#E11D48',
  pastBadgeBg: '#475569',
};

interface Props {
  courses: CourseItem[];
  exams: ExamItem[];
  coupleSchedule: CoupleScheduleProfile | null;
  alarms: AlarmRule[];
  termLabel: string;
  academicYear: string;
  semesterCode: string;
  termArchives?: TermArchiveSnapshot[];
  settings: AppSettings;
  lastScheduleDiff: ScheduleDiffReport | null;
  emptyClassroomSnapshot: EmptyClassroomSnapshot | null;
  campusSearchHistory: CampusCourseSearchResult | null;
  onOpenSync: () => void;
  onOpenPartnerSync: (partnerNickname: string) => void;
  onLoadSampleData: () => void;
  onAlarmsAdded: (alarms: AlarmRule[]) => void;
  onUpdateSettings: (next: AppSettings) => void;
  onSaveCoupleSchedule: (profile: CoupleScheduleProfile | null) => void;
  onAddManualCourse: (course: CourseItem) => void;
  onUpdateCourse?: (updated: CourseItem) => void;
  onDeleteManualCourse: (courseId: string) => void;
  onSwitchTermArchive?: (termKey: string) => void;
  onDismissScheduleDiff: () => void;
  onRequestEmptyClassroomQuery: (params: EmptyClassroomQueryParams) => void;
  onRequestCampusCourseSearch: (query: CampusCourseSearchQuery) => void;
  onDeleteExam?: (examId: string) => void;
  onOpenExamsTab?: () => void;
  onHeaderColorChange?: (color: string | null) => void;
}

export const ScheduleScreen: React.FC<Props> = ({
  courses,
  exams,
  coupleSchedule,
  alarms,
  termLabel,
  academicYear,
  semesterCode,
  termArchives = [],
  settings,
  lastScheduleDiff,
  emptyClassroomSnapshot,
  campusSearchHistory,
  onOpenSync,
  onOpenPartnerSync,
  onLoadSampleData,
  onAlarmsAdded,
  onUpdateSettings,
  onSaveCoupleSchedule,
  onAddManualCourse,
  onUpdateCourse,
  onDeleteManualCourse,
  onSwitchTermArchive,
  onDismissScheduleDiff,
  onRequestEmptyClassroomQuery,
  onRequestCampusCourseSearch,
  onDeleteExam,
  onOpenExamsTab,
  onHeaderColorChange,
}) => {
  const { colors, coursePalette, isDark } = useAppTheme();
  const { width: screenWidth } = useWindowDimensions();
  const [viewMode, setViewMode] = useState<ScheduleViewMode>('mine');
  const periods = useMemo(() => getActivePeriods(settings), [settings]);
  const nextTransition = useMemo(
    () => dashboardTransitionTimes(exams, viewMode !== 'mine' && coupleSchedule ? periods : []),
    [exams, viewMode, coupleSchedule, periods]
  );
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const setForeground = startDashboardClock(setNow, { nextTransition });
    const subscription = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    setForeground(AppState.currentState == null || AppState.currentState === 'active');
    return () => {
      subscription.remove();
      setForeground(false);
    };
  }, [nextTransition]);
  const currentWeek = useMemo(
    () => Math.min(settings.totalWeeks, Math.max(1, computeTermWeek(settings.termStartDate, now))),
    [settings.termStartDate, settings.totalWeeks, now]
  );
  const [selectedWeek, setSelectedWeek] = useState<number>(currentWeek);
  const [activeModalCourses, setActiveModalCourses] = useState<CourseItem[]>([]);
  const [activeExamModalPayload, setActiveExamModalPayload] =
    useState<ActiveExamModalPayload | null>(null);
  const [weekPickerOpen, setWeekPickerOpen] = useState(false);
  const [coupleModalOpen, setCoupleModalOpen] = useState(false);
  const totalWeeksRef = useRef(settings.totalWeeks);
  totalWeeksRef.current = settings.totalWeeks;

  // P1.6 Horizontal swipe gesture to switch weeks smoothly
  const weekSwipeResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, gesture) =>
          Math.abs(gesture.dx) > 26 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.45,
        onPanResponderRelease: (_evt, gesture) => {
          if (gesture.dx < -45) {
            setSelectedWeek((w) => Math.min(totalWeeksRef.current || 20, w + 1));
          } else if (gesture.dx > 45) {
            setSelectedWeek((w) => Math.max(1, w - 1));
          }
        },
      }),
    []
  );
  const [emptyRoomModalOpen, setEmptyRoomModalOpen] = useState(false);
  const [campusSearchModalOpen, setCampusSearchModalOpen] = useState(false);
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);
  const [posterModalOpen, setPosterModalOpen] = useState(false);
  const [manualModalState, setManualModalState] = useState<{
    visible: boolean;
    dayOfWeek: number;
    startSection: number;
    endSection: number;
  }>({ visible: false, dayOfWeek: 1, startSection: 1, endSection: 2 });
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // iOS Modal sequential transition handoff: wait for current Modal's `onDismiss`
  // before presenting the next Modal so UIKit never silently drops the second VC.
  const pendingModalActionRef = useRef<(() => void) | null>(null);
  const flushPendingModalAction = () => {
    const fn = pendingModalActionRef.current;
    if (fn) {
      pendingModalActionRef.current = null;
      fn();
    }
  };
  const handoffAfterModalClose = (closeCurrent: () => void, openNext: () => void) => {
    if (Platform.OS === 'ios') {
      pendingModalActionRef.current = openNext;
      closeCurrent();
    } else {
      closeCurrent();
      setTimeout(openNext, 80);
    }
  };

  useEffect(() => {
    setSelectedWeek(currentWeek);
  }, [currentWeek]);

  // Synchronize top SafeAreaView background with Couple Mode purple header so iPhone Dynamic Island has no seam.
  useEffect(() => {
    onHeaderColorChange?.(viewMode !== 'mine' ? '#3B0764' : null);
  }, [viewMode, onHeaderColorChange]);

  // Automatically revert to 'mine' if partner schedule is unbound while in couple/partner mode
  useEffect(() => {
    if (!coupleSchedule && viewMode !== 'mine') {
      setViewMode('mine');
    }
  }, [coupleSchedule, viewMode]);

  const partnerName = coupleSchedule?.partnerName || 'TA';
  const partnerCourses = coupleSchedule?.courses ?? EMPTY_COURSES;
  const showNonCurrentWeek = settings.showNonCurrentWeekCourses !== false;
  const showExamsInSchedule = settings.showExamsInSchedule !== false;

  const examWeeksSummary = useMemo(
    () => buildExamWeeksSummary(exams, settings.termStartDate, periods, now),
    [exams, settings.termStartDate, periods, now]
  );
  const weekExams = useMemo(
    () =>
      showExamsInSchedule && viewMode !== 'partner'
        ? selectWeekExams(examWeeksSummary.projected, selectedWeek)
        : [],
    [examWeeksSummary.projected, selectedWeek, showExamsInSchedule, viewMode]
  );
  const dayExamCounts = useMemo(() => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const pe of weekExams) {
      if (pe.dayOfWeek >= 1 && pe.dayOfWeek <= 7) {
        counts[pe.dayOfWeek - 1] += 1;
      }
    }
    return counts;
  }, [weekExams]);

  const visibleSections = useMemo(() => {
    const allCourses = [...courses, ...partnerCourses];
    const maxCourseSec = allCourses.reduce((acc, c) => Math.max(acc, c.endSection || 0), 0);
    const maxExamSec = weekExams.reduce((acc, e) => Math.max(acc, e.endSection || 0), 0);
    const maxPeriodSec = periods.reduce((acc, p) => Math.max(acc, p.section || 0), 0);
    return Math.max(MIN_VISIBLE_SECTIONS, maxCourseSec, maxExamSec, maxPeriodSec);
  }, [courses, partnerCourses, weekExams, periods]);

  const todayDow = getTodayDayOfWeek(now);
  const isCompactPhone = screenWidth < 385;
  const timeColWidth = screenWidth <= 350 ? 40 : TIME_COL_WIDTH;
  const gridRightPad = screenWidth <= 350 ? 6 : 12;
  const colWidth = Math.max(32, Math.floor((screenWidth - timeColWidth - gridRightPad) / 7));

  const weekDates = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) =>
        getDateForWeekAndDay(settings.termStartDate, selectedWeek, i + 1)
      ),
    [settings.termStartDate, selectedWeek]
  );

  const weekResolutions = useMemo(
    () =>
      weekDates.map((dt) =>
        resolveEffectiveScheduleDate(
          dt,
          settings.termStartDate,
          settings.totalWeeks,
          settings.calendarOverrides
        )
      ),
    [weekDates, settings.termStartDate, settings.totalWeeks, settings.calendarOverrides]
  );

  const appearance = settings.appearance ?? DEFAULT_SCHEDULE_APPEARANCE;
  const activeWallpaperPreset = useMemo(
    () =>
      WALLPAPER_PRESETS.find((p) => p.key === appearance.wallpaperPreset) ?? WALLPAPER_PRESETS[0],
    [appearance.wallpaperPreset]
  );
  const resolvedCustomBgUri = useMemo(
    () => resolveWallpaperDisplayUri(appearance.customBackgroundUri),
    [appearance.customBackgroundUri]
  );
  const hasCustomPhotoBg =
    appearance.wallpaperPreset === 'custom_photo' && Boolean(resolvedCustomBgUri);

  // Apply holiday/makeup-day overrides when projecting both my courses & partner courses onto the displayed week grid
  const projectCoursesForWeek = (list: CourseItem[]): CourseItem[] => {
    const out: CourseItem[] = [];
    for (let dIdx = 0; dIdx < 7; dIdx++) {
      const res = weekResolutions[dIdx];
      const colDay = dIdx + 1;
      if (res.isHoliday) continue;
      const targetDay = res.effectiveDayOfWeek;
      const targetWeek = res.effectiveWeek;
      for (const c of list) {
        if (!isCourseSchedulable(c) || c.dayOfWeek !== targetDay) continue;
        if (res.isMakeup) {
          if (c.weeks.includes(targetWeek)) {
            out.push({ ...c, id: `${c.id}-makeup-${colDay}`, dayOfWeek: colDay, weeks: [selectedWeek] });
          }
        } else {
          out.push(c);
        }
      }
    }
    return out;
  };

  const effectiveWeekMyCourses = useMemo(
    () => projectCoursesForWeek(courses),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [courses, weekResolutions, selectedWeek]
  );

  const effectiveWeekPartnerCourses = useMemo(
    () => projectCoursesForWeek(partnerCourses),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partnerCourses, weekResolutions, selectedWeek]
  );

  const weekCourses = useMemo(
    () => courses.filter((c) => isCourseSchedulable(c) && c.weeks.includes(selectedWeek)),
    [courses, selectedWeek]
  );

  const clusters = useMemo(
    () =>
      buildTimetableClusters({
        myCourses: effectiveWeekMyCourses,
        partnerCourses: effectiveWeekPartnerCourses,
        selectedWeek,
        showNonCurrentWeek,
        viewMode,
      }),
    [effectiveWeekMyCourses, effectiveWeekPartnerCourses, selectedWeek, showNonCurrentWeek, viewMode]
  );

  const { courseClusters, examSlots } = useMemo(
    () => mergeExamsIntoTimetableSlots(clusters, weekExams),
    [clusters, weekExams]
  );

  const coupleInsights = useMemo(() => {
    if (!coupleSchedule || viewMode === 'mine') return null;
    return computeCoupleScheduleInsights({
      myCourses: courses,
      partnerCourses,
      partnerName,
      selectedWeek,
      currentWeek,
      now,
      periods,
      termStartDate: settings.termStartDate,
      totalWeeks: settings.totalWeeks,
      calendarOverrides: settings.calendarOverrides,
    });
  }, [
    viewMode,
    now,
    coupleSchedule,
    courses,
    partnerCourses,
    partnerName,
    selectedWeek,
    currentWeek,
    periods,
    settings.termStartDate,
    settings.totalWeeks,
    settings.calendarOverrides,
  ]);

  const unparsedCourses = useMemo(
    () => courses.filter((c) => !isCourseSchedulable(c)),
    [courses]
  );

  const todayResolvedData = useMemo(() => {
    const base = viewMode === 'partner' ? partnerCourses : courses;
    const res = getCoursesForDate(base, now, settings);
    return {
      resolved: res.resolved,
      courses: res.courses.map((c) => ({
        ...c,
        ownerTag: viewMode === 'partner' ? ('partner' as const) : ('mine' as const),
      })),
    };
  }, [courses, partnerCourses, viewMode, settings, now]);
  const todayCourses = todayResolvedData.courses;

  const todayExams = useMemo(
    () =>
      showExamsInSchedule && viewMode !== 'partner'
        ? selectDayExams(examWeeksSummary.projected, formatIsoLocalDate(now))
        : [],
    [examWeeksSummary.projected, now, showExamsInSchedule, viewMode]
  );

  const handleToggleNonCurrentWeek = () => {
    onUpdateSettings({
      ...settings,
      showNonCurrentWeekCourses: !showNonCurrentWeek,
    });
  };

  const handleToggleShowExams = () => {
    onUpdateSettings({
      ...settings,
      showExamsInSchedule: !showExamsInSchedule,
    });
  };

  const handlePressCoupleModeBtn = (targetMode: ScheduleViewMode) => {
    if (!coupleSchedule && targetMode !== 'mine') {
      setCoupleModalOpen(true);
      return;
    }
    setViewMode(targetMode);
  };

  const handleQuickCalendarSync = async () => {
    if (courses.length === 0) {
      Alert.alert('暂无课表', '请先同步海大教务课表或加载示例预览。');
      return;
    }
    setBusyAction('calendar');
    try {
      const res = await syncAllCoursesToCalendar(courses, settings, { replaceExisting: true });
      const totalWritten = res.eventsCreated + res.eventsUpdated;
      const modeNote = res.isDedicated
        ? `专属日历「${res.calendarTitle}」`
        : `系统日历「${res.calendarTitle}」（系统限制新建独立日历，已自动兼容写入并按标签隔离）`;
      const extra = [
        res.eventsUpdated > 0 ? `原位更新 ${res.eventsUpdated} 条` : '',
        res.eventsRemoved > 0 ? `清理旧日程 ${res.eventsRemoved} 条` : '',
        res.skippedUnparsed > 0 ? `已跳过 ${res.skippedUnparsed} 门时间未解析课程` : '',
        res.failed > 0 ? `有 ${res.failed} 条日程写入失败` : '',
      ]
        .filter(Boolean)
        .join('；');
      Alert.alert(
        '整学期课表已导入系统日历',
        `已同步至${modeNote}（保留原有考试安排），共处理 ${totalWritten} 条上课日程（新增 ${res.eventsCreated} 条），均已配置课前 ${settings.defaultCalendarReminderMinutes} 分钟提醒。${
          extra ? `\n\n详情：${extra}` : ''
        }`
      );
    } catch (err) {
      Alert.alert('同步日历失败', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickWakeupAlarms = async () => {
    if (weekCourses.length === 0) {
      Alert.alert('本周无课程', `第 ${selectedWeek} 周暂无排课，无法生成起床闹钟。`);
      return;
    }
    setBusyAction('alarm');
    try {
      const {
        created,
        systemClockGroupsCount,
        systemEngine,
        replacedCount,
        skippedPast,
        failed,
        exactAlarmHint,
        fallbackReason,
      } = await createWeeklyMorningWakeupAlarms(
        courses,
        selectedWeek,
        settings.defaultWakeupMinutes,
        settings,
        alarms
      );
      if (created.length > 0) {
        onAlarmsAdded(created);
      }
      const dedupeNote = replacedCount > 0 ? `（已自动更新 ${replacedCount} 条旧记录）` : '';
      const failNote = failed > 0 ? `（另有 ${failed} 条创建失败）` : '';
      const hintNote = exactAlarmHint ? `\n\n${exactAlarmHint}` : '';
      const fallbackNote =
        Platform.OS === 'ios' && systemEngine !== 'ios_alarmkit' && fallbackReason
          ? `\n\n说明：${fallbackReason}，已改用每周循环系统铃声提醒。`
          : '';
      const sysMsg =
        Platform.OS === 'android' && systemClockGroupsCount > 0
          ? `已直接写入手机系统闹钟 ${systemClockGroupsCount} 组（同唤醒时间点已自动合并星期，首节课提前 ${settings.defaultWakeupMinutes} 分钟响铃）${dedupeNote}${failNote}。`
          : Platform.OS === 'ios' && systemEngine === 'ios_alarmkit' && systemClockGroupsCount > 0
            ? `已直接写入 iOS 原生系统级闹钟（AlarmKit）${systemClockGroupsCount} 条（每周循环、锁屏全屏响铃并穿透静音/专注模式，首节课提前 ${settings.defaultWakeupMinutes} 分钟）${dedupeNote}${failNote}。`
            : created.length > 0
              ? `已为第 ${selectedWeek} 周配置 ${created.length} 个每日首课起床闹钟（提前 ${settings.defaultWakeupMinutes} 分钟响铃）${dedupeNote}${
                  skippedPast > 0 ? `，已跳过 ${skippedPast} 个过去时段` : ''
                }${failNote}。${hintNote}${fallbackNote}`
              : `第 ${selectedWeek} 周暂无排课，请切换到有课周次后生成。`;

      Alert.alert(
        systemEngine === 'ios_alarmkit' ? 'iOS 系统早起闹钟已写入' : '系统早起闹钟设置完成',
        sysMsg,
        Platform.OS === 'ios'
          ? [
              { text: '好的', style: 'cancel' },
              {
                text: '系统权限设置',
                onPress: () => void openAppSystemSettings(),
              },
            ]
          : [
              { text: '好的', style: 'cancel' },
              {
                text: '打开系统闹钟查看',
                onPress: () => void openSystemClockOrGuide(false),
              },
            ]
      );
    } catch (err) {
      showAlarmErrorAlert('设置系统闹钟失败', err);
    } finally {
      setBusyAction(null);
    }
  };

  const renderClusterCard = (cluster: TimetableSlotCluster) => {
    const { primary, items, startSection, endSection, dayOfWeek } = cluster;
    const spanCount = Math.max(1, endSection - startSection + 1);
    const top = (startSection - 1) * ROW_HEIGHT + 2;
    const height = spanCount * ROW_HEIGHT - 4;
    const left = (dayOfWeek - 1) * colWidth + 2;
    const width = colWidth - 4;
    const totalInSlot = items.length;

    const resolvedColorIdx =
      typeof primary.course.customColorIndex === 'number'
        ? primary.course.customColorIndex
        : primary.course.colorIndex;
    let theme = coursePalette[Math.abs(resolvedColorIdx) % coursePalette.length];
    if (!primary.isCurrentWeek) {
      theme = isDark
        ? { bg: '#1E293B', border: '#475569', text: '#CBD5E1', subtext: '#94A3B8' }
        : NON_CURRENT_THEME;
    } else if (cluster.isSameCourseTogether && viewMode === 'couple') {
      theme = isDark ? COUPLE_TOGETHER_THEME_DARK : COUPLE_TOGETHER_THEME;
    } else if (primary.owner === 'partner') {
      theme = isDark ? PARTNER_CURRENT_THEME_DARK : PARTNER_CURRENT_THEME;
    }
    const pendingTodoCount = (primary.course.todos ?? []).filter((t) => !t.completed).length;
    const effectiveRoom = primary.course.customLocation?.trim() || primary.course.location;

    // In Couple Split Mode, check if BOTH mine & partner have courses in this cluster
    const myTopItem = items.find((i) => i.owner === 'mine');
    const partnerTopItem = items.find((i) => i.owner === 'partner');
    const showDualPartnerRows =
      viewMode === 'couple' &&
      Boolean(myTopItem) &&
      Boolean(partnerTopItem) &&
      !cluster.isSameCourseTogether;

    const secondCurrentWeekItem = cluster.hasSameWeekConflict
      ? items.find((i, idx) => idx > 0 && i.isCurrentWeek) ?? null
      : null;

    // Normal-flow status indicators (ZERO absolute overlay & ZERO horizontal paddingRight squeezing!):
    // - Urgent/multi-course badges (`同堂`, `撞课N`, couple `N节▾`) render as slim full-width top pills
    //   above the course title so the title always keeps 100% of the card width.
    // - Non-current-week companion hint (`含他周`) renders as a slim bottom footer pill (`marginTop: 'auto'`)
    //   so current-week course name & room stay cleanly anchored at full width at the top.
    // - Standalone non-current-week multi-course slots fold count directly into the prefix tag (`非本周·N门`).
    let topBadgeText: string | null = null;
    let topBadgeBg = COLORS.oceanPrimary;
    let topBadgeTextColor = COLORS.white;
    let bottomOtherWeekText: string | null = null;

    if (cluster.isSameCourseTogether && viewMode === 'couple') {
      topBadgeText = cluster.currentWeekCount > 2 ? `同堂·${cluster.currentWeekCount}` : '💞同堂';
      topBadgeBg = '#E11D48';
    } else if (cluster.hasSameWeekConflict) {
      topBadgeText = `撞课${cluster.currentWeekCount}`;
      topBadgeBg = COLORS.coral;
    } else if (viewMode === 'couple' && cluster.hasBothPartnersInWeek && totalInSlot > 2) {
      topBadgeText = `${cluster.currentWeekCount}节▾`;
      topBadgeBg = '#DB2777';
    } else if (primary.isCurrentWeek && cluster.nonCurrentWeekCount > 0) {
      bottomOtherWeekText =
        cluster.nonCurrentWeekCount > 1 ? `他周+${cluster.nonCurrentWeekCount}` : '含他周';
    }

    const nameMaxLines = secondCurrentWeekItem
      ? 2
      : spanCount >= 3
        ? 4
        : spanCount === 2
          ? topBadgeText
            ? 2
            : 3
          : 2;

    return (
      <TouchableOpacity
        key={cluster.id}
        activeOpacity={0.84}
        onPress={() => setActiveModalCourses(items.map((i) => i.course))}
        style={[
          styles.courseCard,
          !primary.isCurrentWeek && [
            styles.courseCardNonCurrent,
            isDark && { borderColor: '#334155' },
          ],
          cluster.hasSameWeekConflict && [
            styles.courseCardStacked,
            isDark && { borderBottomColor: 'rgba(248, 250, 252, 0.25)' },
          ],
          {
            top,
            left,
            width,
            height,
            backgroundColor: theme.bg,
            borderLeftColor: theme.border,
            opacity: primary.isCurrentWeek ? appearance.cardOpacity ?? 0.94 : 0.78,
          },
        ]}
      >
        {/* Slim normal-flow top status pill (never floats over or horizontally squeezes title) */}
        {topBadgeText && (
          <View style={[styles.inlineTopBadge, { backgroundColor: topBadgeBg }]}>
            <Text
              style={[styles.inlineTopBadgeText, { color: topBadgeTextColor }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.1}
            >
              {topBadgeText}
            </Text>
          </View>
        )}

        {showDualPartnerRows && myTopItem && partnerTopItem ? (
          <View style={styles.dualPartnerWrap}>
            <View style={[styles.dualHalfBox, !myTopItem.isCurrentWeek && { opacity: 0.72 }]}>
              <Text
                style={[styles.dualMineTag, isDark && { color: '#7DD3FC' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                我{!myTopItem.isCurrentWeek ? '(非)' : ''}
              </Text>
              <Text
                style={[styles.dualMineName, isDark && { color: '#E0F2FE' }]}
                numberOfLines={spanCount >= 3 ? 2 : 1}
                maxFontSizeMultiplier={1.1}
              >
                {myTopItem.course.name}
              </Text>
              <Text
                style={[styles.dualRoomText, isDark && { color: '#94A3B8' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                @{myTopItem.course.customLocation?.trim() || myTopItem.course.location}
              </Text>
            </View>
            <View
              style={[
                styles.dualDivider,
                isDark && { backgroundColor: 'rgba(244, 114, 182, 0.35)' },
              ]}
            />
            <View style={[styles.dualHalfBox, !partnerTopItem.isCurrentWeek && { opacity: 0.72 }]}>
              <Text
                style={[styles.dualPartnerTag, isDark && { color: '#F9A8D4' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                {partnerName}{!partnerTopItem.isCurrentWeek ? '(非)' : ''}
              </Text>
              <Text
                style={[styles.dualPartnerName, isDark && { color: '#FCE7F3' }]}
                numberOfLines={spanCount >= 3 ? 2 : 1}
                maxFontSizeMultiplier={1.1}
              >
                {partnerTopItem.course.name}
              </Text>
              <Text
                style={[styles.dualRoomText, isDark && { color: '#94A3B8' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                @{partnerTopItem.course.customLocation?.trim() || partnerTopItem.course.location}
              </Text>
            </View>
          </View>
        ) : (
          <>
            {/* Owner / Audit / Non-current-week prefix tag */}
            {(!primary.isCurrentWeek || viewMode === 'couple' || primary.course.isAudit) && (
              <Text
                style={[
                  styles.prefixTagText,
                  {
                    color: primary.course.isAudit
                      ? isDark
                        ? '#C4B5FD'
                        : '#7C3AED'
                      : !primary.isCurrentWeek
                        ? isDark
                          ? '#94A3B8'
                          : '#64748B'
                        : primary.owner === 'partner'
                          ? isDark
                            ? '#F9A8D4'
                            : '#BE185D'
                          : isDark
                            ? '#7DD3FC'
                            : '#0369A1',
                  },
                ]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                {primary.course.isAudit
                  ? !primary.isCurrentWeek
                    ? '旁听·非本周'
                    : '旁听'
                  : viewMode === 'couple'
                    ? cluster.isSameCourseTogether
                      ? '我+TA'
                      : primary.owner === 'partner'
                        ? `${partnerName}${!primary.isCurrentWeek ? '·非本周' : ''}`
                        : `我${!primary.isCurrentWeek ? '·非本周' : ''}`
                    : totalInSlot >= 2
                      ? `非本周·${totalInSlot}门`
                      : '非本周'}
              </Text>
            )}

            <Text
              style={[styles.cardName, { color: theme.text }]}
              numberOfLines={nameMaxLines}
              maxFontSizeMultiplier={1.15}
            >
              {primary.course.name}
            </Text>

            <Text
              style={[styles.cardRoom, { color: theme.subtext }]}
              numberOfLines={spanCount >= 3 ? 2 : 1}
              maxFontSizeMultiplier={1.1}
            >
              @{effectiveRoom}
              {pendingTodoCount > 0 ? ` · 📌${pendingTodoCount}` : ''}
            </Text>

            {!primary.isCurrentWeek && !secondCurrentWeekItem && (
              <Text
                style={[styles.nonWeekRangeText, isDark && { color: '#94A3B8' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                {primary.course.weekText}
              </Text>
            )}

            {primary.isCurrentWeek &&
              !secondCurrentWeekItem &&
              (spanCount >= 3 || (spanCount >= 2 && !topBadgeText)) && (
                <Text
                  style={[styles.cardTeacher, { color: theme.subtext }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.1}
                >
                  {primary.course.teacher}
                </Text>
              )}

            {/* Preview strip ONLY when >= 2 courses are BOTH taught in the current selectedWeek */}
            {secondCurrentWeekItem && spanCount >= 2 && (
              <View
                style={[
                  styles.secondCourseStrip,
                  isDark && { backgroundColor: 'rgba(248, 250, 252, 0.14)' },
                ]}
              >
                <Text
                  style={[styles.secondCourseStripText, isDark && { color: '#F1F5F9' }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.1}
                >
                  +{secondCurrentWeekItem.course.name}
                </Text>
              </View>
            )}

            {/* Bottom slim indicator when another week's course shares this slot (zero squeeze on title!) */}
            {bottomOtherWeekText && !secondCurrentWeekItem && (
              <View
                style={[
                  styles.otherWeekFooterPill,
                  isDark && { backgroundColor: 'rgba(248, 250, 252, 0.14)' },
                ]}
              >
                <Text
                  style={[styles.otherWeekFooterText, isDark && { color: '#E2E8F0' }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.05}
                >
                  {bottomOtherWeekText}
                </Text>
              </View>
            )}
          </>
        )}
      </TouchableOpacity>
    );
  };

  const renderExamSlotCard = (slot: TimetableExamSlot) => {
    const { primaryExam, exams: slotExams, startSection, endSection, dayOfWeek } = slot;
    const spanCount = Math.max(1, endSection - startSection + 1);
    const top = (startSection - 1) * ROW_HEIGHT + 2;
    const height = spanCount * ROW_HEIGHT - 4;
    const left = (dayOfWeek - 1) * colWidth + 2;
    const width = colWidth - 4;

    const theme = isDark ? EXAM_CARD_THEME_DARK : EXAM_CARD_THEME;
    const isAllPast = slotExams.every((item) => item.countdown.status === 'past');
    const shortType = getShortExamBadgeLabel(primaryExam.exam.examType);
    const badgeBg = slot.hasExamConflict
      ? COLORS.danger
      : isAllPast
        ? theme.pastBadgeBg
        : theme.badgeBg;
    const badgeLabel = slot.hasExamConflict
      ? `冲突·${slotExams.length}考`
      : slotExams.length > 1
        ? `考×${slotExams.length}`
        : isAllPast
          ? `已考`
          : viewMode === 'couple'
            ? `我·${shortType}`
            : shortType;

    const roomSeatLine = `@${primaryExam.exam.location}${
      primaryExam.exam.seatNumber ? ` 座${primaryExam.exam.seatNumber}` : ''
    }`;
    const footerHint =
      slotExams.length > 1
        ? `+${slotExams[1].exam.courseName}`
        : slot.overlappedCurrentCourseCount > 0
          ? `原课+${slot.overlappedCurrentCourseCount}`
          : slot.overlappedNonCurrentCourseCount > 0
            ? '含他周'
            : null;
    const nameLines = spanCount >= 3 ? 3 : footerHint ? 1 : 2;

    return (
      <TouchableOpacity
        key={slot.id}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`考试 ${primaryExam.exam.courseName} ${primaryExam.startText}至${primaryExam.endText} ${primaryExam.exam.location}`}
        onPress={() =>
          setActiveExamModalPayload({
            exams: slotExams,
            overlappedCourses: slot.overlappedCourses,
          })
        }
        style={[
          styles.courseCard,
          styles.examGridCard,
          slot.hasExamConflict && styles.courseCardStacked,
          {
            top,
            left,
            width,
            height,
            backgroundColor: theme.bg,
            borderColor: theme.outline,
            borderLeftColor: theme.border,
            opacity: isAllPast ? 0.72 : Math.min(1, (appearance.cardOpacity ?? 0.94) + 0.04),
          },
        ]}
      >
        <View style={[styles.inlineTopBadge, { backgroundColor: badgeBg }]}>
          <Text
            style={[styles.inlineTopBadgeText, { color: COLORS.white }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.08}
          >
            {badgeLabel}
          </Text>
        </View>

        <Text
          style={[styles.cardName, { color: theme.text }]}
          numberOfLines={nameLines}
          maxFontSizeMultiplier={1.12}
        >
          {primaryExam.exam.courseName}
        </Text>

        <Text
          style={[styles.examCardTime, { color: theme.subtext }]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.05}
        >
          {primaryExam.startText}-{primaryExam.endText}
        </Text>

        <Text
          style={[styles.cardRoom, { color: theme.subtext }]}
          numberOfLines={spanCount >= 3 ? 2 : 1}
          maxFontSizeMultiplier={1.08}
        >
          {roomSeatLine}
        </Text>

        {footerHint && spanCount >= 2 && (
          <View
            style={[
              styles.examFooterPill,
              isDark && { backgroundColor: 'rgba(255, 228, 230, 0.14)' },
            ]}
          >
            <Text
              style={[styles.examFooterText, { color: theme.text }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.05}
            >
              {footerHint}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  const hasAnyCourses =
    courses.length > 0 || Boolean(coupleSchedule) || (showExamsInSchedule && exams.length > 0);

  const activeTermKey = buildTermArchiveKey(academicYear, semesterCode);
  // Derive grid surface brightness from the actual rendered grid background so weekday header,
  // left time column, and gridlines always match the grid canvas (even when dark mode + light preset).
  const isGridEffectivelyDark =
    appearance.wallpaperPreset === 'none'
      ? isDark
      : hasCustomPhotoBg
        ? isDark || activeWallpaperPreset.isDark
        : activeWallpaperPreset.isDark;
  const gridLineColor = isGridEffectivelyDark ? '#1E2D45' : COLORS.borderLight;
  const effectiveGridBg =
    appearance.wallpaperPreset === 'none'
      ? colors.bg
      : activeWallpaperPreset.bgColor;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      {/* Top Ocean / Couple Header */}
      <View
        style={[
          styles.header,
          { backgroundColor: colors.oceanDeep },
          viewMode !== 'mine' && styles.headerCoupleTint,
        ]}
      >
        <View style={styles.headerTopRow}>
          <View style={{ flex: 1 }}>
            <TouchableOpacity
              onPress={() => setWeekPickerOpen(true)}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel="打开学期归档与教学周选择器"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
            >
              <Text style={styles.termSub} numberOfLines={1}>
                {viewMode === 'partner' && coupleSchedule
                  ? `${partnerName}的课表 · ${coupleSchedule.termLabel}`
                  : termLabel}
              </Text>
              {termArchives.length > 1 && (
                <Ionicons name="swap-vertical" size={12} color="#BAE6FD" />
              )}
            </TouchableOpacity>
            <View style={styles.weekNavRow}>
              <TouchableOpacity
                onPress={() => setSelectedWeek((w) => Math.max(1, w - 1))}
                style={styles.weekArrow}
                accessibilityRole="button"
                accessibilityLabel="上一周"
              >
                <Ionicons name="chevron-back" size={18} color={COLORS.white} />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setWeekPickerOpen(true)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={`当前第${selectedWeek}周，点击快速跳转任意周次或切换学期`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}
              >
                <Text style={styles.weekTitle}>
                  第 {selectedWeek} 周{selectedWeek === currentWeek ? ' · 本周' : ''}
                </Text>
                <Ionicons name="chevron-down" size={15} color="#BAE6FD" />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setSelectedWeek((w) => Math.min(settings.totalWeeks, w + 1))}
                style={styles.weekArrow}
                accessibilityRole="button"
                accessibilityLabel="下一周"
              >
                <Ionicons name="chevron-forward" size={18} color={COLORS.white} />
              </TouchableOpacity>
              {selectedWeek !== currentWeek && (
                <TouchableOpacity
                  onPress={() => setSelectedWeek(currentWeek)}
                  style={styles.backToNowBtn}
                  accessibilityRole="button"
                  accessibilityLabel="回到本周"
                >
                  <Text style={styles.backToNowText}>回本周</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>

          <TouchableOpacity
            style={styles.syncHeaderBtn}
            onPress={onOpenSync}
            accessibilityRole="button"
            accessibilityLabel="打开教务无痕同步弹窗"
          >
            <Ionicons name="shield-checkmark-outline" size={15} color={COLORS.oceanDeep} />
            <Text style={styles.syncHeaderBtnText} maxFontSizeMultiplier={1.15}>
              无痕同步
            </Text>
          </TouchableOpacity>
        </View>

        {/* Mode & View Switcher Bar: Non-Current-Week + Couple Mode + Manual Add */}
        <View style={[styles.modeFilterBar, isCompactPhone && { gap: 4 }]}>
          {/* Couple Mode Segment */}
          <View style={styles.coupleSegment}>
            <TouchableOpacity
              style={[styles.segBtn, styles.segBtnCompact, viewMode === 'mine' && styles.segBtnActive]}
              onPress={() => handlePressCoupleModeBtn('mine')}
            >
              <Text
                style={[styles.segBtnText, viewMode === 'mine' && styles.segBtnTextActive]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
              >
                我的
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.segBtn,
                styles.segBtnCoupleWide,
                viewMode === 'couple' && styles.segBtnCoupleActive,
              ]}
              onPress={() => handlePressCoupleModeBtn('couple')}
            >
              <Ionicons
                name="heart"
                size={10}
                color={viewMode === 'couple' ? '#BE185D' : '#FBCFE8'}
              />
              <Text
                style={[
                  styles.segBtnText,
                  { flexShrink: 1 },
                  viewMode === 'couple' && styles.segBtnTextCoupleActive,
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={1.1}
              >
                情侣同屏
              </Text>
            </TouchableOpacity>
            {coupleSchedule && (
              <TouchableOpacity
                style={[
                  styles.segBtn,
                  styles.segBtnCompact,
                  viewMode === 'partner' && styles.segBtnCoupleActive,
                ]}
                onPress={() => handlePressCoupleModeBtn('partner')}
              >
                <Text
                  style={[
                    styles.segBtnText,
                    { flexShrink: 1 },
                    viewMode === 'partner' && styles.segBtnTextCoupleActive,
                  ]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.1}
                >
                  {partnerName}
                </Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.coupleGearBtn}
              onPress={() => setCoupleModalOpen(true)}
              hitSlop={6}
            >
              <Ionicons name="options-outline" size={14} color="#FCE7F3" />
            </TouchableOpacity>
          </View>

          {/* Non-current-week toggle */}
          <TouchableOpacity
            style={[
              styles.filterTogglePill,
              isCompactPhone && { paddingHorizontal: 7, gap: 3 },
              showNonCurrentWeek && styles.filterTogglePillActive,
            ]}
            onPress={handleToggleNonCurrentWeek}
          >
            <Ionicons
              name={showNonCurrentWeek ? 'eye' : 'eye-off-outline'}
              size={13}
              color={showNonCurrentWeek ? COLORS.oceanDeep : '#CBD5E1'}
            />
            <Text
              style={[
                styles.filterToggleText,
                showNonCurrentWeek && styles.filterToggleTextActive,
              ]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.1}
            >
              非本周
            </Text>
          </TouchableOpacity>

          {/* Manual add course quick button */}
          <TouchableOpacity
            style={[styles.addCourseHeaderPill, isCompactPhone && { paddingHorizontal: 7 }]}
            onPress={() =>
              setManualModalState({
                visible: true,
                dayOfWeek: todayDow,
                startSection: 1,
                endSection: 2,
              })
            }
          >
            <Ionicons name="add" size={15} color={COLORS.white} />
            <Text
              style={styles.addCourseHeaderText}
              numberOfLines={1}
              maxFontSizeMultiplier={1.1}
            >
              加课
            </Text>
          </TouchableOpacity>
        </View>

        {/* Quick Action & Campus Tools Strip */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickRowScroll}
        >
          <TouchableOpacity
            style={[
              styles.quickToolPill,
              showExamsInSchedule && styles.quickToolExamPillActive,
            ]}
            onPress={handleToggleShowExams}
            accessibilityRole="button"
            accessibilityState={{ selected: showExamsInSchedule }}
            accessibilityLabel={showExamsInSchedule ? '隐藏课表中的考试安排' : '在课表中显示考试安排'}
          >
            <Ionicons
              name={showExamsInSchedule ? 'school' : 'school-outline'}
              size={14}
              color={showExamsInSchedule ? '#9F1239' : COLORS.white}
            />
            <Text
              style={[
                styles.quickPillText,
                showExamsInSchedule && styles.quickToolExamPillTextActive,
              ]}
            >
              {exams.length > 0 ? `显考试(${exams.length})` : '课表显考'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={() => setEmptyRoomModalOpen(true)}
          >
            <Ionicons name="business-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>空教室</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={() => setCampusSearchModalOpen(true)}
          >
            <Ionicons name="search-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>蹭课搜课</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={() => setCalendarModalOpen(true)}
          >
            <Ionicons name="calendar-number-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>校历调休</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={() => setAppearanceModalOpen(true)}
          >
            <Ionicons name="color-palette-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>换肤导图</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={handleQuickCalendarSync}
            disabled={busyAction !== null}
          >
            <Ionicons name="calendar-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>
              {busyAction === 'calendar' ? '写入中...' : '导入日历'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickToolPill}
            onPress={handleQuickWakeupAlarms}
            disabled={busyAction !== null}
          >
            <Ionicons name="alarm-outline" size={14} color={COLORS.white} />
            <Text style={styles.quickPillText}>
              {busyAction === 'alarm' ? '写入中...' : '本周闹钟'}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {!hasAnyCourses ? (
        <View style={styles.emptyState}>
          <View style={[styles.emptyIconCircle, { backgroundColor: colors.oceanLight }]}>
            <Ionicons name="school-outline" size={44} color={colors.oceanPrimary} />
          </View>
          <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>欢迎使用海大课表</Text>
          <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
            支持一键同步广东海洋大学教务课表、考试安排、绩点学分与情侣双人课表。账号密码仅在拉取时临时验证，拉取完成立即销毁，本地零留存。
          </Text>
          <TouchableOpacity style={styles.emptyPrimaryBtn} onPress={onOpenSync}>
            <Ionicons name="cloud-download-outline" size={19} color={COLORS.white} />
            <Text style={styles.emptyPrimaryText}>登录海大教务同步数据（用完即删）</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.emptySecondaryBtn,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            onPress={onLoadSampleData}
          >
            <Ionicons name="sparkles-outline" size={17} color={colors.oceanPrimary} />
            <Text style={[styles.emptySecondaryText, { color: colors.oceanPrimary }]}>
              加载海大示例数据体验课表 / 情侣同屏 / 绩点
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.emptySecondaryBtn,
              {
                borderColor: isDark ? '#831843' : '#FBCFE8',
                backgroundColor: isDark ? '#3B0726' : '#FDF2F8',
              },
            ]}
            onPress={() => setCoupleModalOpen(true)}
          >
            <Ionicons name="heart-outline" size={17} color={isDark ? '#F472B6' : '#DB2777'} />
            <Text style={[styles.emptySecondaryText, { color: isDark ? '#F9A8D4' : '#DB2777' }]}>
              开启情侣课表（口令互传 / 面对面代拉取）
            </Text>
          </TouchableOpacity>
          <Text style={{ fontSize: 11.5, color: colors.textMuted, marginTop: 16, fontWeight: '600' }}>
            powered by 种果仁
          </Text>
        </View>
      ) : (
        <>
          {/* Couple Live Status & Weekly Insights Banner */}
          {viewMode !== 'mine' && coupleSchedule && coupleInsights && (
            <TouchableOpacity
              style={[
                styles.coupleInsightBanner,
                isDark && { backgroundColor: '#2D0A22', borderBottomColor: '#5B1443' },
              ]}
              activeOpacity={0.85}
              onPress={() => setCoupleModalOpen(true)}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={[styles.coupleHeadline, isDark && { color: '#FBCFE8' }]}
                  numberOfLines={1}
                >
                  {coupleInsights.liveHeadline}
                </Text>
                <Text
                  style={[styles.coupleSubline, isDark && { color: '#F472B6' }]}
                  numberOfLines={1}
                >
                  {coupleInsights.liveSubline}
                  {coupleInsights.togetherSessionsCount > 0
                    ? ` · 同堂 ${coupleInsights.togetherSessionsCount} 节`
                    : ''}
                  {coupleInsights.sameBuildingSessionsCount > 0
                    ? ` · 同楼 ${coupleInsights.sameBuildingSessionsCount} 次`
                    : ''}
                </Text>
              </View>
              <View
                style={[
                  styles.coupleManageBadge,
                  isDark && { backgroundColor: '#4C1433', borderColor: '#831843' },
                ]}
              >
                <Text style={[styles.coupleManageText, isDark && { color: '#FBCFE8' }]}>管理</Text>
              </View>
            </TouchableOpacity>
          )}

          {/* Schedule Change Diff Alert Banner */}
          {viewMode === 'mine' &&
            lastScheduleDiff &&
            !lastScheduleDiff.dismissed &&
            lastScheduleDiff.entries.length > 0 && (
              <TouchableOpacity
                style={[
                  styles.diffBanner,
                  isDark && { backgroundColor: colors.amberLight, borderBottomColor: '#78350F' },
                ]}
                activeOpacity={0.85}
                onPress={() => setDiffModalOpen(true)}
              >
                <Ionicons
                  name="notifications-circle"
                  size={18}
                  color={isDark ? colors.amber : '#B45309'}
                />
                <Text
                  style={[styles.diffBannerText, isDark && { color: '#FDE68A' }]}
                  numberOfLines={1}
                >
                  检测到 {lastScheduleDiff.entries.length} 处课表变动（
                  {lastScheduleDiff.entries[0]?.courseName} 等）· 点击查看详情
                </Text>
                <Ionicons
                  name="chevron-forward"
                  size={16}
                  color={isDark ? colors.amber : '#B45309'}
                />
              </TouchableOpacity>
            )}

          {/* Exam Schedule Quick-Jump / Current-Week Notice Banner */}
          {viewMode === 'mine' &&
            showExamsInSchedule &&
            (weekExams.length > 0 || examWeeksSummary.nearestUpcoming) && (
              <TouchableOpacity
                style={[
                  styles.examNoticeBanner,
                  isDark && { backgroundColor: '#3B0718', borderBottomColor: '#881337' },
                ]}
                activeOpacity={0.85}
                onPress={() => {
                  if (weekExams.length > 0) {
                    if (onOpenExamsTab) {
                      onOpenExamsTab();
                    } else {
                      setActiveExamModalPayload({
                        exams: weekExams,
                        overlappedCourses: [],
                      });
                    }
                    return;
                  }
                  const nearest = examWeeksSummary.nearestUpcoming;
                  if (!nearest) return;
                  if (nearest.week >= 1 && nearest.week <= settings.totalWeeks) {
                    setSelectedWeek(nearest.week);
                  } else {
                    setActiveExamModalPayload({
                      exams: [nearest],
                      overlappedCourses: [],
                    });
                  }
                }}
              >
                <Ionicons
                  name="school"
                  size={15}
                  color={isDark ? '#FB7185' : '#E11D48'}
                />
                <Text
                  style={[
                    styles.examNoticeText,
                    isDark && { color: '#FFE4E6' },
                  ]}
                  numberOfLines={1}
                >
                  {weekExams.length > 0
                    ? `第 ${selectedWeek} 周有 ${weekExams.length} 场考试（${weekExams
                        .slice(0, 2)
                        .map((e) => e.exam.courseName)
                        .join('、')}${weekExams.length > 2 ? ' 等' : ''}）· 点击网格看座位`
                    : (() => {
                        const nearest = examWeeksSummary.nearestUpcoming!;
                        const weekLabel =
                          nearest.week >= 1 && nearest.week <= settings.totalWeeks
                            ? `第 ${nearest.week} 周`
                            : nearest.dateStr;
                        return `最近考试：${nearest.exam.courseName}（${nearest.countdown.label} · ${weekLabel}）`;
                      })()}
                </Text>
                <View
                  style={[
                    styles.examNoticePill,
                    isDark && { backgroundColor: '#881337' },
                  ]}
                >
                  <Text
                    style={[
                      styles.examNoticePillText,
                      isDark && { color: '#FFE4E6' },
                    ]}
                  >
                    {weekExams.length > 0
                      ? '考试页 ›'
                      : examWeeksSummary.nearestUpcoming &&
                          examWeeksSummary.nearestUpcoming.week >= 1 &&
                          examWeeksSummary.nearestUpcoming.week <= settings.totalWeeks
                        ? `跳第${examWeeksSummary.nearestUpcoming.week}周`
                        : '看详情'}
                  </Text>
                </View>
              </TouchableOpacity>
            )}

          {/* Unparsed courses explicit warning banner */}
          {viewMode === 'mine' && unparsedCourses.length > 0 && (
            <View
              style={[
                styles.unparsedBanner,
                isDark && { backgroundColor: colors.amberLight },
              ]}
            >
              <Ionicons name="warning-outline" size={14} color={colors.amber} />
              <Text
                style={{ flex: 1, fontSize: 11, color: isDark ? '#FDE68A' : '#92400E' }}
                numberOfLines={2}
              >
                有 {unparsedCourses.length} 门课程缺少星期/节次/周次（
                {unparsedCourses.map((c) => c.name).slice(0, 2).join('、')}
                ），已跳过网格与日历导出。
              </Text>
            </View>
          )}

          {/* Today's Spotlight (honors holiday & makeup overrides + today's exams) */}
          {viewMode !== 'couple' &&
            (todayCourses.length > 0 ||
              todayExams.length > 0 ||
              todayResolvedData.resolved.badgeText) && (
              <View
                style={[
                  styles.todayBanner,
                  { backgroundColor: colors.surface, borderBottomColor: colors.border },
                ]}
              >
                <TouchableOpacity
                  style={[
                    styles.todayBadge,
                    { backgroundColor: colors.oceanTint, borderColor: colors.oceanLight },
                    todayExams.length > 0 &&
                      !todayResolvedData.resolved.isHoliday &&
                      !todayResolvedData.resolved.isMakeup && {
                        backgroundColor: isDark ? '#4C0519' : '#FFF1F2',
                        borderColor: isDark ? '#FB7185' : '#FDA4AF',
                      },
                    todayResolvedData.resolved.isHoliday && {
                      backgroundColor: '#DC2626',
                      borderColor: '#DC2626',
                    },
                    todayResolvedData.resolved.isMakeup && {
                      backgroundColor: '#D97706',
                      borderColor: '#D97706',
                    },
                  ]}
                  onPress={() => setCalendarModalOpen(true)}
                >
                  <Text
                    style={[
                      styles.todayBadgeText,
                      {
                        color:
                          todayExams.length > 0 &&
                          !todayResolvedData.resolved.isHoliday &&
                          !todayResolvedData.resolved.isMakeup
                            ? isDark
                              ? '#FDA4AF'
                              : '#E11D48'
                            : colors.oceanPrimary,
                      },
                      (todayResolvedData.resolved.isHoliday ||
                        todayResolvedData.resolved.isMakeup) && { color: COLORS.white },
                    ]}
                  >
                    {todayResolvedData.resolved.badgeText
                      ? todayResolvedData.resolved.badgeText
                      : todayExams.length > 0 && todayCourses.length > 0
                        ? `今日 ${todayExams.length}考·${todayCourses.length}课`
                        : todayExams.length > 0
                          ? `今日 ${todayExams.length} 场考`
                          : `${viewMode === 'partner' ? `${partnerName}今日` : '今日'} ${todayCourses.length} 节`}
                  </Text>
                </TouchableOpacity>
                {todayResolvedData.resolved.isHoliday && todayExams.length === 0 ? (
                  <Text
                    style={[styles.todayHolidayText, { color: colors.danger }]}
                    numberOfLines={1}
                  >
                    法定节假日停课中 · 点击左侧标签查看校历调休
                  </Text>
                ) : (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    {todayExams.map((pe) => (
                      <TouchableOpacity
                        key={`today-exam-${pe.exam.id}`}
                        style={[
                          styles.todayChip,
                          styles.todayExamChip,
                          isDark && {
                            backgroundColor: '#4C0519',
                            borderColor: '#FB7185',
                          },
                        ]}
                        onPress={() =>
                          setActiveExamModalPayload({
                            exams: [pe],
                            overlappedCourses: [],
                          })
                        }
                      >
                        <Text
                          style={[
                            styles.todayChipTitle,
                            { color: isDark ? '#FFE4E6' : '#9F1239' },
                          ]}
                          numberOfLines={1}
                        >
                          [考] {pe.startText} {pe.exam.courseName}
                        </Text>
                        <Text
                          style={[
                            styles.todayChipSub,
                            { color: isDark ? '#FDA4AF' : '#BE123C' },
                          ]}
                          numberOfLines={1}
                        >
                          {pe.exam.location}
                          {pe.exam.seatNumber ? ` · 座${pe.exam.seatNumber}` : ''}
                        </Text>
                      </TouchableOpacity>
                    ))}
                    {todayCourses.map((c) => {
                      const span = getCourseTimeSpan(c, periods);
                      const overlappingToday = todayCourses.filter(
                        (other) =>
                          other.startSection <= c.endSection && c.startSection <= other.endSection
                      );
                      return (
                        <TouchableOpacity
                          key={c.id}
                          style={[
                            styles.todayChip,
                            {
                              backgroundColor: isDark ? colors.surfaceElevated : colors.bg,
                              borderWidth: isDark ? 1 : 0,
                              borderColor: colors.border,
                            },
                          ]}
                          onPress={() => setActiveModalCourses(overlappingToday)}
                        >
                          <Text
                            style={[styles.todayChipTitle, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {span.startText} {c.name}
                          </Text>
                          <Text
                            style={[styles.todayChipSub, { color: colors.textSecondary }]}
                            numberOfLines={1}
                          >
                            {c.customLocation?.trim() || c.location}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}
              </View>
            )}

          {/* Weekday Header Row (shows holiday / makeup-day badges) */}
          <View
            style={[
              styles.dayHeaderRow,
              {
                paddingRight: gridRightPad,
                backgroundColor: isGridEffectivelyDark ? '#0F172A' : COLORS.surface,
                borderBottomColor: isGridEffectivelyDark ? '#1E293B' : COLORS.border,
              },
            ]}
          >
            <View style={{ width: timeColWidth, alignItems: 'center', justifyContent: 'center' }}>
              <Text
                style={[
                  styles.monthLabel,
                  { color: isGridEffectivelyDark ? '#94A3B8' : COLORS.textSecondary },
                ]}
                maxFontSizeMultiplier={1.1}
              >
                {weekDates[0].getMonth() + 1}月
              </Text>
            </View>
            {DAY_LABELS.map((label, idx) => {
              const isToday = selectedWeek === currentWeek && idx + 1 === todayDow;
              const res = weekResolutions[idx];
              const examCount = dayExamCounts[idx] ?? 0;
              const hasExam = examCount > 0;
              const badgeShort = res.badgeText
                ? res.badgeText.length > 4
                  ? res.badgeText.slice(0, 4)
                  : res.badgeText
                : hasExam
                  ? `${formatShortDate(weekDates[idx])}考`
                  : formatShortDate(weekDates[idx]);
              return (
                <TouchableOpacity
                  key={label}
                  activeOpacity={0.8}
                  onPress={() => setCalendarModalOpen(true)}
                  style={[
                    styles.dayHeaderCell,
                    { width: colWidth },
                    isToday && styles.dayHeaderCellToday,
                    hasExam &&
                      !isToday &&
                      !res.isHoliday &&
                      !res.isMakeup && {
                        backgroundColor: isGridEffectivelyDark ? '#4C0519' : '#FFF1F2',
                        borderRadius: 6,
                      },
                    res.isHoliday &&
                      !isToday && {
                        backgroundColor: isGridEffectivelyDark ? '#450A0A' : '#FEF2F2',
                        borderRadius: 6,
                      },
                    res.isMakeup &&
                      !isToday && {
                        backgroundColor: isGridEffectivelyDark ? '#451A03' : '#FFFBEB',
                        borderRadius: 6,
                      },
                  ]}
                >
                  <Text
                    style={[
                      styles.dayHeaderText,
                      { color: isGridEffectivelyDark ? '#F8FAFC' : COLORS.textPrimary },
                      isToday && styles.dayHeaderTextToday,
                      hasExam &&
                        !isToday &&
                        !res.isHoliday &&
                        !res.isMakeup && {
                          color: isGridEffectivelyDark ? '#FDA4AF' : '#BE123C',
                        },
                      res.isHoliday &&
                        !isToday && { color: isGridEffectivelyDark ? '#FCA5A5' : '#DC2626' },
                      res.isMakeup &&
                        !isToday && { color: isGridEffectivelyDark ? '#FCD34D' : '#D97706' },
                    ]}
                    maxFontSizeMultiplier={1.1}
                  >
                    周{label}
                  </Text>
                  <Text
                    style={[
                      styles.dayDateText,
                      { color: isGridEffectivelyDark ? '#94A3B8' : COLORS.textMuted },
                      isToday && styles.dayDateTextToday,
                      hasExam &&
                        !isToday &&
                        !res.isHoliday &&
                        !res.isMakeup && {
                          color: isGridEffectivelyDark ? '#FFE4E6' : '#E11D48',
                          fontWeight: '800',
                        },
                      res.isHoliday &&
                        !isToday && {
                          color: isGridEffectivelyDark ? '#FECACA' : '#DC2626',
                          fontWeight: '700',
                        },
                      res.isMakeup &&
                        !isToday && {
                          color: isGridEffectivelyDark ? '#FDE68A' : '#B45309',
                          fontWeight: '700',
                        },
                    ]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                    maxFontSizeMultiplier={1.1}
                  >
                    {badgeShort}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Timetable Grid with Custom Wallpaper / Preset Background + Horizontal Week Swipe */}
          <View
            {...weekSwipeResponder.panHandlers}
            style={[
              styles.gridContainerWrap,
              { backgroundColor: effectiveGridBg },
            ]}
          >
            {hasCustomPhotoBg && resolvedCustomBgUri && (
              <>
                <Image
                  source={{ uri: resolvedCustomBgUri }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
                <View
                  pointerEvents="none"
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      backgroundColor: isGridEffectivelyDark
                        ? `rgba(15, 23, 42, ${appearance.backgroundDimOpacity ?? 0.25})`
                        : `rgba(255, 255, 255, ${appearance.backgroundDimOpacity ?? 0.25})`,
                    },
                  ]}
                />
              </>
            )}
            <ScrollView style={styles.gridScroll} contentContainerStyle={{ paddingBottom: 24 }}>
              <View style={[styles.gridBody, { paddingRight: gridRightPad }]}>
                {/* Left Period Column */}
                <View style={{ width: timeColWidth }}>
                  {Array.from({ length: visibleSections }, (_, i) => {
                    const sec = i + 1;
                    const p = periods.find((item) => item.section === sec);
                    return (
                      <View
                        key={sec}
                        style={[styles.timeCell, { borderBottomColor: gridLineColor }]}
                      >
                        <Text
                          style={[
                            styles.sectionNum,
                            { color: isGridEffectivelyDark ? '#E2E8F0' : COLORS.textSecondary },
                          ]}
                          maxFontSizeMultiplier={1.1}
                        >
                          {sec}
                        </Text>
                        <Text
                          style={[
                            styles.sectionTime,
                            { color: isGridEffectivelyDark ? '#94A3B8' : COLORS.textSecondary },
                          ]}
                          maxFontSizeMultiplier={1.05}
                        >
                          {p?.start ?? ''}
                        </Text>
                        {p?.end ? (
                          <Text
                            style={[
                              styles.sectionEndTime,
                              { color: isGridEffectivelyDark ? '#64748B' : COLORS.textMuted },
                            ]}
                            maxFontSizeMultiplier={1.05}
                          >
                            {p.end}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>

                {/* 7-Day Columns */}
                <View style={[styles.columnsWrap, { height: visibleSections * ROW_HEIGHT }]}>
                  {/* Interactive Empty Grid Cells (tap any slot to add custom course) */}
                  {Array.from({ length: visibleSections }, (_, sIdx) => (
                    <View
                      key={`row-${sIdx}`}
                      style={[
                        styles.gridRowLine,
                        {
                          top: sIdx * ROW_HEIGHT,
                          height: ROW_HEIGHT,
                          flexDirection: 'row',
                          borderBottomColor: gridLineColor,
                        },
                      ]}
                    >
                      {Array.from({ length: 7 }, (__, dIdx) => (
                        <TouchableOpacity
                          key={`empty-${dIdx}-${sIdx}`}
                          activeOpacity={0.5}
                          style={{
                            width: colWidth,
                            height: ROW_HEIGHT,
                            borderRightWidth: StyleSheet.hairlineWidth,
                            borderRightColor: gridLineColor,
                          }}
                          onPress={() => {
                            const startSec = sIdx + 1;
                            const endSec = Math.min(visibleSections, startSec + 1);
                            setManualModalState({
                              visible: true,
                              dayOfWeek: dIdx + 1,
                              startSection: startSec,
                              endSection: endSec,
                            });
                          }}
                        />
                      ))}
                    </View>
                  ))}

                  {/* Couple Mode Shared Free Slot Hints */}
                  {viewMode === 'couple' &&
                    coupleInsights &&
                    settings.highlightCoupleFreeSlots !== false &&
                    coupleInsights.sharedFreeBlocks.map((free) => {
                      const occupiedByNonCurrent = courseClusters.some(
                        (cl) =>
                          cl.dayOfWeek === free.dayOfWeek &&
                          cl.startSection <= free.endSection &&
                          cl.endSection >= free.startSection
                      );
                      const occupiedByExam = examSlots.some(
                        (slot) =>
                          slot.dayOfWeek === free.dayOfWeek &&
                          slot.startSection <= free.endSection &&
                          slot.endSection >= free.startSection
                      );
                      if (occupiedByNonCurrent || occupiedByExam) return null;
                      const top = (free.startSection - 1) * ROW_HEIGHT + 3;
                      const height = (free.endSection - free.startSection + 1) * ROW_HEIGHT - 6;
                      const left = (free.dayOfWeek - 1) * colWidth + 3;
                      const width = colWidth - 6;
                      return (
                        <View
                          key={`free-${free.dayOfWeek}-${free.startSection}`}
                          pointerEvents="none"
                          style={[
                            styles.coupleFreeCard,
                            isGridEffectivelyDark && {
                              borderColor: '#9D174D',
                              backgroundColor: 'rgba(80, 7, 36, 0.55)',
                            },
                            { top, left, width, height },
                          ]}
                        >
                          <Text
                            style={[
                              styles.coupleFreeText,
                              isGridEffectivelyDark && { color: '#F9A8D4' },
                            ]}
                            maxFontSizeMultiplier={1.1}
                          >
                            ♡ 共同没课
                          </Text>
                          <Text
                            style={[
                              styles.coupleFreeSub,
                              isGridEffectivelyDark && { color: '#FBCFE8' },
                            ]}
                            maxFontSizeMultiplier={1.1}
                          >
                            {free.startText}
                          </Text>
                        </View>
                      );
                    })}

                  {/* Clustered Course Cards & Exam Cards */}
                  {courseClusters.map(renderClusterCard)}
                  {examSlots.map(renderExamSlotCard)}
                </View>
              </View>
            </ScrollView>
          </View>
        </>
      )}

      <CourseDetailModal
        courses={activeModalCourses}
        selectedWeek={selectedWeek}
        settings={settings}
        partnerName={partnerName}
        existingAlarms={alarms}
        onClose={() => setActiveModalCourses([])}
        onAlarmCreated={(alarm) => onAlarmsAdded([alarm])}
        onUpdateCourse={(updated) => {
          onUpdateCourse?.(updated);
          setActiveModalCourses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }}
        onAddManualCourseInSlot={(day, startSec, endSec) =>
          setManualModalState({
            visible: true,
            dayOfWeek: day,
            startSection: startSec,
            endSection: endSec,
          })
        }
        onDeleteManualCourse={onDeleteManualCourse}
      />

      <ExamDetailModal
        payload={activeExamModalPayload}
        settings={settings}
        existingAlarms={alarms}
        onClose={() => setActiveExamModalPayload(null)}
        onDismiss={flushPendingModalAction}
        onAlarmsAdded={onAlarmsAdded}
        onViewOverlappedCourses={(overlapped) =>
          handoffAfterModalClose(
            () => setActiveExamModalPayload(null),
            () => setActiveModalCourses(overlapped)
          )
        }
        onDeleteExam={
          onDeleteExam
            ? (examId) => {
                onDeleteExam(examId);
                setActiveExamModalPayload((prev) => {
                  if (!prev) return null;
                  const nextExams = prev.exams.filter((item) => item.exam.id !== examId);
                  return nextExams.length > 0 ? { ...prev, exams: nextExams } : null;
                });
              }
            : undefined
        }
        onOpenExamsTab={onOpenExamsTab}
      />

      <WeekPickerModal
        visible={weekPickerOpen}
        totalWeeks={settings.totalWeeks}
        currentWeek={currentWeek}
        selectedWeek={selectedWeek}
        activeTermKey={activeTermKey}
        termLabel={termLabel}
        termArchives={termArchives}
        examCountByWeek={showExamsInSchedule ? examWeeksSummary.examCountByWeek : undefined}
        onSelectWeek={(w) => setSelectedWeek(w)}
        onSelectTermArchive={(key) => onSwitchTermArchive?.(key)}
        onClose={() => setWeekPickerOpen(false)}
      />

      <ManualCourseModal
        visible={manualModalState.visible}
        initialDayOfWeek={manualModalState.dayOfWeek}
        initialStartSection={manualModalState.startSection}
        initialEndSection={manualModalState.endSection}
        totalWeeks={settings.totalWeeks}
        onClose={() => setManualModalState((s) => ({ ...s, visible: false }))}
        onSave={onAddManualCourse}
      />

      <CoupleScheduleModal
        visible={coupleModalOpen}
        myCourses={courses}
        termLabel={termLabel}
        settings={settings}
        coupleSchedule={coupleSchedule}
        onClose={() => setCoupleModalOpen(false)}
        onDismiss={flushPendingModalAction}
        onSaveCoupleSchedule={(profile) => {
          onSaveCoupleSchedule(profile);
          if (profile) {
            setViewMode('couple');
          }
        }}
        onUpdateSettings={onUpdateSettings}
        onOpenPartnerEphemeralSync={(nickname) =>
          handoffAfterModalClose(
            () => setCoupleModalOpen(false),
            () => onOpenPartnerSync(nickname)
          )
        }
      />

      <EmptyClassroomModal
        visible={emptyRoomModalOpen}
        snapshot={emptyClassroomSnapshot}
        courses={courses}
        coupleSchedule={coupleSchedule}
        academicYear={academicYear}
        semesterCode={semesterCode}
        currentWeek={currentWeek}
        settings={settings}
        onClose={() => setEmptyRoomModalOpen(false)}
        onDismiss={flushPendingModalAction}
        onRequestLiveQuery={(params) =>
          handoffAfterModalClose(
            () => setEmptyRoomModalOpen(false),
            () => onRequestEmptyClassroomQuery(params)
          )
        }
      />

      <CampusCourseSearchModal
        visible={campusSearchModalOpen}
        lastResult={campusSearchHistory}
        myCourses={courses}
        academicYear={academicYear}
        semesterCode={semesterCode}
        onClose={() => setCampusSearchModalOpen(false)}
        onDismiss={flushPendingModalAction}
        onRequestLiveSearch={(query) =>
          handoffAfterModalClose(
            () => setCampusSearchModalOpen(false),
            () => onRequestCampusCourseSearch(query)
          )
        }
        onAddAuditCourse={onAddManualCourse}
      />

      <AcademicCalendarModal
        visible={calendarModalOpen}
        termLabel={termLabel}
        exams={exams}
        settings={settings}
        onUpdateSettings={onUpdateSettings}
        onJumpToWeek={(w) => setSelectedWeek(w)}
        onClose={() => setCalendarModalOpen(false)}
      />

      <ScheduleDiffModal
        visible={diffModalOpen}
        report={lastScheduleDiff}
        onDismissReport={onDismissScheduleDiff}
        onClose={() => setDiffModalOpen(false)}
      />

      <ScheduleAppearanceModal
        visible={appearanceModalOpen}
        settings={settings}
        onUpdateSettings={onUpdateSettings}
        onOpenPosterExport={() =>
          handoffAfterModalClose(
            () => setAppearanceModalOpen(false),
            () => setPosterModalOpen(true)
          )
        }
        onDismiss={flushPendingModalAction}
        onClose={() => setAppearanceModalOpen(false)}
      />

      <SchedulePosterModal
        visible={posterModalOpen}
        courses={courses}
        exams={exams}
        coupleSchedule={coupleSchedule}
        selectedWeek={selectedWeek}
        termLabel={termLabel}
        viewMode={viewMode}
        settings={settings}
        onClose={() => setPosterModalOpen(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    backgroundColor: COLORS.oceanDeep,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 11,
  },
  headerCoupleTint: {
    backgroundColor: '#3B0764',
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  termSub: {
    fontSize: 11,
    color: '#93C5FD',
    fontWeight: '600',
  },
  weekNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 3,
    gap: 6,
  },
  weekArrow: {
    padding: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  weekTitle: {
    fontSize: 17.5,
    fontWeight: '700',
    color: COLORS.white,
  },
  backToNowBtn: {
    backgroundColor: COLORS.coral,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginLeft: 2,
  },
  backToNowText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: COLORS.white,
  },
  syncHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.oceanLight,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    gap: 4,
  },
  syncHeaderBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.oceanDeep,
  },
  modeFilterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 9,
    gap: 6,
  },
  coupleSegment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 999,
    padding: 2,
  },
  segBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4.5,
    paddingHorizontal: 4,
    borderRadius: 999,
    gap: 2,
  },
  segBtnCompact: {
    flex: 0.85,
  },
  segBtnCoupleWide: {
    flex: 1.4,
    paddingHorizontal: 5,
  },
  segBtnActive: {
    backgroundColor: COLORS.white,
  },
  segBtnCoupleActive: {
    backgroundColor: '#FCE7F3',
  },
  segBtnText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.85)',
  },
  segBtnTextActive: {
    color: COLORS.oceanDeep,
  },
  segBtnTextCoupleActive: {
    color: '#9D174D',
  },
  coupleGearBtn: {
    paddingHorizontal: 5,
    paddingVertical: 4,
  },
  filterTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 9,
    paddingVertical: 5.5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
    gap: 4,
  },
  filterTogglePillActive: {
    backgroundColor: '#BAE6FD',
  },
  filterToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#CBD5E1',
  },
  filterToggleTextActive: {
    color: COLORS.oceanDeep,
  },
  addCourseHeaderPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 5.5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
    gap: 2,
  },
  addCourseHeaderText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.white,
  },
  quickRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  quickPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
    paddingVertical: 6.5,
    borderRadius: 10,
    gap: 5,
  },
  quickPillText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: COLORS.white,
  },
  coupleInsightBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FDF2F8',
    borderBottomWidth: 1,
    borderBottomColor: '#FBCFE8',
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 8,
  },
  coupleHeadline: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#831843',
  },
  coupleSubline: {
    fontSize: 11,
    color: '#9D174D',
    marginTop: 1,
  },
  coupleManageBadge: {
    backgroundColor: '#FCE7F3',
    borderWidth: 1,
    borderColor: '#F9A8D4',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  coupleManageText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#BE185D',
  },
  unparsedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.amberLight,
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 6,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  emptyIconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: COLORS.oceanLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.oceanDeep,
  },
  emptyDesc: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: 8,
    marginBottom: 20,
  },
  emptyPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.oceanPrimary,
    paddingHorizontal: 20,
    height: 48,
    borderRadius: 14,
    width: '100%',
    gap: 8,
  },
  emptyPrimaryText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.white,
  },
  emptySecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.oceanLight,
    paddingHorizontal: 18,
    height: 44,
    borderRadius: 12,
    width: '100%',
    marginTop: 10,
    gap: 6,
  },
  emptySecondaryText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.oceanPrimary,
  },
  todayBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  todayBadge: {
    backgroundColor: COLORS.oceanTint,
    borderWidth: 1,
    borderColor: COLORS.oceanLight,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  todayBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.oceanPrimary,
  },
  todayChip: {
    backgroundColor: COLORS.bg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginRight: 8,
    maxWidth: 185,
  },
  todayChipTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  todayChipSub: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  dayHeaderRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingVertical: 6,
    paddingRight: 12,
  },
  monthLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  dayHeaderCell: {
    alignItems: 'center',
    paddingVertical: 3,
    borderRadius: 8,
  },
  dayHeaderCellToday: {
    backgroundColor: COLORS.oceanPrimary,
  },
  dayHeaderText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  dayHeaderTextToday: {
    color: COLORS.white,
  },
  dayDateText: {
    fontSize: 10,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  dayDateTextToday: {
    color: '#E0F2FE',
  },
  gridScroll: {
    flex: 1,
  },
  gridBody: {
    flexDirection: 'row',
    paddingRight: 12,
  },
  timeCell: {
    height: ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.borderLight,
  },
  sectionNum: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  sectionTime: {
    fontSize: 8.5,
    color: COLORS.textSecondary,
    marginTop: 1,
    fontWeight: '600',
  },
  sectionEndTime: {
    fontSize: 8,
    color: COLORS.textMuted,
    marginTop: 0.5,
  },
  columnsWrap: {
    flex: 1,
    position: 'relative',
  },
  gridRowLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.borderLight,
  },
  coupleFreeCard: {
    position: 'absolute',
    borderRadius: 7,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#F9A8D4',
    backgroundColor: 'rgba(253, 242, 248, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 2,
  },
  coupleFreeText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#DB2777',
    textAlign: 'center',
  },
  coupleFreeSub: {
    fontSize: 8.5,
    color: '#EC4899',
    marginTop: 1,
  },
  courseCard: {
    position: 'absolute',
    borderRadius: 8,
    borderLeftWidth: 3,
    paddingHorizontal: 3.5,
    paddingVertical: 3.5,
    overflow: 'hidden',
  },
  courseCardNonCurrent: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderLeftWidth: 3,
    opacity: 0.88,
  },
  courseCardStacked: {
    borderBottomWidth: 2.5,
    borderBottomColor: 'rgba(15, 23, 42, 0.16)',
  },
  inlineTopBadge: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    marginBottom: 2,
  },
  inlineTopBadgeText: {
    fontSize: 8,
    lineHeight: 10,
    fontWeight: '800',
    color: COLORS.white,
  },
  otherWeekFooterPill: {
    marginTop: 'auto',
    alignSelf: 'stretch',
    backgroundColor: 'rgba(100, 116, 139, 0.14)',
    borderRadius: 4,
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  otherWeekFooterText: {
    fontSize: 7.5,
    lineHeight: 9.5,
    fontWeight: '700',
    color: '#475569',
    textAlign: 'center',
  },
  prefixTagText: {
    fontSize: 8.5,
    lineHeight: 10.5,
    fontWeight: '800',
    marginBottom: 1,
  },
  cardName: {
    fontSize: 10.5,
    fontWeight: '700',
    lineHeight: 13,
  },
  cardRoom: {
    fontSize: 9,
    marginTop: 1.5,
    lineHeight: 11,
  },
  nonWeekRangeText: {
    fontSize: 8.5,
    color: '#64748B',
    marginTop: 1.5,
  },
  cardTeacher: {
    fontSize: 8.5,
    marginTop: 1.5,
    opacity: 0.85,
  },
  secondCourseStrip: {
    marginTop: 'auto',
    backgroundColor: 'rgba(15, 23, 42, 0.07)',
    borderRadius: 4,
    paddingHorizontal: 3,
    paddingVertical: 1.5,
  },
  secondCourseStripText: {
    fontSize: 8.5,
    fontWeight: '700',
    color: '#334155',
  },
  dualPartnerWrap: {
    flex: 1,
    justifyContent: 'space-between',
  },
  dualHalfBox: {
    flex: 1,
    justifyContent: 'center',
  },
  dualDivider: {
    height: 1,
    backgroundColor: 'rgba(236, 72, 153, 0.22)',
    marginVertical: 2,
  },
  dualMineTag: {
    fontSize: 8,
    fontWeight: '800',
    color: '#0369A1',
  },
  dualMineName: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#0C4A6E',
    lineHeight: 11.5,
  },
  dualPartnerTag: {
    fontSize: 8,
    fontWeight: '800',
    color: '#BE185D',
  },
  dualPartnerName: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#831843',
    lineHeight: 11.5,
  },
  dualRoomText: {
    fontSize: 8,
    color: '#64748B',
  },
  quickRowScroll: {
    flexDirection: 'row',
    gap: 7,
    marginTop: 9,
    paddingRight: 8,
  },
  quickToolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.16)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  diffBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.amberLight,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#FDE68A',
  },
  diffBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#92400E',
  },
  todayHolidayText: {
    flex: 1,
    fontSize: 12,
    color: '#B91C1C',
    fontWeight: '600',
    marginLeft: 8,
  },
  gridContainerWrap: {
    flex: 1,
    position: 'relative',
  },
  quickToolExamPillActive: {
    backgroundColor: '#FFE4E6',
  },
  quickToolExamPillTextActive: {
    color: '#9F1239',
    fontWeight: '700',
  },
  examNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFF1F2',
    paddingHorizontal: 12,
    paddingVertical: 6.5,
    borderBottomWidth: 1,
    borderBottomColor: '#FECDD3',
  },
  examNoticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#9F1239',
  },
  examNoticePill: {
    backgroundColor: '#FFE4E6',
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  examNoticePillText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#BE123C',
  },
  todayExamChip: {
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#FDA4AF',
  },
  examGridCard: {
    borderWidth: 1,
    borderLeftWidth: 3.5,
  },
  examCardTime: {
    fontSize: 8.5,
    fontWeight: '700',
    marginTop: 1,
    lineHeight: 10.5,
  },
  examFooterPill: {
    marginTop: 'auto',
    alignSelf: 'stretch',
    backgroundColor: 'rgba(190, 18, 60, 0.12)',
    borderRadius: 4,
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  examFooterText: {
    fontSize: 7.5,
    lineHeight: 9.5,
    fontWeight: '700',
    textAlign: 'center',
  },
});
