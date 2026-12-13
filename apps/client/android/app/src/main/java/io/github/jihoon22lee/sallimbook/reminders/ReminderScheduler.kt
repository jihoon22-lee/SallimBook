package io.github.jihoon22lee.sallimbook.reminders

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import io.github.jihoon22lee.sallimbook.MainActivity
import io.github.jihoon22lee.sallimbook.R
import org.json.JSONArray
import org.json.JSONObject

data class ReminderItem(
    val id: String,
    val title: String,
    val body: String,
    val triggerAtMillis: Long,
    val route: String? = null,
)

internal object ReminderScheduler {
    const val CHANNEL_ID = "sallimbook_reminders"
    private const val PREFS = "sallimbook_reminders_prefs"
    private const val KEY_IDS = "scheduled_ids"
    private const val KEY_PAYLOADS = "scheduled_payloads_v1"

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val existing = manager.getNotificationChannel(CHANNEL_ID)
        if (existing != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "살림 알림",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "소모품 교체, 가전 보증 만료, 서류 보완, 월말 기록 알림"
        }
        manager.createNotificationChannel(channel)
    }

    fun scheduleAll(context: Context, items: List<ReminderItem>): Int {
        val app = context.applicationContext
        ensureChannel(app)
        val alarm = app.getSystemService(AlarmManager::class.java) ?: return 0
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        // Cancel previously scheduled reminders that are no longer pending.
        val previous = prefs.getStringSet(KEY_IDS, emptySet()) ?: emptySet()
        for (oldId in previous) {
            val code = oldId.hashCode()
            val intent = Intent(app, ReminderReceiver::class.java)
            val pi = PendingIntent.getBroadcast(
                app, code, intent, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pi != null) {
                alarm.cancel(pi)
                pi.cancel()
            }
        }

        val now = System.currentTimeMillis()
        val kept = mutableSetOf<String>()
        val persisted = JSONArray()
        for (item in items.take(24)) {
            if (item.triggerAtMillis <= now) continue
            val code = item.id.hashCode()
            val intent = Intent(app, ReminderReceiver::class.java).apply {
                putExtra(ReminderReceiver.EXTRA_ID, code)
                putExtra(ReminderReceiver.EXTRA_TITLE, item.title)
                putExtra(ReminderReceiver.EXTRA_BODY, item.body)
                if (!item.route.isNullOrBlank()) {
                    putExtra(ReminderReceiver.EXTRA_ROUTE, item.route)
                }
            }
            val pi = PendingIntent.getBroadcast(
                app, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.triggerAtMillis, pi)
            kept.add(item.id)
            persisted.put(
                JSONObject()
                    .put("id", item.id)
                    .put("title", item.title)
                    .put("body", item.body)
                    .put("triggerAtMillis", item.triggerAtMillis)
                    .apply { if (!item.route.isNullOrBlank()) put("route", item.route) },
            )
        }
        prefs.edit()
            .putStringSet(KEY_IDS, kept)
            .putString(KEY_PAYLOADS, persisted.toString())
            .apply()
        return kept.size
    }

    fun restorePersisted(context: Context) {
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PAYLOADS, null) ?: return
        val items = try {
            parseItems(JSONArray(raw))
        } catch (_: Exception) {
            emptyList()
        }
        if (items.isNotEmpty()) {
            scheduleAll(app, items)
        }
    }

    fun sanitizeRoute(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.length > 160) return null
        if (trimmed.any { it.code < 32 || it == '\\' }) return null
        return trimmed
    }

    fun parseItems(raw: JSONArray?): List<ReminderItem> {
        if (raw == null) return emptyList()
        val result = mutableListOf<ReminderItem>()
        for (i in 0 until minOf(raw.length(), 24)) {
            val obj = raw.optJSONObject(i) ?: continue
            val id = obj.optString("id", "").trim()
            val title = obj.optString("title", "").trim()
            val body = obj.optString("body", "").trim()
            val triggerAt = obj.optLong("triggerAtMillis", 0L)
            val route = sanitizeRoute(obj.optString("route", "").ifBlank { null })
            if (id.isNotEmpty() && title.isNotEmpty() && body.isNotEmpty() && triggerAt > 0L) {
                result.add(ReminderItem(id.take(80), title.take(120), body.take(240), triggerAt, route))
            }
        }
        return result
    }
}

class ReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            ReminderScheduler.restorePersisted(context)
        }
    }
}

class ReminderReceiver : BroadcastReceiver() {
    companion object {
        const val EXTRA_ID = "sallimbook.reminder.id"
        const val EXTRA_TITLE = "sallimbook.reminder.title"
        const val EXTRA_BODY = "sallimbook.reminder.body"
        const val EXTRA_ROUTE = "sallimbook.reminder.route"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ReminderScheduler.ensureChannel(context)
        val id = intent.getIntExtra(EXTRA_ID, 1001)
        val title = intent.getStringExtra(EXTRA_TITLE) ?: "SallimBook 알림"
        val body = intent.getStringExtra(EXTRA_BODY) ?: return
        val route = ReminderScheduler.sanitizeRoute(intent.getStringExtra(EXTRA_ROUTE))
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (route != null) putExtra(MainActivity.EXTRA_DEEP_LINK_ROUTE, route)
        }
        val pi = PendingIntent.getActivity(
            context, id, openIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, ReminderScheduler.CHANNEL_ID)
            .setSmallIcon(R.drawable.sallimbook_book)
            .setContentTitle(title)
            .setContentText(body)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        context.getSystemService(NotificationManager::class.java)?.notify(id, notification)
    }
}
