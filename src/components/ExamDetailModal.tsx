import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { lookupGdouBuildingGuide } from '../constants/gdouBuildings';
import { DAY_FULL_LABELS } from '../constants/gdouTimetable';
import {
  createExamAlarms,
  openAppSystemSettings,
  setNativeAndroidSystemClockAlarm,
} from '../services/alarmService';
import { openSystemClockOrGuide, showAlarmErrorAlert } from '../services/alarmUiHelper';
import { syncExamsToCalendar } from '../services/calendarService';
import { parseExamIsoLocal } from '../services/examParser';
import { ProjectedTimetableExam } from '../services/examScheduleMapper';
import { AppColorPalette } from '../theme/colors';
import { useAppTheme } from '../theme/ThemeContext';
import { AlarmRule, AppSettings, CourseItem } from '../types/models';

export interface ActiveExamModalPayload {
  exams: ProjectedTimetableExam[];
  overlappedCourses: CourseItem[];
}

interface Props {
  payload: ActiveExamModalPayload | null;
  settings: AppSettings;
  existingAlarms?: AlarmRule[];
  onClose: () => void;
  onDismiss?: () => void;
  onAlarmsAdded: (alarms: AlarmRule[]) => void;
  onViewOverlappedCourses?: (courses: CourseItem[]) => void;
  onDeleteExam?: (examId: string) => void;
  onOpenExamsTab?: () => void;
}

