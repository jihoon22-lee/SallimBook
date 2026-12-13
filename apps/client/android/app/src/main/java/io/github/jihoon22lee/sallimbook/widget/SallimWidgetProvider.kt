package io.github.jihoon22lee.sallimbook.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import io.github.jihoon22lee.sallimbook.MainActivity
import io.github.jihoon22lee.sallimbook.R
import io.github.jihoon22lee.sallimbook.auth.AppLockController

/**
 * Android home screen widget showing household net worth, monthly margin,
 * and upcoming consumable/attention count, with a 1-tap amount-privacy toggle.
 */
class SallimWidgetProvider : AppWidgetProvider() {
    companion object {
        private const val PREFS = "sallimbook_widget_prefs"
        private const val KEY_NET_WORTH = "net_worth"
        private const val KEY_MARGIN = "margin"
        private const val KEY_DUE_SUMMARY = "due_summary"
        private const val KEY_UPDATED = "updated"
        private const val KEY_HIDDEN = "hidden"
        const val ACTION_TOGGLE_PRIVACY = "io.github.jihoon22lee.sallimbook.widget.TOGGLE_PRIVACY"

        fun updateSummary(
            context: Context,
            netWorth: String,
            margin: String,
            dueSummary: String,
            updatedLabel: String,
        ) {
            val app = context.applicationContext
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_NET_WORTH, netWorth.take(40))
                .putString(KEY_MARGIN, margin.take(40))
                .putString(KEY_DUE_SUMMARY, dueSummary.take(64))
                .putString(KEY_UPDATED, updatedLabel.take(32))
                .apply()
            refreshAll(app)
        }

        fun clear(context: Context) {
            val app = context.applicationContext
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .remove(KEY_NET_WORTH)
                .remove(KEY_MARGIN)
                .remove(KEY_DUE_SUMMARY)
                .remove(KEY_UPDATED)
                .apply()
            refreshAll(app)
        }

        internal fun togglePrivacy(context: Context) {
            val app = context.applicationContext
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val currentlyHidden = prefs.getBoolean(KEY_HIDDEN, false)
            if (currentlyHidden && AppLockController.get(app).locked) {
                return
            }
            prefs.edit().putBoolean(KEY_HIDDEN, !currentlyHidden).apply()
            refreshAll(app)
        }

        fun refreshAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, SallimWidgetProvider::class.java))
            if (ids.isEmpty()) return
            for (id in ids) {
                manager.updateAppWidget(id, buildViews(context))
            }
        }

        private fun buildViews(context: Context): RemoteViews {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val hidden = prefs.getBoolean(KEY_HIDDEN, false)
            val netWorth = prefs.getString(KEY_NET_WORTH, "앱을 열어 동기화하세요") ?: ""
            val margin = prefs.getString(KEY_MARGIN, "-") ?: "-"
            val due = prefs.getString(KEY_DUE_SUMMARY, "오늘 챙길 일 없음") ?: ""
            val updated = prefs.getString(KEY_UPDATED, "SallimBook") ?: "SallimBook"

            val views = RemoteViews(context.packageName, R.layout.widget_sallim)
            views.setTextViewText(R.id.widget_net_worth, if (hidden) "금액 숨김 중" else netWorth)
            views.setTextViewText(R.id.widget_margin, if (hidden) "월 여유 ·•••" else "월 여유 $margin")
            views.setTextViewText(R.id.widget_due, if (hidden) "알림 숨김 중" else due)
            views.setTextViewText(R.id.widget_updated, updated)
            views.setTextViewText(R.id.widget_toggle_privacy, if (hidden) "보기" else "숨기기")

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val openPi = PendingIntent.getActivity(
                context, 2001, openIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_root, openPi)

            val toggleIntent = Intent(context, WidgetPrivacyToggleReceiver::class.java).apply {
                action = ACTION_TOGGLE_PRIVACY
            }
            val togglePi = PendingIntent.getBroadcast(
                context, 2002, toggleIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_toggle_privacy, togglePi)
            return views
        }
    }

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        for (id in appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildViews(context))
        }
    }
}

/** Non-exported receiver so external apps cannot forge widget privacy-toggle broadcasts. */
class WidgetPrivacyToggleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == SallimWidgetProvider.ACTION_TOGGLE_PRIVACY) {
            SallimWidgetProvider.togglePrivacy(context)
        }
    }
}
