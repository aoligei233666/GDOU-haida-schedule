import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { DAY_FULL_LABELS } from '../constants/gdouTimetable';
import {
  cancelAllScheduledAlarms,
  cancelScheduledAlarm,
  createWeeklyMorningWakeupAlarms,
  formatHourMinute,
  getSystemAlarmCapabilities,
  mergeAlarmsIdempotently,
  openAppSystemSettings,
  setNativeAndroidSystemClockAlarm,
  SystemAlarmCapabilities,
  toggleAlarmEnabled,
} from '../services/alarmService';
import { openSystemClockOrGuide, showAlarmErrorAlert } from '../services/alarmUiHelper';
import {
  deleteGdouCalendar,
  syncAllCoursesToCalendar,
  syncExamsToCalendar,
} from '../services/calendarService';
import { exportAndShareIcs } from '../services/icsExporter';
import { computeTermWeek } from '../services/scheduleParser';
import { AppColorPalette, COLORS } from '../theme/colors';
import { useAppTheme } from '../theme/ThemeContext';
import { AlarmRule, AppSettings, CourseItem, ExamItem } from '../types/models';

interface Props {
  courses: CourseItem[];
  exams: ExamItem[];
  alarms: AlarmRule[];
  termLabel: string;
  settings: AppSettings;
  onAlarmsUpdated: (alarms: AlarmRule[]) => void;
}

const WAKEUP_PRESETS = [30, 45, 60, 75];

