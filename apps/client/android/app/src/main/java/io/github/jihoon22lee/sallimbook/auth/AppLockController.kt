package io.github.jihoon22lee.sallimbook.auth

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import java.util.WeakHashMap

/**
 * Optional biometric App Lock controller.
 * Defaults to OFF; when enabled in Settings, locks once the app has been out of sight for the
 * chosen grace period (1 minute to 1 hour), whether another app came up or the screen went dark,
 * and overlays a DayNight curtain without resetting WebView React state. A new process starts locked.
 */
internal class AppLockController private constructor(private val app: Application) : Application.ActivityLifecycleCallbacks {
    companion object {
        private const val PREFS = "sallimbook_app_lock"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_GRACE_MS = "grace_ms"
        private const val LOOK_AGAIN_MILLIS = 500L

        @Volatile private var instance: AppLockController? = null
        fun get(context: Context): AppLockController = instance ?: synchronized(this) {
            instance ?: AppLockController(context.applicationContext as Application).also { instance = it }
        }
    }

    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val policy = AppLockPolicy(
        initialEnabled = prefs.getBoolean(KEY_ENABLED, false),
        initialGraceMillis = prefs.getLong(KEY_GRACE_MS, AppLockPolicy.MIN_GRACE_MILLIS),
    )
    private val main = Handler(Looper.getMainLooper())
    private val keyguard = app.getSystemService(KeyguardManager::class.java)
    private val power = app.getSystemService(PowerManager::class.java)
    private val started = mutableSetOf<Activity>()
    private val resumed = mutableSetOf<Activity>()
    private val passkeyOwners = mutableSetOf<NativePasskeyActivity>()
    private val gates = WeakHashMap<ForegroundRequest, Boolean>()
    private val listeners = mutableSetOf<() -> Unit>()
    private val expiry = Runnable {
        if (policy.expire(SystemClock.elapsedRealtime())) changed()
    }
    private val lookAgain = Runnable { if (resumed.isNotEmpty()) cameBack() }

    val enabled: Boolean get() = policy.enabled
    val graceMillis: Long get() = policy.graceMillis

    /** Asks the clock, which counts deep sleep; the timer above stands still in it. */
    val locked: Boolean get() = policy.isLocked(SystemClock.elapsedRealtime())

