package cn.edu.gdou.schedule;

import java.util.Calendar;

/** Find the first future refresh boundary on the device's local calendar. */
final class GdouWidgetRefreshClock {
  private final Calendar day;
  private final int firstMinute;
  private int nextMinute = 24 * 60;

  GdouWidgetRefreshClock(Calendar now) {
    day = (Calendar) now.clone();
    // State changes at minute precision; refresh ten seconds into that minute.
    firstMinute = day.get(Calendar.HOUR_OF_DAY) * 60 + day.get(Calendar.MINUTE)
        + (day.get(Calendar.SECOND) >= 10 ? 1 : 0);
  }

  void includeCourse(int start, int end) {
    if (start >= 0 && start < 24 * 60) {
      consider(start - 20);
      consider(start);
    }
    consider(end);
  }

  private void consider(int minute) {
    if (minute >= firstMinute && minute < nextMinute) nextMinute = minute;
  }

  long nextTriggerMs() {
    Calendar trigger = (Calendar) day.clone();
    if (nextMinute < 24 * 60) {
      trigger.set(Calendar.HOUR_OF_DAY, nextMinute / 60);
      trigger.set(Calendar.MINUTE, nextMinute % 60);
      trigger.set(Calendar.SECOND, 10);
    } else {
      trigger.add(Calendar.DAY_OF_YEAR, 1);
      trigger.set(Calendar.HOUR_OF_DAY, 0);
      trigger.set(Calendar.MINUTE, 2);
      trigger.set(Calendar.SECOND, 0);
    }
    trigger.set(Calendar.MILLISECOND, 0);
    return trigger.getTimeInMillis();
  }
}