export const AlarmsScreen: React.FC<Props> = ({
  courses,
  exams,
  alarms,
  termLabel,
  settings,
  onAlarmsUpdated,
}) => {
  const { colors, isDark } = useAppTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const currentWeek = useMemo(
    () => Math.min(settings.totalWeeks, Math.max(1, computeTermWeek(settings.termStartDate))),
    [settings.termStartDate, settings.totalWeeks]
  );
  const [targetWeek, setTargetWeek] = useState(currentWeek);
  const [wakeupMinutes, setWakeupMinutes] = useState(settings.defaultWakeupMinutes || 45);
  const [busy, setBusy] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<SystemAlarmCapabilities | null>(null);

  useEffect(() => {
    let active = true;
    void getSystemAlarmCapabilities().then((cap) => {
      if (active) setCapabilities(cap);
    });
    return () => {
      active = false;
    };
  }, []);

  const isIosAlarmKit = Platform.OS === 'ios' && capabilities?.engine === 'ios_alarmkit';

  const handleGenerateWakeup = async () => {
    if (courses.length === 0) {
      Alert.alert('暂无课表', '请先同步海大教务课表或加载示例课表。');
      return;
    }
    setBusy('wakeup');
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
        targetWeek,
        wakeupMinutes,
        settings,
        alarms
      );
      if (created.length > 0) {
        const { merged } = mergeAlarmsIdempotently(alarms, created);
        onAlarmsUpdated(merged);
      }
      if (Platform.OS === 'ios') {
        void getSystemAlarmCapabilities().then(setCapabilities);
      }
      const dedupeNote = replacedCount > 0 ? `（已更新 ${replacedCount} 条旧记录）` : '';
      const failNote = failed > 0 ? `（另有 ${failed} 条创建失败）` : '';
      const hintNote = exactAlarmHint ? `\n\n${exactAlarmHint}` : '';
      const fallbackNote =
        Platform.OS === 'ios' && systemEngine !== 'ios_alarmkit' && fallbackReason
          ? `\n\n说明：${fallbackReason}，已自动改用高优先级系统铃声循环提醒。`
          : '';
      const bodyMsg =
        Platform.OS === 'android' && systemClockGroupsCount > 0
          ? `已直接写入手机「系统闹钟」${systemClockGroupsCount} 组（同唤醒时间点已自动合并星期，首节课提前 ${wakeupMinutes} 分钟）${dedupeNote}${failNote}。`
          : Platform.OS === 'ios' && systemEngine === 'ios_alarmkit' && systemClockGroupsCount > 0
            ? `已直接写入 iOS 原生系统级闹钟（AlarmKit）${systemClockGroupsCount} 条（每周循环，锁屏全屏响铃且穿透静音/专注模式，首节课提前 ${wakeupMinutes} 分钟）${dedupeNote}${failNote}。`
            : created.length > 0
              ? `已为第 ${targetWeek} 周自动安排 ${created.length} 个每日首课起床闹钟（首节课前 ${wakeupMinutes} 分钟）${dedupeNote}${
                  skippedPast > 0 ? `，已跳过 ${skippedPast} 个过期时段` : ''
                }${failNote}。${hintNote}${fallbackNote}`
              : `第 ${targetWeek} 周暂无排课，请切换周次后再生成。`;

      Alert.alert(
        systemEngine === 'ios_alarmkit' ? 'iOS 系统闹钟已写入' : '系统早起闹钟已更新',
        bodyMsg,
        Platform.OS === 'ios'
          ? [
              { text: '完成', style: 'cancel' },
              {
                text: '系统权限设置',
                onPress: () => void openAppSystemSettings(),
              },
            ]
          : [
              { text: '完成', style: 'cancel' },
              {
                text: '打开系统闹钟查看',
                onPress: () => void openSystemClockOrGuide(false),
              },
            ]
      );
    } catch (err) {
      showAlarmErrorAlert('写入系统闹钟失败', err);
    } finally {
      setBusy(null);
    }
  };

  const handleSyncAllCalendar = async () => {
    if (courses.length === 0 && exams.length === 0) {
      Alert.alert('暂无数据', '请先同步课表或考试后再导入系统日历。');
      return;
    }
    setBusy('cal');
    try {
      let courseCount = 0;
      let courseUpdated = 0;
      let examCount = 0;
      let examUpdated = 0;
      let totalFailed = 0;
      let calendarTitle = '海大课表 (GDOU)';
      let isDedicated = true;
      if (courses.length > 0) {
        const cRes = await syncAllCoursesToCalendar(courses, settings, { replaceExisting: true });
        courseCount = cRes.eventsCreated + cRes.eventsUpdated;
        courseUpdated = cRes.eventsUpdated;
        totalFailed += cRes.failed;
        calendarTitle = cRes.calendarTitle;
        isDedicated = cRes.isDedicated;
      }
      if (exams.length > 0) {
        const eRes = await syncExamsToCalendar(exams);
        examCount = eRes.eventsCreated + eRes.eventsUpdated;
        examUpdated = eRes.eventsUpdated;
        totalFailed += eRes.failed;
        calendarTitle = eRes.calendarTitle;
        isDedicated = eRes.isDedicated;
      }
      const modeHint = isDedicated ? '' : '\n（系统限制新建独立日历，已自动兼容写入默认日历并按标签隔离）';
      const updateNote =
        courseUpdated + examUpdated > 0 ? `\n• 原位更新：${courseUpdated + examUpdated} 条` : '';
      const failNote = totalFailed > 0 ? `\n• 写入失败：${totalFailed} 条` : '';
      Alert.alert(
        '系统日历同步成功',
        `已在系统日历「${calendarTitle}」中同步完成：${modeHint}\n• 上课日程：${courseCount} 条\n• 考试日程：${examCount} 条${updateNote}${failNote}`
      );
    } catch (err) {
      Alert.alert('日历同步失败', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExportIcs = async () => {
    if (courses.length === 0 && exams.length === 0) {
      Alert.alert('暂无数据', '请先同步课表或考试后再导出 .ics 日历文件。');
      return;
    }
    setBusy('ics');
    try {
      await exportAndShareIcs(courses, exams, settings, termLabel);
    } catch (err) {
      Alert.alert('导出失败', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleClearGdouCalendar = async () => {
    Alert.alert(
      '移除海大课表日程',
      '将仅删除本应用创建的「海大课表 (GDOU)」专属日历及带海大课表标签的日程，绝不影响您的其他个人日程。确定继续？',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移除',
          style: 'destructive',
          onPress: async () => {
            try {
              const { removedCalendar, removedEvents } = await deleteGdouCalendar();
              if (removedCalendar || removedEvents > 0) {
                const parts = [
                  removedCalendar ? '已移除「海大课表 (GDOU)」专属日历' : '',
                  removedEvents > 0 ? `已清理兼容日历中的 ${removedEvents} 条海大日程` : '',
                ].filter(Boolean);
                Alert.alert('清理完成', `${parts.join('，')}。`);
              } else {
                Alert.alert('未找到数据', '系统中未发现已导入的海大课表日历或日程。');
              }
            } catch (err) {
              Alert.alert('移除失败', err instanceof Error ? err.message : String(err));
            }
          },
        },
      ]
    );
  };

  const handleToggleAlarm = async (alarm: AlarmRule, nextVal: boolean) => {
    try {
      const updated = await toggleAlarmEnabled(alarm, nextVal);
      onAlarmsUpdated(alarms.map((a) => (a.id === alarm.id ? updated : a)));
    } catch (err) {
      showAlarmErrorAlert('切换失败', err);
    }
  };

  const handleDeleteAlarm = async (alarm: AlarmRule) => {
    await cancelScheduledAlarm(alarm);
    onAlarmsUpdated(alarms.filter((a) => a.id !== alarm.id));
  };

  const handleClearAllAlarms = () => {
    Alert.alert('清空全部提醒闹钟', '确定取消并删除列表中的全部闹钟提醒吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '全部清空',
        style: 'destructive',
        onPress: async () => {
          await cancelAllScheduledAlarms(alarms);
          onAlarmsUpdated([]);
        },
      },
    ]);
  };

  const handleWriteAndroidClock = async (alarm: AlarmRule) => {
    if (Platform.OS === 'ios') {
      await openSystemClockOrGuide(alarm.systemEngine === 'ios_alarmkit' || isIosAlarmKit);
      return;
    }
    try {
      await setNativeAndroidSystemClockAlarm({
        hour: alarm.hour,
        minute: alarm.minute,
        isoWeekdays: [alarm.weekday],
        message: alarm.title.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, ''),
        skipUi: false,
      });
    } catch (err) {
      Alert.alert('打开系统闹钟失败', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <View style={[styles.header, { backgroundColor: colors.oceanDeep }]}>
        <Text style={styles.headerTitle}>闹钟与日历中心</Text>
        <Text style={styles.headerSub}>
          {Platform.OS === 'ios'
            ? isIosAlarmKit
              ? '当前系统：iOS · 原生 AlarmKit 系统级闹钟直写与日历一键联动'
              : '当前系统：iOS · 系统铃声提醒与 EventKit 日历一键联动'
            : '当前系统：Android · 手机系统闹钟直写与系统日历一键联动'}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* System Calendar Card */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="calendar" size={20} color={colors.oceanPrimary} />
            <Text style={styles.cardTitle}>系统日历同步</Text>
          </View>
          <Text style={styles.cardDesc}>
            自动创建独立的「海大课表 (GDOU)」日历，一次性写入整学期所有周次课程与考试座位提醒，不弄乱您的个人日程。
          </Text>

          <View style={styles.btnRow}>
            <TouchableOpacity
              style={[styles.primaryBtn, { flex: 1 }]}
              onPress={handleSyncAllCalendar}
              disabled={busy !== null}
            >
              <Ionicons name="sync-outline" size={17} color={COLORS.white} />
              <Text style={styles.primaryBtnText}>
                {busy === 'cal' ? '正在写入日历...' : '一键导入课表+考试到日历'}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.secondaryRow}>
            <TouchableOpacity
              style={styles.outlineBtn}
              onPress={handleExportIcs}
              disabled={busy !== null}
            >
              <Ionicons name="share-outline" size={16} color={colors.oceanPrimary} />
              <Text style={styles.outlineBtnText}>
                {busy === 'ics' ? '生成中...' : '导出 .ics 通用日历'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.outlineBtn, { borderColor: isDark ? '#7F1D1D' : colors.dangerLight }]}
              onPress={handleClearGdouCalendar}
            >
              <Ionicons name="trash-outline" size={15} color={colors.danger} />
              <Text style={[styles.outlineBtnText, { color: colors.danger }]}>移除专属日历</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Smart Morning Wake-up Alarm Card */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="alarm" size={20} color={colors.coral} />
            <Text style={styles.cardTitle}>智能每日首课起床闹钟</Text>
          </View>
          <Text style={styles.cardDesc}>
            自动识别指定周次每天最早的一节课（如早八 08:10 或下午 14:30），自动按提前量设定提醒闹钟。
          </Text>

          <View style={styles.weekPickRow}>
            <Text style={styles.inlineLabel}>目标周次</Text>
            <View style={styles.stepper}>
              <TouchableOpacity
                style={styles.stepBtn}
                onPress={() => setTargetWeek((w) => Math.max(1, w - 1))}
              >
                <Ionicons name="remove" size={16} color={colors.textPrimary} />
              </TouchableOpacity>
              <Text style={styles.stepValue}>第 {targetWeek} 周</Text>
              <TouchableOpacity
                style={styles.stepBtn}
                onPress={() => setTargetWeek((w) => Math.min(settings.totalWeeks, w + 1))}
              >
                <Ionicons name="add" size={16} color={colors.textPrimary} />
              </TouchableOpacity>
            </View>
          </View>

          <Text style={styles.inlineLabel}>首节课前提前唤醒</Text>
          <View style={styles.chipRow}>
            {WAKEUP_PRESETS.map((m) => (
              <TouchableOpacity
                key={m}
                style={[styles.chip, wakeupMinutes === m && styles.chipActive]}
                onPress={() => setWakeupMinutes(m)}
              >
                <Text style={[styles.chipText, wakeupMinutes === m && styles.chipTextActive]}>
                  提前 {m} 分钟
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: COLORS.coral, flex: 1, paddingHorizontal: 10 }]}
              onPress={handleGenerateWakeup}
              disabled={busy !== null}
            >
              <Ionicons name="sunny-outline" size={17} color={COLORS.white} />
              <Text
                style={[styles.primaryBtnText, { flexShrink: 1 }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={1.15}
              >
                {busy === 'wakeup'
                  ? '正在写入...'
                  : Platform.OS === 'android'
                    ? `直接写入第 ${targetWeek} 周系统起床闹钟`
                    : isIosAlarmKit
                      ? `直接写入第 ${targetWeek} 周 iOS 系统闹钟`
                      : `生成第 ${targetWeek} 周每日起床闹钟`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.outlineBtn,
                {
                  flex: 0,
                  flexShrink: 0,
                  paddingHorizontal: 10,
                  minHeight: 44,
                  borderColor: isDark ? '#7C2D12' : colors.coralLight,
                },
              ]}
              onPress={() =>
                Platform.OS === 'ios'
                  ? void openAppSystemSettings()
                  : void openSystemClockOrGuide(false)
              }
            >
              <Ionicons
                name={Platform.OS === 'ios' ? 'settings-outline' : 'time-outline'}
                size={15}
                color={colors.coral}
              />
              <Text
                style={[styles.outlineBtnText, { color: colors.coral }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
              >
                {Platform.OS === 'ios' ? '闹钟权限' : '系统闹钟'}
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.platformNote}>
            {Platform.OS === 'android'
              ? '提示：点击上方按钮将直接修改写入手机自带「系统闹钟」（相同唤醒时间自动合并星期，锁屏/后台杀进程/勿扰均准时响铃）。'
              : isIosAlarmKit
                ? '提示：当前设备支持 iOS 26 原生 AlarmKit，点击上方按钮将直接写入系统级闹钟（每周循环、锁屏全屏响铃并穿透静音/专注模式），可直接在下方列表开关或删除。'
                : '提示：低于 iOS 26 的设备无法写入系统级 AlarmKit 闹钟，已自动采用每周循环系统铃声提醒；升级 iOS 26+ 后将自动启用原生系统闹钟。'}
          </Text>
        </View>

        {/* Scheduled Alarms List */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>已设定的闹钟（{alarms.length}）</Text>
          {alarms.length > 0 && (
            <TouchableOpacity onPress={handleClearAllAlarms}>
              <Text style={styles.clearAllText}>全部清空</Text>
            </TouchableOpacity>
          )}
        </View>

        {alarms.length === 0 ? (
          <View style={styles.emptyAlarms}>
            <Ionicons name="notifications-off-outline" size={32} color={colors.textMuted} />
            <Text style={styles.emptyAlarmsText}>
              暂未设置闹钟。可在上方一键生成本周起床闹钟，或在课表/考试页点击单条记录设定。
            </Text>
          </View>
        ) : (
          alarms.map((alarm) => {
            const dt = new Date(alarm.triggerIso);
            const isRepeating = alarm.repeatsWeekly === true;
            const dateStr = isRepeating
              ? `每周${DAY_FULL_LABELS[alarm.weekday - 1]?.replace('周', '') ?? ''}`
              : `${dt.getMonth() + 1}月${dt.getDate()}日 ${
                  DAY_FULL_LABELS[alarm.weekday - 1] ?? ''
                }`;
            const isExpired = !isRepeating && dt.getTime() < Date.now();
            const engineBadge =
              alarm.systemEngine === 'ios_alarmkit'
                ? 'iOS 系统闹钟'
                : alarm.systemEngine === 'android_clock'
                  ? '系统时钟'
                  : null;
            return (
              <View key={alarm.id} style={styles.alarmItem}>
                <View style={styles.alarmTop}>
                  <View style={styles.timeBadge}>
                    <Text style={styles.timeBig}>{formatHourMinute(alarm.hour, alarm.minute)}</Text>
                    <Text style={styles.timeDate}>{dateStr}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.alarmTitle} numberOfLines={1}>
                      {alarm.title}
                    </Text>
                    <Text style={styles.alarmBody} numberOfLines={2}>
                      {alarm.body}
                    </Text>
                    {engineBadge && !isExpired && (
                      <Text style={styles.engineTag}>✓ {engineBadge}</Text>
                    )}
                    {isExpired && <Text style={styles.expiredTag}>已触发 / 已过期</Text>}
                  </View>
                  <Switch
                    value={alarm.enabled && !isExpired}
                    disabled={isExpired}
                    onValueChange={(v) => handleToggleAlarm(alarm, v)}
                    trackColor={{ false: colors.border, true: colors.oceanLight }}
                    thumbColor={alarm.enabled ? colors.oceanPrimary : colors.textMuted}
                  />
                </View>

                <View style={styles.alarmFooter}>
                  <TouchableOpacity
                    style={styles.miniAction}
                    onPress={() => handleWriteAndroidClock(alarm)}
                  >
                    <Ionicons name="time-outline" size={14} color={colors.oceanPrimary} />
                    <Text style={styles.miniActionText}>
                      {Platform.OS === 'android' ? '在系统闹钟中编辑/修改' : '系统闹钟说明/权限'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniAction, { marginLeft: 'auto' }]}
                    onPress={() => handleDeleteAlarm(alarm)}
                  >
                    <Ionicons name="trash-outline" size={14} color={colors.danger} />
                    <Text style={[styles.miniActionText, { color: colors.danger }]}>删除</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
};

const createStyles = (colors: AppColorPalette, isDark: boolean) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: colors.bg,
    },
    header: {
      backgroundColor: colors.oceanDeep,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 14,
    },
    headerTitle: {
      fontSize: 20,
      fontWeight: '700',
      color: COLORS.white,
    },
    headerSub: {
      fontSize: 12,
      color: '#93C5FD',
      marginTop: 3,
    },
    content: {
      padding: 14,
      paddingBottom: 32,
      gap: 14,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 16,
      padding: 15,
      borderWidth: 1,
      borderColor: colors.border,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 6,
    },
    cardTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: isDark ? colors.textPrimary : colors.oceanDeep,
    },
    cardDesc: {
      fontSize: 12.5,
      color: colors.textSecondary,
      lineHeight: 18,
      marginBottom: 12,
    },
    btnRow: {
      flexDirection: 'row',
      gap: 8,
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: COLORS.oceanPrimary,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 12,
      gap: 6,
    },
    primaryBtnText: {
      fontSize: 13.5,
      fontWeight: '700',
      color: COLORS.white,
    },
    secondaryRow: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 10,
    },
    outlineBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      height: 38,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: isDark ? colors.border : colors.oceanLight,
      backgroundColor: isDark ? colors.surfaceElevated : colors.bg,
      gap: 5,
    },
    outlineBtnText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: colors.oceanPrimary,
    },
    weekPickRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 10,
    },
    inlineLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textPrimary,
      marginBottom: 6,
    },
    stepper: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: isDark ? colors.surfaceElevated : colors.bg,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 3,
      gap: 10,
    },
    stepBtn: {
      width: 30,
      height: 28,
      borderRadius: 7,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepValue: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      minWidth: 56,
      textAlign: 'center',
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: isDark ? colors.surfaceElevated : colors.bg,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipActive: {
      backgroundColor: colors.coralLight,
      borderColor: colors.coral,
    },
    chipText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    chipTextActive: {
      color: colors.coral,
    },
    platformNote: {
      fontSize: 11.5,
      color: colors.textMuted,
      marginTop: 10,
      lineHeight: 16,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 4,
    },
    sectionTitle: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    clearAllText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.danger,
    },
    emptyAlarms: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 24,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    emptyAlarmsText: {
      fontSize: 12.5,
      color: colors.textMuted,
      textAlign: 'center',
      marginTop: 8,
      lineHeight: 18,
    },
    alarmItem: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: colors.border,
    },
    alarmTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    timeBadge: {
      backgroundColor: colors.oceanTint,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 10,
      alignItems: 'center',
      minWidth: 74,
    },
    timeBig: {
      fontSize: 18,
      fontWeight: '800',
      color: isDark ? colors.textPrimary : colors.oceanDeep,
    },
    timeDate: {
      fontSize: 10,
      color: colors.oceanPrimary,
      marginTop: 2,
      fontWeight: '600',
    },
    alarmTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    alarmBody: {
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
      lineHeight: 16,
    },
    engineTag: {
      fontSize: 10.5,
      color: colors.oceanPrimary,
      marginTop: 3,
      fontWeight: '700',
    },
    expiredTag: {
      fontSize: 11,
      color: colors.textMuted,
      marginTop: 3,
      fontWeight: '600',
    },
    alarmFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 10,
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: colors.borderLight,
      gap: 8,
    },
    miniAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingVertical: 4,
      paddingHorizontal: 8,
      borderRadius: 8,
      backgroundColor: isDark ? colors.surfaceElevated : colors.bg,
    },
    miniActionText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.oceanPrimary,
    },
  });
