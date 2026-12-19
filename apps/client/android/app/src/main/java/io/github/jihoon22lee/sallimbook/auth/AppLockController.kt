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
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import java.util.WeakHashMap

/**
 * Optional biometric App Lock controller.
 * Defaults to OFF; when enabled in Settings, locks after configurable grace period (1/3/5 min)
 * and overlays a DayNight curtain without resetting WebView React state.
 */
internal class AppLockController private constructor(private val app: Application) : Application.ActivityLifecycleCallbacks {
    companion object {
        private const val PREFS = "sallimbook_app_lock"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_GRACE_MS = "grace_ms"

        @Volatile private var instance: AppLockController? = null
        fun get(context: Context): AppLockController = instance ?: synchronized(this) {
            instance ?: AppLockController(context.applicationContext as Application).also { instance = it }
        }
    }

    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val policy = AppLockPolicy(
        initialEnabled = prefs.getBoolean(KEY_ENABLED, false),
        initialGraceMillis = prefs.getLong(KEY_GRACE_MS, 60_000L),
    )
    private val main = Handler(Looper.getMainLooper())
    private val keyguard = app.getSystemService(KeyguardManager::class.java)
    private val started = mutableSetOf<Activity>()
    private val resumed = mutableSetOf<Activity>()
    private val passkeyOwners = mutableSetOf<NativePasskeyActivity>()
    private val gates = WeakHashMap<ForegroundRequest, Boolean>()
    private val listeners = mutableSetOf<() -> Unit>()
    private val expiry = Runnable {
        if (policy.expire(SystemClock.elapsedRealtime())) changed()
    }

    val enabled: Boolean get() = policy.enabled
    val graceMillis: Long get() = policy.graceMillis
    val locked: Boolean get() = policy.isLocked()

    fun addListener(listener: () -> Unit) { listeners.add(listener) }
    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }

    fun configure(enabled: Boolean, graceMillis: Long): Boolean {
        val clamped = graceMillis.coerceIn(60_000L, 300_000L)
        if (!policy.configure(enabled, clamped)) return false
        prefs.edit {
            putBoolean(KEY_ENABLED, enabled)
            putLong(KEY_GRACE_MS, clamped)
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
                if (intent?.action == Intent.ACTION_SCREEN_OFF && policy.enabled) lock()
            }
        }, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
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

    override fun onActivityStarted(activity: Activity) {
        started.add(activity)
        main.removeCallbacks(expiry)
    }

    override fun onActivityResumed(activity: Activity) {
        resumed.add(activity)
        val previous = policy.ticket(AppRequestKind.PROTECTED).generation
        policy.resume(SystemClock.elapsedRealtime(), keyguard.isDeviceLocked)
        if (previous != policy.ticket(AppRequestKind.PROTECTED).generation) changed()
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
        if (started.isEmpty() && policy.enabled) {
            policy.background(SystemClock.elapsedRealtime())
            main.postDelayed(expiry, policy.graceMillis)
        }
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
