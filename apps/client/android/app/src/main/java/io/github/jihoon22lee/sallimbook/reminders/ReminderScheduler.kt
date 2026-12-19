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
import androidx.core.content.edit
import io.github.jihoon22lee.sallimbook.MainActivity
import io.github.jihoon22lee.sallimbook.R
import io.github.jihoon22lee.sallimbook.auth.NativeAuthSession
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

    fun allowed(context: Context): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        return manager.areNotificationsEnabled() &&
            manager.getNotificationChannel(CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun persisted(app: Context): List<ReminderItem> {
        val raw = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_PAYLOADS, null) ?: return emptyList()
        return try { parseItems(JSONArray(raw)) } catch (_: Exception) { emptyList() }
    }

    private fun persist(app: Context, items: List<ReminderItem>) {
        val payloads = JSONArray()
        for (item in items) {
            payloads.put(
                JSONObject()
                    .put("id", item.id)
                    .put("title", item.title)
                    .put("body", item.body)
                    .put("triggerAtMillis", item.triggerAtMillis)
                    .apply { if (item.route != null) put("route", item.route) },
            )
        }
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
            putStringSet(KEY_IDS, items.map { it.id }.toSet())
            putString(KEY_PAYLOADS, payloads.toString())
        }
    }

    private fun arm(app: Context, alarm: AlarmManager, item: ReminderItem) {
        val intent = Intent(app, ReminderReceiver::class.java).apply {
            putExtra(ReminderReceiver.EXTRA_KEY, item.id)
            putExtra(ReminderReceiver.EXTRA_AT, item.triggerAtMillis)
        }
        val pending = PendingIntent.getBroadcast(
            app, item.id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.triggerAtMillis, pending)
    }

    @Synchronized
    fun scheduleAll(context: Context, items: List<ReminderItem>): Int {
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val previous = prefs.getStringSet(KEY_IDS, emptySet()).orEmpty()
        val alarm = app.getSystemService(AlarmManager::class.java)
        if (items.isNotEmpty()) ensureChannel(app)
        // A late bridge call or boot broadcast must not restore a signed-out user's reminders.
        val kept = if (items.isNotEmpty() && alarm != null && allowed(app) &&
            NativeAuthSession.get(app).hasLocalSession()
        ) {
            ReminderCadence.restore(items.distinctBy { it.id }.take(24), System.currentTimeMillis())
        } else emptyList()
        // Clear state even when the alarm service is unavailable, e.g. during logout.
        persist(app, kept)
        for (oldId in previous) {
            val code = oldId.hashCode()
            val pending = PendingIntent.getBroadcast(
                app, code, Intent(app, ReminderReceiver::class.java),
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
            )
            if (pending != null) {
                alarm?.cancel(pending)
                pending.cancel()
            }
            if (kept.none { it.id == oldId }) {
                app.getSystemService(NotificationManager::class.java)?.cancel(code)
            }
        }
        if (alarm != null) kept.forEach { arm(app, alarm, it) }
        return kept.size
    }

    @Synchronized
    fun restorePersisted(context: Context) {
        val app = context.applicationContext
        scheduleAll(app, persisted(app))
    }

    @Synchronized
    fun deliver(context: Context, id: String, scheduled: Long, notify: (ReminderItem) -> Unit) {
        val app = context.applicationContext
        if (!allowed(app) || !NativeAuthSession.get(app).hasLocalSession()) {
            scheduleAll(app, emptyList())
            return
        }
        val now = System.currentTimeMillis()
        val items = persisted(app)
        val due = ReminderCadence.due(items, id, scheduled, now) ?: return
        val next = ReminderCadence.next(due, now)
        // Leave the other alarm alone even when Doze delivers both at once.
        persist(app, items.filterNot { it.id == id } + listOfNotNull(next))
        if (next != null) app.getSystemService(AlarmManager::class.java)?.let { arm(app, it, next) }
        notify(due)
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
        if (intent.action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED)) {
            ReminderScheduler.restorePersisted(context)
        }
    }
}

class ReminderReceiver : BroadcastReceiver() {
    companion object {
        const val EXTRA_KEY = "sallimbook.reminder.key"
        const val EXTRA_AT = "sallimbook.reminder.at"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val key = intent.getStringExtra(EXTRA_KEY) ?: return
        val scheduled = intent.getLongExtra(EXTRA_AT, 0)
        try {
            ReminderScheduler.deliver(context, key, scheduled) { show(context, it) }
        } catch (_: SecurityException) {
            ReminderScheduler.scheduleAll(context, emptyList())
        }
    }

    private fun show(context: Context, item: ReminderItem) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ReminderScheduler.scheduleAll(context, emptyList())
            return
        }
        ReminderScheduler.ensureChannel(context)
        val id = item.id.hashCode()
        val route = item.route
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (route != null) putExtra(MainActivity.EXTRA_DEEP_LINK_ROUTE, route)
        }
        val pi = PendingIntent.getActivity(
            context, id, openIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, ReminderScheduler.CHANNEL_ID)
            .setSmallIcon(R.drawable.sallimbook_book)
            .setContentTitle(item.title)
            .setContentText(item.body)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        context.getSystemService(NotificationManager::class.java)?.notify(id, notification)
    }
}
