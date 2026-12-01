package io.github.jihoon22lee.sallimbook.auth

import android.app.Activity
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.jihoon22lee.sallimbook.MainActivity
import io.github.jihoon22lee.sallimbook.reminders.ReminderScheduler
import io.github.jihoon22lee.sallimbook.widget.SallimWidgetProvider
import org.json.JSONObject

/**
 * Slim v2 Capacitor plugin:
 * - Native Keystore session auth (login, onboarding, passkeys, logout)
 * - Single generic parallel `apiRequest` HTTP proxy (up to 16 concurrent calls)
 * - Optional biometric App Lock settings (default OFF)
 * - Native helpers: sensitive clipboard, local reminder scheduling, home widget sync
 */
@CapacitorPlugin(name = "SallimBookAuth")
class SallimBookAuthPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var resumed = false
    private val pending = mutableMapOf<PluginCall, ForegroundRequest>()
    private val lockedAllowed = mutableSetOf<PluginCall>()
    private val cancelled = mutableSetOf<PluginCall>()
    private var uiCall: PluginCall? = null
    private var uiMode: String? = null
    private var uiOutcome: AuthOutcome? = null
    private var lastUiLaunch = Long.MIN_VALUE
    private val auth get() = NativeAuthSession.get(context)
    private val appLock get() = AppLockController.get(context)
    private var lockEventPending = true

    private val lockChanged: () -> Unit = {
        lockEventPending = true
        if (appLock.locked) pending.forEach { (call, gate) ->
            if (call !in lockedAllowed) { gate.cancel(); cancelled.add(call) }
        }
        flushCancelled(); flushLockEvent()
    }

    override fun load() { appLock.addListener(lockChanged) }

    private fun flushLockEvent() {
        if (lockEventPending && trustedForeground()) {
            lockEventPending = false
            notifyListeners(
                "appLockChanged",
                JSObject()
                    .put("enabled", appLock.enabled)
                    .put("locked", appLock.locked)
                    .put("graceMillis", appLock.graceMillis),
                true,
            )
        }
    }

    private fun trustedForeground(): Boolean = resumed && !activity.isFinishing && !activity.isDestroyed &&
        (activity as? MainActivity)?.secureBridgeReady == true &&
        !context.getSystemService(KeyguardManager::class.java).isDeviceLocked &&
        AuthPolicy.trustedBridgeUrl(bridge.webView.url)

    private fun emptyOptions(call: PluginCall): Boolean = call.data.length() == 0

    private fun resolve(call: PluginCall, outcome: AuthOutcome) {
        val response = JSObject().put("ok", outcome.code == null)
        if (outcome.code != null) response.put("code", outcome.code.name)
        else response.put("value", JSONObject(outcome.value ?: emptyMap<String, Any?>()))
        call.resolve(response)
    }

    private fun failure(call: PluginCall, code: AuthCode) = resolve(call, AuthOutcome.failure(code))

    private fun begin(call: PluginCall, allowLocked: Boolean = false, action: (ForegroundRequest, (AuthOutcome) -> Unit) -> Unit) {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return }
        if (appLock.locked && !allowLocked) { failure(call, AuthCode.APP_LOCKED); return }
        if (pending.size >= 16 || uiCall != null) { failure(call, AuthCode.AUTH_UNAVAILABLE); return }
        val gate = ForegroundRequest()
        pending[call] = gate
        if (allowLocked) lockedAllowed.add(call)
        action(gate) { outcome ->
            main.post {
                if (pending[call] !== gate) return@post
                val loggedOut = allowLocked && outcome.value?.get("status") == "signedOut"
                if ((gate.isActive() || loggedOut) && trustedForeground() && (!appLock.locked || allowLocked)) {
                    pending.remove(call)
                    lockedAllowed.remove(call)
                    resolve(call, outcome)
                } else {
                    gate.cancel()
                    cancelled.add(call)
                    flushCancelled()
                }
            }
        }
    }

    // --- Generic Parallel API Proxy ---

    @PluginMethod fun apiRequest(call: PluginCall) { main.post {
        val method = call.getString("method")
        val path = call.getString("path")
        val headersObj = call.getObject("headers")
        val headersMap = headersObj?.let { obj ->
            obj.keys().asSequence().associateWith { obj.opt(it) }
        }
        val bodyText = call.getString("bodyText")
        val bodyBase64 = call.getString("bodyBase64")
        val responseAsBase64 = call.getBoolean("responseAsBase64", false) == true
        begin(call) { gate, callback ->
            auth.apiRequest(method, path, headersMap, bodyText, bodyBase64, responseAsBase64, gate, callback)
        }
    } }

    // --- App Lock Settings (Opt-in, default OFF) ---

    @PluginMethod fun getAppLock(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else if (!trustedForeground()) failure(call, AuthCode.ACCESS_DENIED)
        else resolve(call, AuthOutcome.success(mapOf(
            "enabled" to appLock.enabled,
            "locked" to appLock.locked,
            "graceMillis" to appLock.graceMillis,
        )))
    } }

    @PluginMethod fun setAppLockSettings(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        val enabled = call.getBoolean("enabled")
        val graceMillis = call.data.optLong("graceMillis", appLock.graceMillis)
        if (enabled == null) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        appLock.configure(enabled, graceMillis)
        resolve(call, AuthOutcome.success(mapOf(
            "enabled" to appLock.enabled,
            "locked" to appLock.locked,
            "graceMillis" to appLock.graceMillis,
        )))
    } }

    @PluginMethod fun lockApp(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else if (!trustedForeground()) failure(call, AuthCode.ACCESS_DENIED)
        else {
            appLock.lock()
            resolve(call, AuthOutcome.success(mapOf("locked" to appLock.locked)))
        }
    } }

    // --- Session & Auth Activities ---

    @PluginMethod fun getSession(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else begin(call, allowLocked = true) { gate, callback -> auth.getSession(gate, callback) }
    } }

    @PluginMethod fun getSetupStatus(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else begin(call, allowLocked = true) { gate, callback -> auth.getSetupStatus(gate, callback) }
    } }

    @PluginMethod fun logout(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else begin(call, allowLocked = true) { gate, callback -> auth.logout(gate, callback) }
    } }

    @PluginMethod fun createHousehold(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeOnboardingActivity.SETUP, allowLocked = true)
    } }

    @PluginMethod fun connectHousehold(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeOnboardingActivity.CONNECT, allowLocked = true)
    } }

    @PluginMethod fun createConnectionCode(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeOnboardingActivity.CREATE_CODE)
    } }

    @PluginMethod fun login(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.LOGIN, allowLocked = true)
    } }

    @PluginMethod fun acceptInvitation(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.INVITATION, allowLocked = true)
    } }

    @PluginMethod fun createInvitation(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.CREATE_INVITATION)
    } }

    @PluginMethod fun reauthenticate(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.REAUTHENTICATE, allowLocked = true)
    } }

    @PluginMethod fun changePassword(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.CHANGE_PASSWORD)
    } }

    @PluginMethod fun revokeOtherDevices(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativeAuthActivity.SIGN_OUT_OTHERS)
    } }

    @PluginMethod fun loginWithPasskey(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativePasskeyActivity.LOGIN, allowLocked = true)
    } }

    @PluginMethod fun registerPasskey(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativePasskeyActivity.REGISTER)
    } }

    @PluginMethod fun revokePasskey(call: PluginCall) { main.post {
        val id = call.getString("passkeyId")
        val ifMatch = call.getString("ifMatch")
        if (!PasskeyPolicy.target(id, ifMatch)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativePasskeyActivity.REVOKE, targetId = id, ifMatch = ifMatch)
    } }

    @PluginMethod fun revokeDeviceWithPasskey(call: PluginCall) { main.post {
        val id = call.getString("deviceId")
        val ifMatch = call.getString("ifMatch")
        if (!PasskeyPolicy.target(id, ifMatch)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativePasskeyActivity.DEVICE, targetId = id, ifMatch = ifMatch)
    } }

    @PluginMethod fun createInvitationWithPasskey(call: PluginCall) { main.post {
        if (!emptyOptions(call)) failure(call, AuthCode.INVALID_REQUEST)
        else launchUi(call, NativePasskeyActivity.INVITE)
    } }

    // --- Native UX Utilities (Clipboard, Reminders, Home Widget) ---

    @PluginMethod fun copySensitiveText(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        val text = call.getString("text")
        if (text.isNullOrEmpty() || text.length > 256) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        val label = call.getString("label") ?: "SallimBook"
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        if (clipboard == null) { failure(call, AuthCode.AUTH_UNAVAILABLE); return@post }
        val clip = ClipData.newPlainText(label, text)
        if (Build.VERSION.SDK_INT >= 33) {
            clip.description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        }
        clipboard.setPrimaryClip(clip)
        resolve(call, AuthOutcome.success(mapOf("copied" to true)))
    } }

    @PluginMethod fun scheduleReminders(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        val items = ReminderScheduler.parseItems(call.data.optJSONArray("items"))
        ReminderScheduler.scheduleAll(context, items)
        resolve(call, AuthOutcome.success(mapOf("scheduled" to items.size)))
    } }

    @PluginMethod fun updateWidgetData(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        val netWorth = call.getString("netWorth") ?: "-"
        val margin = call.getString("margin") ?: "-"
        val dueSummary = call.getString("dueSummary") ?: "오늘 챙길 일 없음"
        val updatedLabel = call.getString("updatedLabel") ?: "SallimBook"
        SallimWidgetProvider.updateSummary(context, netWorth, margin, dueSummary, updatedLabel)
        resolve(call, AuthOutcome.success(mapOf("updated" to true)))
    } }

    // --- Activity Launch Lifecycle ---

    private fun launchUi(
        call: PluginCall,
        mode: String,
        allowLocked: Boolean = false,
        targetId: String? = null,
        ifMatch: String? = null,
    ) {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return }
        if (appLock.locked && !allowLocked) { failure(call, AuthCode.APP_LOCKED); return }
        val now = SystemClock.elapsedRealtime()
        if (uiCall != null || !auth.available || now - lastUiLaunch < 250) {
            failure(call, AuthCode.AUTH_UNAVAILABLE); return
        }
        val component = when (mode) {
            NativeOnboardingActivity.SETUP, NativeOnboardingActivity.CONNECT, NativeOnboardingActivity.CREATE_CODE ->
                NativeOnboardingActivity::class.java
            NativePasskeyActivity.LOGIN, NativePasskeyActivity.REGISTER, NativePasskeyActivity.REVOKE,
            NativePasskeyActivity.DEVICE, NativePasskeyActivity.INVITE ->
                NativePasskeyActivity::class.java
            else -> NativeAuthActivity::class.java
        }
        uiCall = call
        uiMode = mode
        uiOutcome = null
        lastUiLaunch = now
        val intent = Intent(context, component).putExtra(NativeAuthActivity.EXTRA_MODE, mode)
        if (targetId != null) intent.putExtra(NativePasskeyActivity.EXTRA_ID, targetId)
        if (ifMatch != null) intent.putExtra(NativePasskeyActivity.EXTRA_VERSION, ifMatch)
        startActivityForResult(call, intent, "handleUiResult")
    }

    @ActivityCallback
    private fun handleUiResult(call: PluginCall?, result: ActivityResult) {
        main.post {
            val active = uiCall
            if (active == null || (call != null && call !== active)) return@post
            val data = result.data
            val outcome = if (result.resultCode == Activity.RESULT_OK) {
                AuthOutcome.success(mapOf("status" to (data?.getStringExtra(NativeAuthActivity.EXTRA_STATUS) ?: "completed")))
            } else {
                val raw = data?.getStringExtra(NativeAuthActivity.EXTRA_ERROR)
                val code = AuthCode.entries.firstOrNull { it.name == raw } ?: AuthCode.AUTH_CANCELLED
                AuthOutcome.failure(code)
            }
            uiOutcome = outcome
            flushUiResult()
        }
    }

    private fun flushUiResult() {
        val active = uiCall ?: return
        val outcome = uiOutcome ?: return
        if (!trustedForeground()) return
        uiCall = null; uiMode = null; uiOutcome = null
        resolve(active, outcome)
    }

    private fun flushCancelled() {
        if (!trustedForeground()) return
        val items = cancelled.toList()
        cancelled.clear()
        for (call in items) {
            pending.remove(call)
            lockedAllowed.remove(call)
            failure(call, if (appLock.locked) AuthCode.APP_LOCKED else AuthCode.AUTH_CANCELLED)
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        main.post {
            resumed = true
            flushCancelled()
            flushUiResult()
            flushLockEvent()
        }
    }

    override fun handleOnPause() {
        main.post {
            resumed = false
            pending.forEach { (call, gate) ->
                if (call !in lockedAllowed) { gate.cancel(); cancelled.add(call) }
            }
        }
        super.handleOnPause()
    }

    override fun handleOnDestroy() {
        appLock.removeListener(lockChanged)
        pending.values.forEach { it.cancel() }
        pending.clear()
        super.handleOnDestroy()
    }
}
