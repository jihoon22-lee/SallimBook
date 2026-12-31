package io.github.jihoon22lee.sallimbook.auth

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.net.toUri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock
import androidx.activity.result.ActivityResult
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import io.github.jihoon22lee.sallimbook.MainActivity
import io.github.jihoon22lee.sallimbook.reminders.ReminderScheduler
import io.github.jihoon22lee.sallimbook.widget.SallimWidgetProvider
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Slim v2 Capacitor plugin:
 * - Native Keystore session auth (login, onboarding, passkeys, logout)
 * - Single generic parallel `apiRequest` HTTP proxy (up to 32 concurrent calls) + streaming download
 * - Optional biometric App Lock settings (default OFF)
 * - Native helpers: sensitive clipboard (3-minute auto-clear), local reminder scheduling, home widget sync, deep links
 */
@CapacitorPlugin(
    name = "SallimBookAuth",
    permissions = [
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class SallimBookAuthPlugin : Plugin() {
    companion object {
        private const val MAX_PENDING_CALLS = 32
        private const val CLIPBOARD_CLEAR_MILLIS = 180_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private var resumed = false
    private val pending = mutableMapOf<PluginCall, ForegroundRequest>()
    private val lockedAllowed = mutableSetOf<PluginCall>()
    private val cancelled = mutableSetOf<PluginCall>()
    private var uiCall: PluginCall? = null
    private var uiMode: String? = null
    private var uiOutcome: AuthOutcome? = null
    private var lastUiLaunch: Long? = null
    private val auth get() = NativeAuthSession.get(context)
    private val appLock get() = AppLockController.get(context)
    private var lockEventPending = true
    private var pendingDeepLink: String? = null
    private var clipboardClearTask: Runnable? = null
    private var copiedClipDigest: ByteArray? = null
    private var copiedClipDeadline: Long = 0L
    private var pendingClipboardClear = false

    private val lockChanged: () -> Unit = {
        lockEventPending = true
        if (appLock.locked) pending.forEach { (call, gate) ->
            if (call !in lockedAllowed) { gate.cancel(); cancelled.add(call) }
        }
        flushCancelled(); flushLockEvent()
    }

    override fun load() { appLock.addListener(lockChanged) }

    internal fun onHostReady() {
        main.post {
            flushCancelled()
            flushUiResult()
            flushLockEvent()
            flushDeepLink()
        }
    }

    internal fun deliverDeepLink(route: String) {
        val clean = ReminderScheduler.sanitizeRoute(route) ?: return
        main.post {
            pendingDeepLink = clean
            flushDeepLink()
        }
    }

    private fun flushDeepLink() {
        val route = pendingDeepLink ?: return
        if (!trustedForeground()) return
        pendingDeepLink = null
        notifyListeners("deepLink", JSObject().put("route", route), true)
    }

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
        if (pending.size >= MAX_PENDING_CALLS || uiCall != null) { failure(call, AuthCode.AUTH_UNAVAILABLE); return }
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

    // --- Generic Parallel API Proxy & Streaming Download ---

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
        val requestId = call.getString("requestId")
        begin(call) { gate, callback ->
            auth.apiRequest(method, path, headersMap, bodyText, bodyBase64, responseAsBase64, requestId, gate, callback)
        }
    } }

    @PluginMethod fun cancelApiRequest(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val requestId = call.getString("requestId")
        if (requestId.isNullOrBlank() || requestId.length > 128) {
            failure(call, AuthCode.INVALID_REQUEST)
            return@post
        }
        val cancelledOk = auth.cancelRequest(requestId)
        resolve(call, AuthOutcome.success(mapOf("cancelled" to cancelledOk)))
    } }

    @PluginMethod fun downloadFile(call: PluginCall) { main.post {
        val method = call.getString("method") ?: "GET"
        val path = call.getString("path")
        val headersObj = call.getObject("headers")
        val headersMap = headersObj?.let { obj ->
            obj.keys().asSequence().associateWith { obj.opt(it) }
        }
        val bodyText = call.getString("bodyText")
        val filename = call.getString("filename")
        val mimeType = call.getString("mimeType")
        begin(call) { gate, callback ->
            auth.downloadFile(method, path, headersMap, bodyText, filename, mimeType, gate, callback)
        }
    } }

    @PluginMethod fun openDownloadedFile(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val rawUri = call.getString("uri")
        val uri = parseSafeContentUri(rawUri)
        if (uri == null) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        val mimeType = call.getString("mimeType")?.trim()?.takeIf { it.isNotEmpty() }
            ?: context.contentResolver.getType(uri)
            ?: "*/*"
        try {
            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(viewIntent)
            resolve(call, AuthOutcome.success(mapOf("opened" to true)))
        } catch (_: Exception) {
            failure(call, AuthCode.AUTH_UNAVAILABLE)
        }
    } }

    @PluginMethod fun shareDownloadedFile(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val rawUri = call.getString("uri")
        val uri = parseSafeContentUri(rawUri)
        if (uri == null) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        val mimeType = call.getString("mimeType")?.trim()?.takeIf { it.isNotEmpty() }
            ?: context.contentResolver.getType(uri)
            ?: "*/*"
        try {
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(shareIntent, "파일 공유"))
            resolve(call, AuthOutcome.success(mapOf("shared" to true)))
        } catch (_: Exception) {
            failure(call, AuthCode.AUTH_UNAVAILABLE)
        }
    } }

    private fun parseSafeContentUri(raw: String?): Uri? {
        if (raw.isNullOrBlank() || raw.length > 512) return null
        val uri = try { raw.toUri() } catch (_: Exception) { return null }
        if (uri.scheme != "content") return null
        val authority = uri.authority ?: return null
        if (
            authority != "media" &&
            authority != "com.android.providers.downloads" &&
            authority != "com.android.providers.downloads.documents"
        ) {
            return null
        }
        return uri
    }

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
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val enabled = call.getBoolean("enabled")
        val graceMillis = call.data.optLong("graceMillis", appLock.graceMillis)
        if (enabled == null) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        if (!appLock.configure(enabled, graceMillis)) {
            failure(call, AuthCode.APP_LOCKED)
            return@post
        }
        (activity as? MainActivity)?.applyPrivacyFlag(appLock.enabled)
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

    // --- Notification Permission (Opt-in Reminders) ---

    @PluginMethod fun getNotificationPermission(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (Build.VERSION.SDK_INT < 33) {
            resolve(call, AuthOutcome.success(mapOf("granted" to ReminderScheduler.allowed(context), "canRequest" to false)))
            return@post
        }
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        val canRequest = !granted && (
            ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS) ||
                getPermissionState("notifications") != PermissionState.DENIED
            )
        resolve(call, AuthOutcome.success(mapOf("granted" to (granted && ReminderScheduler.allowed(context)), "canRequest" to canRequest)))
    } }

    @PluginMethod fun requestNotificationPermission(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (Build.VERSION.SDK_INT < 33) {
            resolve(call, AuthOutcome.success(mapOf("granted" to ReminderScheduler.allowed(context))))
            return@post
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            resolve(call, AuthOutcome.success(mapOf("granted" to ReminderScheduler.allowed(context))))
            return@post
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
    } }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        val granted = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        resolve(call, AuthOutcome.success(mapOf("granted" to (granted && ReminderScheduler.allowed(context)))))
    }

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
        else {
            clearSensitiveClipboardIfMatched(force = true)
            begin(call, allowLocked = true) { gate, callback -> auth.logout(gate, callback) }
        }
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

    // --- Native UX Utilities (Clipboard with 3-minute auto-clear, Reminders, Home Widget) ---

    @PluginMethod fun copySensitiveText(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val text = call.getString("text")
        if (text.isNullOrEmpty() || text.length > 256) { failure(call, AuthCode.INVALID_REQUEST); return@post }
        val label = call.getString("label") ?: "SallimBook"
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        if (clipboard == null) { failure(call, AuthCode.AUTH_UNAVAILABLE); return@post }
        val clip = ClipData.newPlainText(label, text)
        clip.description.extras = PersistableBundle().apply {
            val sensitiveKey = if (Build.VERSION.SDK_INT >= 33) {
                ClipDescription.EXTRA_IS_SENSITIVE
            } else {
                "android.content.extra.IS_SENSITIVE"
            }
            putBoolean(sensitiveKey, true)
        }
        clipboard.setPrimaryClip(clip)
        scheduleClipboardAutoClear(sha256(text))
        resolve(call, AuthOutcome.success(mapOf("copied" to true)))
    } }

    private fun sha256(text: String): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))

    private fun scheduleClipboardAutoClear(digest: ByteArray) {
        clipboardClearTask?.let { main.removeCallbacks(it) }
        copiedClipDigest?.fill(0)
        copiedClipDigest = digest
        copiedClipDeadline = SystemClock.elapsedRealtime() + CLIPBOARD_CLEAR_MILLIS
        pendingClipboardClear = false
        val task = Runnable {
            clearSensitiveClipboardIfMatched(force = false)
        }
        clipboardClearTask = task
        main.postDelayed(task, CLIPBOARD_CLEAR_MILLIS)
    }

    private fun clearSensitiveClipboardIfMatched(force: Boolean) {
        val expected = copiedClipDigest ?: return
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
        try {
            val current = clipboard.primaryClip
            if (current == null) {
                // Android 10+ hides primaryClip while backgrounded; retry once foregrounded.
                pendingClipboardClear = true
                if (force) {
                    clipboard.clearPrimaryClip()
                }
                return
            }
            val currentText = if (current.itemCount > 0) current.getItemAt(0)?.text?.toString() else null
            if (currentText != null && MessageDigest.isEqual(sha256(currentText), expected)) {
                clipboard.clearPrimaryClip()
            }
            copiedClipDigest?.fill(0)
            copiedClipDigest = null
            copiedClipDeadline = 0L
            pendingClipboardClear = false
        } catch (_: Exception) {
            pendingClipboardClear = true
        }
    }

    @PluginMethod fun scheduleReminders(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
        val items = ReminderScheduler.parseItems(call.data.optJSONArray("items"))
        try {
            val scheduledCount = ReminderScheduler.scheduleAll(context, items)
            resolve(call, AuthOutcome.success(mapOf("scheduled" to scheduledCount)))
        } catch (_: SecurityException) {
            ReminderScheduler.scheduleAll(context, emptyList())
            failure(call, AuthCode.ACCESS_DENIED)
        }
    } }

    @PluginMethod fun updateWidgetData(call: PluginCall) { main.post {
        if (!trustedForeground()) { failure(call, AuthCode.ACCESS_DENIED); return@post }
        if (appLock.locked) { failure(call, AuthCode.APP_LOCKED); return@post }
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
        if (uiCall != null || !auth.available || !AuthPolicy.mayLaunchUi(lastUiLaunch, now)) {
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
        try {
            startActivityForResult(call, intent, "handleUiResult")
        } catch (_: Exception) {
            uiCall = null; uiMode = null; uiOutcome = null
            failure(call, AuthCode.AUTH_UNAVAILABLE)
        }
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
        resumed = true
        main.post {
            if (copiedClipDigest != null && (pendingClipboardClear || SystemClock.elapsedRealtime() >= copiedClipDeadline)) {
                clearSensitiveClipboardIfMatched(force = false)
            }
            flushCancelled()
            flushUiResult()
            flushLockEvent()
            flushDeepLink()
        }
    }

    override fun handleOnPause() {
        resumed = false
        main.post {
            pending.forEach { (call, gate) ->
                if (call !in lockedAllowed) { gate.cancel(); cancelled.add(call) }
            }
        }
        super.handleOnPause()
    }

    override fun handleOnDestroy() {
        clipboardClearTask?.let { main.removeCallbacks(it) }
        clipboardClearTask = null
        clearSensitiveClipboardIfMatched(force = true)
        copiedClipDigest?.fill(0)
        copiedClipDigest = null
        pendingClipboardClear = false
        appLock.removeListener(lockChanged)
        pending.values.forEach { it.cancel() }
        pending.clear()
        super.handleOnDestroy()
    }
}
