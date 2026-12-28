package cn.edu.gdou.schedule

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import java.text.SimpleDateFormat
import java.util.Calendar
import org.json.JSONObject
import java.util.Locale

/**
 * Background widget & ongoing notification refresher triggered at class start/end boundaries,
 * midnight date rollovers, timezone changes, and device reboots (zero extra dependencies).
 */
class GdouWidgetRefreshReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    try {
      refreshFromSnapshot(context)
    } catch (err: Throwable) {
      Log.w("GdouWidgetRefresh", "Refresh receiver error: ${err.message}")
    }
  }

  companion object {
    const val ACTION_REFRESH_WIDGETS = "cn.edu.gdou.schedule.ACTION_REFRESH_WIDGETS"
    private const val REQUEST_CODE = 42041

    fun refreshFromSnapshot(context: Context) {
      // One consistent, read-only snapshot per refresh, regardless of widget count.
      val payload = GdouWidgetStore.readPayload(context)
      GdouScheduleWidgetProvider.updateAllWidgets(context, payload)
      GdouWeeklyWidgetProvider.updateAllWidgets(context, payload)
      scheduleNextRefresh(context, payload)
    }

    fun scheduleNextRefresh(context: Context, payload: JSONObject? = GdouWidgetStore.readPayload(context)) {
      try {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val nextTriggerMs = computeNextBoundaryMs(payload)
        val intent = Intent(context, GdouWidgetRefreshReceiver::class.java).apply {
          action = ACTION_REFRESH_WIDGETS
        }
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
          PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pi = PendingIntent.getBroadcast(context, REQUEST_CODE, intent, flags)
        am.cancel(pi)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          am.setAndAllowWhileIdle(AlarmManager.RTC, nextTriggerMs, pi)
        } else {
          am.set(AlarmManager.RTC, nextTriggerMs, pi)
        }
      } catch (err: Throwable) {
        Log.w("GdouWidgetRefresh", "Schedule next widget refresh failed: ${err.message}")
      }
    }

    private fun computeNextBoundaryMs(payload: JSONObject?): Long {
      val now = Calendar.getInstance()
      val boundaries = GdouWidgetRefreshClock(now)
      if (payload == null) return boundaries.nextTriggerMs()
      val todayDateStr = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = now.timeZone }.format(now.time)
      val upcomingDays = payload.optJSONArray("upcomingDays")
      val payloadDateStr = payload.optString("dateStr", "")
      var todayItems = if (payloadDateStr.isEmpty() || payloadDateStr == todayDateStr) {
        payload.optJSONArray("todayItems")
      } else {
        null
      }
      if (upcomingDays != null) {
        for (i in 0 until upcomingDays.length()) {
          val day = upcomingDays.optJSONObject(i) ?: continue
          if (day.optString("dateStr", "") == todayDateStr) {
            todayItems = day.optJSONArray("items")
            break
          }
        }
      }

      if (todayItems != null) {
        for (i in 0 until todayItems.length()) {
          val item = todayItems.optJSONObject(i) ?: continue
          boundaries.includeCourse(item.optInt("startMin", -1), item.optInt("endMin", -1))
        }
      }
      return boundaries.nextTriggerMs()
    }
  }
}