export const ExamDetailModal: React.FC<Props> = ({
  payload,
  settings,
  existingAlarms,
  onClose,
  onDismiss,
  onAlarmsAdded,
  onViewOverlappedCourses,
  onDeleteExam,
  onOpenExamsTab,
}) => {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Retain last payload during close transition so iOS Modal `onDismiss` fires reliably.
  const lastPayloadRef = useRef<ActiveExamModalPayload | null>(payload);
  if (payload && payload.exams.length > 0) {
    lastPayloadRef.current = payload;
  }

  useEffect(() => {
    setActiveIndex(0);
    setGuideOpen(false);
  }, [payload]);

  const visible = Boolean(payload && payload.exams.length > 0);
  const displayPayload = visible ? payload : lastPayloadRef.current;

  if (!displayPayload || displayPayload.exams.length === 0) {
    return null;
  }

  const displayExams = displayPayload.exams;
  const overlappedCourses = displayPayload.overlappedCourses;
  const safeIndex = Math.min(activeIndex, displayExams.length - 1);
  const current = displayExams[safeIndex];
  const { exam, countdown } = current;
  const dayLabel = DAY_FULL_LABELS[current.dayOfWeek - 1] ?? `周${current.dayOfWeek}`;
  const buildingGuide = lookupGdouBuildingGuide(exam.location, exam.campus);

  const hasConflict =
    displayExams.length > 1 &&
    displayExams.some((a, i) =>
      displayExams.some((b, j) => j > i && a.startMin < b.endMin && b.startMin < a.endMin)
    );

  const countdownStyle =
    countdown.status === 'today'
      ? { bg: colors.danger, text: colors.white }
      : countdown.status === 'upcoming'
        ? { bg: colors.coral, text: colors.white }
        : countdown.status === 'past'
          ? { bg: isDark ? '#334155' : '#E2E8F0', text: colors.textSecondary }
          : { bg: colors.oceanPrimary, text: colors.white };

  const handleAddToCalendar = async () => {
    setBusy(true);
    try {
      const res = await syncExamsToCalendar([exam], { replaceExisting: false });
      if (res.eventsCreated + res.eventsUpdated > 0) {
        Alert.alert(
          '考试已同步到系统日历',
          `《${exam.courseName}》考试日程已${res.eventsUpdated > 0 ? '更新' : '写入'}至「${res.calendarTitle}」，已附带考前 1 天 + 考前 1 小时双重提醒。`
        );
      } else {
        Alert.alert('时间待公布', '该考试尚无明确时间，暂无法写入日历。');
      }
    } catch (err) {
      Alert.alert('写入日历失败', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleExamAlarm = async () => {
    setBusy(true);
    try {
      const { created, systemClockGroupsCount, systemEngine, fallbackReason } =
        await createExamAlarms([exam], settings, existingAlarms);
      if (created.length > 0 || systemClockGroupsCount > 0) {
        if (created.length > 0) onAlarmsAdded(created);
        const isIosAlarmKit = Platform.OS === 'ios' && systemEngine === 'ios_alarmkit';
        const fallbackNote =
          Platform.OS === 'ios' && !isIosAlarmKit && fallbackReason
            ? `\n\n说明：${fallbackReason}，已改用高优先级系统铃声提醒。`
            : '';
        Alert.alert(
          Platform.OS === 'android' && systemClockGroupsCount > 0
            ? '已直接写入手机系统闹钟'
            : isIosAlarmKit
              ? '已直接写入 iOS 系统闹钟'
              : '考前闹钟已设定',
          Platform.OS === 'android' && systemClockGroupsCount > 0
            ? `已为《${exam.courseName}》在手机系统时钟创建考前 ${settings.examAdvanceMinutes} 分钟闹钟，并配置前晚 20:00 备考提醒。`
            : isIosAlarmKit
              ? `已通过 iOS 原生 AlarmKit 为《${exam.courseName}》写入 ${systemClockGroupsCount} 条系统级考前闹钟（穿透静音/专注模式）。`
              : `已为《${exam.courseName}》配置 ${created.length} 条提醒闹钟（已自动去重）。${fallbackNote}`,
          Platform.OS === 'ios'
            ? [
                { text: '完成', style: 'cancel' },
                { text: '系统权限设置', onPress: () => void openAppSystemSettings() },
              ]
            : [
                { text: '完成', style: 'cancel' },
                { text: '打开系统闹钟', onPress: () => void openSystemClockOrGuide(false) },
              ]
        );
      } else {
        Alert.alert('无法设置', '该考试时间已过或时间待定。');
      }
    } catch (err) {
      showAlarmErrorAlert('设定考试闹钟失败', err);
    } finally {
      setBusy(false);
    }
  };

  const handleAndroidExamClock = async () => {
    if (!exam.startIso) return;
    const start = parseExamIsoLocal(exam.startIso);
    const trigger = new Date(start.getTime() - (settings.examAdvanceMinutes || 90) * 60 * 1000);
    await setNativeAndroidSystemClockAlarm({
      hour: trigger.getHours(),
      minute: trigger.getMinutes(),
      message: `考试：${exam.courseName} (${exam.location}${exam.seatNumber ? ` 座位${exam.seatNumber}` : ''})`,
      skipUi: false,
    });
  };

  const handleConfirmDelete = () => {
    if (!onDeleteExam) return;
    Alert.alert('删除手动添加考试', `确定从课表与考试列表中移除《${exam.courseName}》吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '确认删除',
        style: 'destructive',
        onPress: () => {
          onDeleteExam(exam.id);
          if (displayExams.length <= 1) {
            onClose();
          } else {
            setActiveIndex(0);
          }
        },
      },
    ]);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={onDismiss}
    >
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(insets.bottom + 14, Platform.OS === 'ios' ? 28 : 20) },
          ]}
        >
          <ScrollView showsVerticalScrollIndicator={false} bounces={false}>
            {/* Multi-Exam Slot Switcher */}
            {displayExams.length > 1 && (
              <View style={styles.multiWrap}>
                <View style={styles.multiTopRow}>
                  <View style={styles.multiTitleRow}>
                    <Ionicons
                      name={hasConflict ? 'warning' : 'school'}
                      size={15}
                      color={hasConflict ? colors.danger : colors.coral}
                    />
                    <Text
                      style={[
                        styles.multiTitleText,
                        hasConflict && { color: colors.danger },
                      ]}
                    >
                      {hasConflict
                        ? `该时段存在 ${displayExams.length} 场时间冲突考试 · 点击切换（${safeIndex + 1}/${displayExams.length}）`
                        : `该时段共有 ${displayExams.length} 场考试安排（${safeIndex + 1}/${displayExams.length}）`}
                    </Text>
                  </View>
                  <View style={styles.pagerBtns}>
                    <TouchableOpacity
                      style={styles.pagerBtn}
                      onPress={() =>
                        setActiveIndex(
                          (idx) => (idx - 1 + displayExams.length) % displayExams.length
                        )
                      }
                    >
                      <Ionicons name="chevron-back" size={15} color={colors.oceanPrimary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.pagerBtn}
                      onPress={() => setActiveIndex((idx) => (idx + 1) % displayExams.length)}
                    >
                      <Ionicons name="chevron-forward" size={15} color={colors.oceanPrimary} />
                    </TouchableOpacity>
                  </View>
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.multiTabsScroll}
                >
                  {displayExams.map((item, idx) => {
                    const selected = idx === safeIndex;
                    return (
                      <TouchableOpacity
                        key={`${item.exam.id}-${idx}`}
                        style={[styles.multiTabChip, selected && styles.multiTabChipActive]}
                        onPress={() => setActiveIndex(idx)}
                      >
                        <Text
                          style={[
                            styles.multiTabName,
                            selected && { color: isDark ? '#FFE4E6' : '#881337' },
                          ]}
                          numberOfLines={1}
                        >
                          {item.exam.courseName}
                        </Text>
                        <Text style={styles.multiTabTime} numberOfLines={1}>
                          {item.startText}-{item.endText} · {item.exam.location}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* Overlapped Regular Courses Switch Banner */}
            {overlappedCourses.length > 0 && onViewOverlappedCourses && (
              <TouchableOpacity
                style={styles.overlappedCourseBanner}
                activeOpacity={0.82}
                onPress={() => onViewOverlappedCourses(overlappedCourses)}
              >
                <Ionicons name="layers-outline" size={15} color={colors.oceanPrimary} />
                <Text style={styles.overlappedCourseText} numberOfLines={1}>
                  同时段有 {overlappedCourses.length} 门课表课程（
                  {overlappedCourses
                    .slice(0, 2)
                    .map((c) => c.name)
                    .join('、')}
                  ）
                </Text>
                <Text style={styles.overlappedCourseLink}>查看原课 ›</Text>
              </TouchableOpacity>
            )}

            {/* Exam Hero Banner */}
            <View style={styles.banner}>
              <View style={{ flex: 1 }}>
                <View style={styles.tagRow}>
                  <View style={styles.examTypePill}>
                    <Ionicons name="school" size={11} color={isDark ? '#FFE4E6' : '#9F1239'} />
                    <Text style={styles.examTypePillText}>{exam.examType || '考试'}</Text>
                  </View>
                  <View style={[styles.countdownPill, { backgroundColor: countdownStyle.bg }]}>
                    <Text style={[styles.countdownPillText, { color: countdownStyle.text }]}>
                      {countdown.label}
                    </Text>
                  </View>
                  {exam.isManual && (
                    <View style={styles.manualPill}>
                      <Text style={styles.manualPillText}>手动录入</Text>
                    </View>
                  )}
                </View>

                <Text style={styles.courseTitle}>{exam.courseName}</Text>
                {exam.courseCode ? (
                  <Text style={styles.courseCode}>课程号：{exam.courseCode}</Text>
                ) : null}
              </View>
              <TouchableOpacity onPress={onClose} hitSlop={10}>
                <Ionicons
                  name="close-circle"
                  size={26}
                  color={isDark ? '#FDA4AF' : '#BE123C'}
                />
              </TouchableOpacity>
            </View>

            {/* Exam Metadata Rows */}
            <View style={styles.metaList}>
              <MetaRow
                icon="time-outline"
                label="考试时间"
                value={`${current.dateStr}（${dayLabel}） ${current.startText} - ${current.endText}`}
                colors={colors}
                styles={styles}
              />
              <MetaRow
                icon="calendar-outline"
                label="对应课表"
                value={`${current.week >= 1 ? `第 ${current.week} 周` : '学期外日期'} · 网格第 ${
                  current.startSection === current.endSection
                    ? current.startSection
                    : `${current.startSection}-${current.endSection}`
                } 节区间`}
                colors={colors}
                styles={styles}
              />
              <MetaRow
                icon="location-outline"
                label="考场地点"
                value={[exam.campus, exam.location].filter(Boolean).join(' · ') || '考场待公布'}
                colors={colors}
                styles={styles}
              />
              {exam.seatNumber ? (
                <View style={styles.seatHighlightRow}>
                  <Ionicons name="grid-outline" size={17} color={colors.coral} />
                  <Text style={styles.metaLabel}>座位号</Text>
                  <View style={styles.seatValuePill}>
                    <Text style={styles.seatValueText}>第 {exam.seatNumber} 号座位</Text>
                  </View>
                </View>
              ) : null}
              {exam.invigilator ? (
                <MetaRow
                  icon="person-outline"
                  label="监考/任课"
                  value={exam.invigilator}
                  colors={colors}
                  styles={styles}
                />
              ) : null}
            </View>

            {/* Offline GDOU Campus Building Guide */}
            {buildingGuide && (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => setGuideOpen((v) => !v)}
                style={styles.guideBox}
              >
                <View style={styles.guideHeader}>
                  <Ionicons name="navigate-circle-outline" size={16} color={colors.oceanPrimary} />
                  <Text style={styles.guideTitle}>
                    离线找考场 · {buildingGuide.campus} {buildingGuide.name}
                  </Text>
                  <Ionicons
                    name={guideOpen ? 'chevron-up' : 'chevron-down'}
                    size={15}
                    color={colors.textMuted}
                  />
                </View>
                <Text style={styles.guideZone}>片区：{buildingGuide.zone}</Text>
                {guideOpen && (
                  <View style={{ marginTop: 6, gap: 4 }}>
                    <Text style={styles.guideTip}>• 楼层规律：{buildingGuide.floorHint}</Text>
                    <Text style={styles.guideTip}>• 通勤建议：{buildingGuide.walkTip}</Text>
                  </View>
                )}
              </TouchableOpacity>
            )}

            {/* Quick Actions */}
            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.actionBtn, styles.calendarBtn]}
                onPress={() => void handleAddToCalendar()}
                disabled={busy}
              >
                <Ionicons name="calendar" size={18} color={colors.white} />
                <Text style={styles.actionBtnText}>将此考试同步至系统日历</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.actionBtn, styles.alarmBtn]}
                onPress={() => void handleScheduleExamAlarm()}
                disabled={busy}
              >
                <Ionicons name="alarm" size={18} color={colors.white} />
                <Text style={styles.actionBtnText} numberOfLines={1} adjustsFontSizeToFit>
                  {Platform.OS === 'android'
                    ? `设考前系统闹钟（提前 ${settings.examAdvanceMinutes} 分 + 前晚提醒）`
                    : `设 iOS 考前闹钟（提前 ${settings.examAdvanceMinutes} 分 + 前晚提醒）`}
                </Text>
              </TouchableOpacity>

              {Platform.OS === 'android' && exam.startIso && (
                <TouchableOpacity
                  style={[styles.actionBtn, styles.sysClockBtn]}
                  onPress={() => void handleAndroidExamClock()}
                  disabled={busy}
                >
                  <Ionicons name="options" size={18} color={colors.oceanPrimary} />
                  <Text style={[styles.actionBtnText, { color: colors.oceanPrimary }]}>
                    打开系统时钟面板手动微调铃声
                  </Text>
                </TouchableOpacity>
              )}

              <View style={styles.bottomSubRow}>
                {onOpenExamsTab && (
                  <TouchableOpacity
                    style={styles.subLinkBtn}
                    onPress={() => {
                      onClose();
                      onOpenExamsTab();
                    }}
                  >
                    <Ionicons name="school-outline" size={15} color={colors.oceanPrimary} />
                    <Text style={styles.subLinkText}>前往「考试」页管理</Text>
                  </TouchableOpacity>
                )}
                {exam.isManual && onDeleteExam && (
                  <TouchableOpacity style={styles.deleteBtn} onPress={handleConfirmDelete}>
                    <Ionicons name="trash-outline" size={15} color={colors.danger} />
                    <Text style={styles.deleteBtnText}>删除此手动考试</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const MetaRow: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  colors: AppColorPalette;
  styles: ReturnType<typeof createStyles>;
}> = ({ icon, label, value, colors, styles }) => (
  <View style={styles.metaRow}>
    <Ionicons name={icon} size={17} color={colors.coral} />
    <Text style={styles.metaLabel}>{label}</Text>
    <Text style={styles.metaValue}>{value}</Text>
  </View>
);

const createStyles = (colors: AppColorPalette, isDark: boolean) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: isDark ? 'rgba(2, 6, 23, 0.72)' : 'rgba(15, 23, 42, 0.48)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      borderTopWidth: isDark ? 1 : 0,
      borderTopColor: colors.border,
      padding: 18,
      maxHeight: '88%',
    },
    multiWrap: {
      backgroundColor: colors.surfaceElevated,
      borderRadius: 14,
      padding: 10,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: 10,
    },
    multiTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
      gap: 6,
    },
    multiTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      flex: 1,
    },
    multiTitleText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    pagerBtns: {
      flexDirection: 'row',
      gap: 6,
    },
    pagerBtn: {
      width: 26,
      height: 26,
      borderRadius: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    multiTabsScroll: {
      gap: 8,
    },
    multiTabChip: {
      width: 152,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    multiTabChipActive: {
      backgroundColor: isDark ? '#4C0519' : '#FFF1F2',
      borderColor: isDark ? '#FB7185' : '#E11D48',
      borderWidth: 1.5,
    },
    multiTabName: {
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    multiTabTime: {
      fontSize: 10,
      color: colors.textMuted,
      marginTop: 2,
    },
    overlappedCourseBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.oceanTint,
      borderWidth: 1,
      borderColor: colors.oceanLight,
      borderRadius: 12,
      paddingHorizontal: 11,
      paddingVertical: 8,
      marginBottom: 10,
    },
    overlappedCourseText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '600',
      color: colors.textPrimary,
    },
    overlappedCourseLink: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.oceanPrimary,
    },
    banner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      borderRadius: 16,
      borderLeftWidth: 4,
      padding: 14,
      gap: 10,
      backgroundColor: isDark ? '#4C0519' : '#FFF1F2',
      borderLeftColor: isDark ? '#FB7185' : '#E11D48',
    },
    tagRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
      marginBottom: 6,
    },
    examTypePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: isDark ? '#881337' : '#FFE4E6',
      paddingHorizontal: 8,
      paddingVertical: 2.5,
      borderRadius: 999,
    },
    examTypePillText: {
      fontSize: 10.5,
      fontWeight: '800',
      color: isDark ? '#FFE4E6' : '#9F1239',
    },
    countdownPill: {
      paddingHorizontal: 8,
      paddingVertical: 2.5,
      borderRadius: 999,
    },
    countdownPillText: {
      fontSize: 10.5,
      fontWeight: '800',
    },
    manualPill: {
      backgroundColor: isDark ? '#1E293B' : '#F1F5F9',
      paddingHorizontal: 7,
      paddingVertical: 2.5,
      borderRadius: 999,
    },
    manualPillText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    courseTitle: {
      fontSize: 18,
      fontWeight: '800',
      color: isDark ? '#FFE4E6' : '#881337',
    },
    courseCode: {
      fontSize: 12,
      color: isDark ? '#FDA4AF' : '#BE123C',
      marginTop: 3,
      fontWeight: '600',
    },
    metaList: {
      marginTop: 14,
      gap: 10,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    metaLabel: {
      width: 66,
      fontSize: 13,
      color: colors.textMuted,
      fontWeight: '600',
    },
    metaValue: {
      flex: 1,
      fontSize: 13.5,
      color: colors.textPrimary,
      fontWeight: '600',
      lineHeight: 19,
    },
    seatHighlightRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    seatValuePill: {
      backgroundColor: colors.coralLight,
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: 8,
    },
    seatValueText: {
      fontSize: 13,
      fontWeight: '800',
      color: colors.coral,
    },
    guideBox: {
      marginTop: 12,
      borderRadius: 12,
      padding: 10,
      borderWidth: 1,
      backgroundColor: colors.oceanTint,
      borderColor: colors.border,
    },
    guideHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    guideTitle: {
      flex: 1,
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.oceanPrimary,
    },
    guideZone: {
      fontSize: 11.5,
      color: colors.textSecondary,
      marginTop: 3,
    },
    guideTip: {
      fontSize: 11.5,
      lineHeight: 16,
      color: colors.textSecondary,
    },
    actions: {
      marginTop: 16,
      gap: 9,
    },
    actionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      height: 45,
      borderRadius: 12,
      paddingHorizontal: 14,
      gap: 8,
    },
    calendarBtn: {
      backgroundColor: isDark ? '#0284C7' : colors.oceanPrimary,
    },
    alarmBtn: {
      backgroundColor: isDark ? '#E11D48' : '#BE123C',
    },
    sysClockBtn: {
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    actionBtnText: {
      fontSize: 13.5,
      fontWeight: '700',
      color: colors.white,
    },
    bottomSubRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 4,
      gap: 8,
    },
    subLinkBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingVertical: 6,
      paddingHorizontal: 8,
      borderRadius: 8,
      backgroundColor: colors.surfaceElevated,
    },
    subLinkText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.oceanPrimary,
    },
    deleteBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingVertical: 6,
      paddingHorizontal: 8,
      borderRadius: 8,
      backgroundColor: colors.dangerLight,
    },
    deleteBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.danger,
    },
  });