    fun addListener(listener: () -> Unit) { listeners.add(listener) }
    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }

    fun configure(enabled: Boolean, graceMillis: Long): Boolean {
        if (!policy.configure(enabled, graceMillis)) return false
        prefs.edit {
            putBoolean(KEY_ENABLED, policy.enabled)
            putLong(KEY_GRACE_MS, policy.graceMillis)
        }
        changed()
        return true
    }

    init {
        AppLockRequests.register = { gate ->
            gate.captureAppLock(policy, policy.ticket(AppRequestKind.PROTECTED)) { !keyguard.isDeviceLocked }
            synchronized(gates) { gates[gate] = true }
        }
        app.registerActivityLifecycleCallbacks(this)
        ContextCompat.registerReceiver(app, object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                // Late news about a screen that is on again must not start the countdown.
                if (intent?.action == Intent.ACTION_SCREEN_OFF && !power.isInteractive) leftSight()
            }
        }, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    private fun leftSight() {
        policy.background(SystemClock.elapsedRealtime())
        watchGrace()
    }

    private fun cameBack() {
        val previous = policy.ticket(AppRequestKind.PROTECTED).generation
        // A lock screen without a PIN, or one that a trusted place keeps open, hides the app just the same.
        val deviceLocked = keyguard.isKeyguardLocked || keyguard.isDeviceLocked
        policy.resume(SystemClock.elapsedRealtime(), deviceLocked)
        watchGrace()
        if (previous != policy.ticket(AppRequestKind.PROTECTED).generation) changed()
        // Android can resume the app a moment before the lock screen is gone, and no later
        // event is certain to follow. The countdown must not run on once the app is in use.
        main.removeCallbacks(lookAgain)
        if (deviceLocked && policy.enabled) main.postDelayed(lookAgain, LOOK_AGAIN_MILLIS)
    }

    private fun watchGrace() {
        main.removeCallbacks(expiry)
        policy.remaining(SystemClock.elapsedRealtime())?.let { main.postDelayed(expiry, it) }
    }

    fun lock() {
        if (!policy.enabled) return
        policy.lock()
        changed()
    }

    private fun changed() {
        if (locked) synchronized(gates) { gates.keys.toList() }.forEach { it.cancel() }
        val notify = Runnable { listeners.toList().forEach { it() } }
        if (Looper.myLooper() == Looper.getMainLooper()) notify.run() else main.post(notify)
    }

    fun bind(gate: ForegroundRequest, kind: AppRequestKind) {
        gate.bindAppLock(policy, policy.ticket(kind)) { !keyguard.isDeviceLocked }
        synchronized(gates) { gates[gate] = true }
        gate.check()
    }

    fun newUnlockAttempt(): AppLockTicket = policy.ticket(AppRequestKind.REAUTHENTICATE)
    fun isCurrent(ticket: AppLockTicket): Boolean = policy.ticket(ticket.kind).generation == ticket.generation

    fun finishOsAuthentication(ticket: AppLockTicket, activity: Activity): Boolean {
        if (!activity.hasWindowFocus() || activity !in resumed || keyguard.isDeviceLocked ||
            !NativeAuthSession.get(app).hasLocalSession()) return false
        if (!policy.unlock(ticket)) return false
        changed()
        return true
    }

    fun finishServerAuthentication(gate: ForegroundRequest) {
        val wasLocked = locked
        if (!policy.unlockAfterServerProof(gate) { !keyguard.isDeviceLocked }) throw AuthFailure(AuthCode.APP_LOCKED)
        if (wasLocked) changed()
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) {
        if (activity is NativePasskeyActivity) passkeyOwners.add(activity)
    }

    override fun onActivityStarted(activity: Activity) { started.add(activity) }

    override fun onActivityResumed(activity: Activity) {
        resumed.add(activity)
        cameBack()
        if (locked && activity !is io.github.jihoon22lee.sallimbook.MainActivity) {
            val mode = activity.intent.getStringExtra(NativeAuthActivity.EXTRA_MODE)
            val bootstrap = !NativeAuthSession.get(app).hasLocalSession() &&
                (activity is NativeAuthActivity && mode in setOf(NativeAuthActivity.LOGIN, NativeAuthActivity.INVITATION) ||
                    activity is NativeOnboardingActivity && NativeOnboardingActivity.enrollment(mode) ||
                    activity is NativePasskeyActivity && mode == NativePasskeyActivity.LOGIN)
            val provider = passkeyOwners.any { owner ->
                val exported = try { app.packageManager.getActivityInfo(ComponentName(app, activity.javaClass), 0).exported }
                catch (_: Exception) { true }
                PasskeyProviderActivityPolicy.permits(activity.javaClass.name, exported, activity.taskId == owner.taskId,
                    owner.ownsCredentialProvider())
            }
            if (!bootstrap && !provider) activity.finish()
        }
    }

    override fun onActivityPaused(activity: Activity) {
        resumed.remove(activity)
        if (resumed.isEmpty()) policy.pause()
    }

    override fun onActivityStopped(activity: Activity) {
        started.remove(activity)
        if (started.isEmpty()) leftSight()
    }

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) {
        resumed.remove(activity)
        started.remove(activity)
        if (activity is NativePasskeyActivity) passkeyOwners.remove(activity)
    }
}

/** Install before any Activity can expose a WebView or dispatch an auth request. */
class SallimBookApplication : Application() {
    internal val authSession by lazy { NativeAuthSession(this) }

    override fun onCreate() {
        super.onCreate()
        AppLockController.get(this)
    }
}
