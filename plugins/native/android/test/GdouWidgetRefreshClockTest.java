package cn.edu.gdou.schedule;

import java.util.Calendar;
import java.util.TimeZone;
import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class GdouWidgetRefreshClockTest {
  private static Calendar at(int day, int hour, int minute, int second) {
    Calendar time = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
    time.clear();
    time.set(2026, Calendar.SEPTEMBER, day, hour, minute, second);
    return time;
  }

  @Test public void keepsBoundaryEvenIfOnlyTwentySecondsAway() {
    GdouWidgetRefreshClock clock = new GdouWidgetRefreshClock(at(7, 9, 59, 50));
    clock.includeCourse(600, 645);
    assertEquals(at(7, 10, 0, 10).getTimeInMillis(), clock.nextTriggerMs());
  }

  @Test public void boundaryInCurrentMinuteFiresOnce() {
    GdouWidgetRefreshClock before = new GdouWidgetRefreshClock(at(7, 10, 0, 5));
    before.includeCourse(600, 645);
    assertEquals(at(7, 10, 0, 10).getTimeInMillis(), before.nextTriggerMs());
    GdouWidgetRefreshClock after = new GdouWidgetRefreshClock(at(7, 10, 0, 10));
    after.includeCourse(600, 645);
    assertEquals(at(7, 10, 45, 10).getTimeInMillis(), after.nextTriggerMs());
  }

  @Test public void choosesEarliestAcrossUnsortedCoursesAndIgnoresInvalidMinutes() {
    GdouWidgetRefreshClock clock = new GdouWidgetRefreshClock(at(7, 9, 30, 0));
    clock.includeCourse(-1, -1);
    clock.includeCourse(59000, 60000);
    clock.includeCourse(780, 810);
    clock.includeCourse(600, 645);
    assertEquals(at(7, 9, 40, 10).getTimeInMillis(), clock.nextTriggerMs());
  }

  @Test public void rollsToLocalMidnightAfterFinalClass() {
    GdouWidgetRefreshClock clock = new GdouWidgetRefreshClock(at(7, 23, 59, 58));
    clock.includeCourse(600, 645);
    assertEquals(at(8, 0, 2, 0).getTimeInMillis(), clock.nextTriggerMs());
  }
}
