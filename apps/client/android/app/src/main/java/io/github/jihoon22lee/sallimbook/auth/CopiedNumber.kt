package io.github.jihoon22lee.sallimbook.auth

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock

/**
 * Takes a copied card, account or policy number back from the clipboard after a while.
 * Android lets only the app in front look at the clipboard: a number that is due behind
 * another app goes as soon as this one is back.
 */
internal class CopiedNumber(context: Context, private val keptMillis: Long = KEPT_MILLIS) {
    companion object {
        private const val KEPT_MILLIS = 180_000L
        private val SENSITIVE =
            if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE"
    }

    private val clipboard = context.getSystemService(ClipboardManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val takeBack = Runnable { clear() }
    private var copiedAt: Long? = null
    private var due = 0L

    fun copy(text: String, label: String): Boolean {
        val clip = ClipData.newPlainText(label, text)
        clip.description.extras = PersistableBundle().apply { putBoolean(SENSITIVE, true) }
        (clipboard ?: return false).setPrimaryClip(clip)
        copiedAt = System.currentTimeMillis()
        due = SystemClock.elapsedRealtime() + keptMillis
        main.removeCallbacks(takeBack)
        main.postDelayed(takeBack, keptMillis)
        return true
    }

    /** For when this app is in front again. The timer alone also stands still while the phone sleeps. */
    fun clearIfDue() { if (SystemClock.elapsedRealtime() >= due) clear() }

    /** Clears the number unless something else has been copied since; `evenUnseen` does not wait to find out. */
    fun clear(evenUnseen: Boolean = false) {
        val copied = copiedAt ?: return
        try {
            // Reading the clipboard itself would show a notice about what another app put there.
            val current = clipboard.primaryClipDescription
            if (current == null && !evenUnseen) return
            if (current == null || current.timestamp <= copied) clipboard.clearPrimaryClip()
        } catch (_: RuntimeException) {
            return
        }
        copiedAt = null
        main.removeCallbacks(takeBack)
    }
}
