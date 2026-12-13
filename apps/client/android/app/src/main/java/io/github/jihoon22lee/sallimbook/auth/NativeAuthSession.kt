package io.github.jihoon22lee.sallimbook.auth

import android.content.ContentValues
import android.content.Context
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import io.github.jihoon22lee.sallimbook.BuildConfig
import io.github.jihoon22lee.sallimbook.reminders.ReminderScheduler
import io.github.jihoon22lee.sallimbook.widget.SallimWidgetProvider
import org.json.JSONObject
import org.json.JSONTokener
import java.time.Instant
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** This value is delivered exclusively to NativeAuthActivity, never an AuthOutcome or Intent. */
internal class NativeInvitation(val token: CharArray, val expiresAt: String) {
    fun discard() { token.fill('\u0000') }
    override fun toString() = "NativeInvitation(redacted)"
}

internal object NativeAccessLifetime {
    const val REQUIRED_MILLIS = 15_000L
    fun usable(now: Long, expiresAt: Long, requiredMillis: Long = 0L): Boolean =
        expiresAt > now + requiredMillis
}

/**
 * Account session & generic parallel API proxy.
 *
 * - 6-thread pool runs concurrent React `apiRequest` calls in parallel
 * - Only refresh token rotation is serialized via `refreshLock`
 * - Tokens stay exclusively in native memory / Android Keystore (`RefreshStore`)
 */
internal class NativeAuthSession private constructor(context: Context) {
    companion object {
        @Volatile private var instance: NativeAuthSession? = null

        fun get(context: Context): NativeAuthSession = instance ?: synchronized(this) {
            instance ?: NativeAuthSession(context.applicationContext).also { instance = it }
        }
    }

    private val app = context.applicationContext
    private val origin = AuthPolicy.apiOrigin(BuildConfig.SALLIMBOOK_API_ORIGIN)
    val available = origin != null && (app.applicationInfo.flags and ApplicationInfo.FLAG_ALLOW_BACKUP) == 0
    private val executor = Executors.newFixedThreadPool(6) { task ->
        Thread(task, "sallimbook-api").apply { isDaemon = true }
    }
    private val refreshLock = Any()
    private val appLock by lazy { AppLockController.get(app) }

    private fun authorize(gate: ForegroundRequest, kind: AppRequestKind = AppRequestKind.PROTECTED) {
        if (kind in setOf(AppRequestKind.LOGIN, AppRequestKind.INVITATION) && appLock.locked && hasLocalSession()) {
            throw AuthFailure(AuthCode.APP_LOCKED)
        }
        appLock.bind(gate, kind)
    }

    private data class AccessTokenState(val token: String, val expiresAt: Long)

    private val store by lazy { RefreshStore(app, origin.orEmpty()) }
    private val installDevices by lazy { InstallDeviceStore(app, origin.orEmpty()) }
    private val http by lazy { NativeAuthHttp(origin ?: throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)) }
    private val inFlightRequests = ConcurrentHashMap<String, ForegroundRequest>()
    @Volatile private var accessState: AccessTokenState? = null

    fun hasLocalSession(): Boolean = accessState != null || available && store.hasRefresh()

    fun cancelRequest(requestId: String): Boolean {
        val gate = inFlightRequests.remove(requestId) ?: return false
        gate.cancel()
        return true
    }

    private fun invalidateIfCurrent(expired: String) {
        synchronized(refreshLock) {
            if (accessState?.token == expired) {
                accessState = null
            }
        }
    }

    private fun <T> withAccessRetry(
        gate: ForegroundRequest,
        requiredMillis: Long = 0L,
        isUnauthorized: (T) -> Boolean,
        onConfirmedUnauthorized: () -> Unit = {
            clearLocal()
            throw AuthFailure(AuthCode.SESSION_EXPIRED)
        },
        execute: (String) -> T,
    ): T = NativeAccessRetry.runWithSingleRefreshRetry(
        obtainToken = { access(gate, requiredMillis) },
        invalidateToken = ::invalidateIfCurrent,
        execute = execute,
        isUnauthorized = isUnauthorized,
        onConfirmedUnauthorized = onConfirmedUnauthorized,
    )

    private fun execute(gate: ForegroundRequest, callback: (AuthOutcome) -> Unit, action: () -> AuthOutcome) {
        executor.execute {
            val outcome = try {
                authorize(gate)
                gate.check()
                action().also { gate.check() }
            } catch (failure: AuthFailure) {
                AuthOutcome.failure(failure.code)
            } catch (_: Exception) {
                AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE)
            }
            callback(outcome)
        }
    }

    private fun requireAvailable() {
        if (!available) throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
    }

    private fun install(tokens: NativeTokens) {
        accessState = AccessTokenState(
            token = tokens.access,
            expiresAt = SystemClock.elapsedRealtime() + maxOf(1, tokens.expiresIn - 30) * 1000L,
        )
    }

    private fun dropSession() {
        synchronized(refreshLock) {
            accessState = null
            store.clear()
        }
        // Run external side effects outside refreshLock to prevent AB-BA deadlocks with gate locks.
        try { SallimWidgetProvider.clear(app) } catch (_: Exception) { }
        try { ReminderScheduler.scheduleAll(app, emptyList()) } catch (_: Exception) { }
        if (appLock.enabled) appLock.lock()
    }

    private fun clearLocal() = dropSession()

    private fun keepInstallDevice(sent: Map<String, String>?, body: Any?) {
        try { NativeInstallDevice.accept(installDevices, sent, body) } catch (_: Exception) { }
    }

    private fun acceptTokens(body: Any?, gate: ForegroundRequest) {
        val tokens = NativeTokens.parse(body)
        gate.whileActive {
            synchronized(refreshLock) {
                store.save(tokens.refresh)
                install(tokens)
            }
        }
    }

    private val rotation by lazy {
        NativeRefreshRotation(store, http::refresh, ::install, ::clearLocal, ::dropSession)
    }

    /** Fast lock-free read when accessState is valid; serializes ONLY refresh rotation. */
    private fun access(gate: ForegroundRequest, requiredMillis: Long = 0): String {
        requireAvailable()
        gate.check()
        val current = accessState
        if (current != null && NativeAccessLifetime.usable(SystemClock.elapsedRealtime(), current.expiresAt, requiredMillis)) {
            return current.token
        }
        synchronized(refreshLock) {
            val recheck = accessState
            if (recheck != null && NativeAccessLifetime.usable(SystemClock.elapsedRealtime(), recheck.expiresAt, requiredMillis)) {
                return recheck.token
            }
            accessState = null
            rotation.rotate(gate)
            val refreshed = accessState
            if (refreshed == null || !NativeAccessLifetime.usable(SystemClock.elapsedRealtime(), refreshed.expiresAt, requiredMillis)) {
                throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
            }
            return refreshed.token
        }
    }

    /**
     * Generic parallel API proxy for all `/api/v1/...` endpoints.
     * Supports JSON bodies/responses and base64-encoded binary uploads/downloads (up to 64 MiB).
     */
    fun apiRequest(
        method: String?,
        path: String?,
        headers: Map<String, Any?>?,
        bodyText: String?,
        bodyBase64: String?,
        responseAsBase64: Boolean,
        requestId: String?,
        gate: ForegroundRequest,
        callback: (AuthOutcome) -> Unit,
    ) {
        if (requestId != null && requestId.length > 128) {
            callback(AuthOutcome.failure(AuthCode.INVALID_REQUEST))
            return
        }
        if (!requestId.isNullOrBlank()) {
            if (inFlightRequests.putIfAbsent(requestId, gate) != null) {
                callback(AuthOutcome.failure(AuthCode.INVALID_REQUEST))
                return
            }
        }
        execute(gate, { outcome ->
            if (!requestId.isNullOrBlank()) inFlightRequests.remove(requestId, gate)
            callback(outcome)
        }) {
            requireAvailable()
            val cleanMethod = ApiBoundaryPolicy.validateMethod(method)
            val cleanPath = ApiBoundaryPolicy.validatePath(path)
            val cleanHeaders = ApiBoundaryPolicy.sanitizeRequestHeaders(headers)
            val binaryPath = ApiBoundaryPolicy.isBinaryPath(cleanPath)
            val bodyBytes: ByteArray? = when {
                bodyBase64 != null -> {
                    if (!binaryPath) throw AuthFailure(AuthCode.INVALID_REQUEST)
                    val decoded = try { Base64.getDecoder().decode(bodyBase64) }
                    catch (_: Exception) { throw AuthFailure(AuthCode.INVALID_REQUEST) }
                    if (decoded.size > ApiBoundaryPolicy.MAX_BINARY_BYTES) throw AuthFailure(AuthCode.INVALID_REQUEST)
                    decoded
                }
                bodyText != null -> {
                    val encoded = bodyText.toByteArray(Charsets.UTF_8)
                    val limit = if (binaryPath) ApiBoundaryPolicy.MAX_BINARY_BYTES else ApiBoundaryPolicy.MAX_JSON_REQUEST_BYTES
                    if (encoded.size > limit) throw AuthFailure(AuthCode.INVALID_REQUEST)
                    encoded
                }
                else -> null
            }
            val contentType = cleanHeaders["Content-Type"] ?: if (bodyBase64 != null) "application/octet-stream" else "application/json; charset=utf-8"
            val maxResp = if (binaryPath || responseAsBase64) ApiBoundaryPolicy.MAX_BINARY_BYTES else ApiBoundaryPolicy.MAX_JSON_RESPONSE_BYTES
            val requiredMillis = if (binaryPath) 30_000L else 0L
            val response = withAccessRetry(
                gate = gate,
                requiredMillis = requiredMillis,
                isUnauthorized = { it.status == 401 },
            ) { currentToken ->
                http.rawSend(
                    method = cleanMethod,
                    path = cleanPath,
                    requestHeaders = cleanHeaders,
                    bodyBytes = bodyBytes,
                    contentType = contentType,
                    accessToken = currentToken,
                    gate = gate,
                    maxResponseBytes = maxResp,
                    longTimeout = binaryPath,
                )
            }
            val result = linkedMapOf<String, Any?>(
                "status" to response.status,
                "headers" to response.headers,
            )
            if (responseAsBase64 || (binaryPath && response.contentType != null && !response.contentType.startsWith("application/json"))) {
                result["bodyBase64"] = Base64.getEncoder().encodeToString(response.bodyBytes)
            } else {
                result["bodyText"] = response.bodyBytes.toString(Charsets.UTF_8)
            }
            AuthOutcome.success(result)
        }
    }

    /**
     * Streams a binary API response (PDF/image document or ZIP export) directly to
     * `Downloads/SallimBook` via MediaStore without loading the file into WebView or JVM heap.
     */
    fun downloadFile(
        method: String?,
        path: String?,
        headers: Map<String, Any?>?,
        bodyText: String?,
        filename: String?,
        mimeType: String?,
        gate: ForegroundRequest,
        callback: (AuthOutcome) -> Unit,
    ) = execute(gate, callback) {
        requireAvailable()
        val cleanMethod = ApiBoundaryPolicy.validateMethod(method ?: "GET")
        val cleanPath = ApiBoundaryPolicy.validatePath(path)
        val cleanHeaders = ApiBoundaryPolicy.sanitizeRequestHeaders(headers)
        if (!ApiBoundaryPolicy.isBinaryPath(cleanPath)) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val bodyBytes = bodyText?.toByteArray(Charsets.UTF_8)
        if (bodyBytes != null && bodyBytes.size > ApiBoundaryPolicy.MAX_JSON_REQUEST_BYTES) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        val safeFilename = sanitizeFilename(filename)
        val resolver = app.contentResolver
        var pendingUri: Uri? = null
        var resolvedMime = mimeType?.trim()?.takeIf { it.isNotEmpty() } ?: "application/octet-stream"
        try {
            val response = withAccessRetry(
                gate = gate,
                requiredMillis = 30_000L,
                isUnauthorized = { it.status == 401 },
            ) { currentToken ->
                pendingUri?.let {
                    try { resolver.delete(it, null, null) } catch (_: Exception) { }
                    pendingUri = null
                }
                http.rawStreamDownload(
                    method = cleanMethod,
                    path = cleanPath,
                    requestHeaders = cleanHeaders,
                    bodyBytes = bodyBytes,
                    contentType = cleanHeaders["Content-Type"] ?: "application/json; charset=utf-8",
                    accessToken = currentToken,
                    gate = gate,
                    maxResponseBytes = ApiBoundaryPolicy.MAX_BINARY_BYTES.toLong(),
                ) { _, _, respContentType ->
                    val effectiveMime = respContentType?.substringBefore(';')?.trim()?.takeIf { it.isNotEmpty() }
                        ?: resolvedMime
                    resolvedMime = effectiveMime
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeFilename)
                        put(MediaStore.Downloads.MIME_TYPE, effectiveMime)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/SallimBook")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val inserted = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
                    pendingUri = inserted
                    resolver.openOutputStream(inserted)
                        ?: throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
                }
            }
            val savedUri = pendingUri
            if (response.status !in 200..299 || savedUri == null) {
                savedUri?.let { try { resolver.delete(it, null, null) } catch (_: Exception) { } }
                pendingUri = null
                val code = when (response.status) {
                    403 -> AuthCode.ACCESS_DENIED
                    429 -> AuthCode.RATE_LIMITED
                    else -> AuthCode.NETWORK_UNAVAILABLE
                }
                throw AuthFailure(code)
            }
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            resolver.update(savedUri, done, null, null)
            val actualFilename = try {
                resolver.query(savedUri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }?.takeIf { it.isNotBlank() } ?: safeFilename
            } catch (_: Exception) {
                safeFilename
            }
            pendingUri = null
            AuthOutcome.success(
                mapOf(
                    "uri" to savedUri.toString(),
                    "filename" to actualFilename,
                    "mimeType" to resolvedMime,
                    "sizeBytes" to response.bytesWritten,
                ),
            )
        } catch (failure: AuthFailure) {
            pendingUri?.let { try { resolver.delete(it, null, null) } catch (_: Exception) { } }
            throw failure
        } catch (_: Exception) {
            pendingUri?.let { try { resolver.delete(it, null, null) } catch (_: Exception) { } }
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        }
    }

    private fun sanitizeFilename(raw: String?): String {
        val base = (raw ?: "sallimbook-file")
            .replace(Regex("[/\\\\:*?\"<>|\\u0000-\\u001F]"), "_")
            .trim()
            .trimStart('.')
            .take(120)
        return base.ifEmpty { "sallimbook-file" }
    }

    fun getSession(gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) = execute(gate, callback) {
        if (!available) return@execute AuthOutcome.success(
            mapOf("available" to false, "authenticated" to false, "hasLocalSession" to false),
        )
        if (accessState == null && !store.hasRefresh()) {
            return@execute AuthOutcome.success(
                mapOf("available" to true, "authenticated" to false, "hasLocalSession" to false),
            )
        }
        val response = withAccessRetry(
            gate = gate,
            isUnauthorized = { it.status == 401 },
            onConfirmedUnauthorized = { clearLocal() },
        ) { currentToken ->
            http.send("GET", "/api/v1/me", gate, accessToken = currentToken)
        }
        if (response.status == 401) {
            AuthOutcome.success(
                mapOf("available" to true, "authenticated" to false, "hasLocalSession" to false),
            )
        } else if (response.status == 200) {
            AuthPolicy.metadataBody("GET", "/api/v1/me", response.status, response.body)
            AuthOutcome.success(
                mapOf("available" to true, "authenticated" to true, "hasLocalSession" to true),
            )
        } else throw AuthFailure(AuthCode.ACCESS_DENIED)
    }

    fun getSetupStatus(gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) {
        executor.execute {
            val outcome = try {
                authorize(gate, AppRequestKind.SETUP_STATUS)
                requireAvailable(); gate.check()
                val response = http.send("GET", NativeOnboardingPolicy.STATUS_PATH, gate, nativeOnboarding = true)
                val value = NativeOnboardingPolicy.setupStatus(response.status, response.body)
                gate.check()
                AuthOutcome.success(value)
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            callback(outcome)
        }
    }

    fun enrollHousehold(
        displayName: String, password: CharArray, connectionCode: CharArray?,
        gate: ForegroundRequest, callback: (AuthOutcome) -> Unit,
    ) {
        val attempt = NativeOnboardingAttempt(SystemClock::elapsedRealtime)
        executor.execute {
            var payload: JSONObject? = null
            val outcome = try {
                requireAvailable()
                if (hasLocalSession()) throw AuthFailure(AuthCode.ACCESS_DENIED)
                authorize(gate, AppRequestKind.ONBOARDING)
                gate.check(); attempt.check()
                if (!NativeOnboardingPolicy.name(displayName) || !NativeOnboardingPolicy.password(password) ||
                    connectionCode != null && !NativeOnboardingPolicy.code(connectionCode)) {
                    throw AuthFailure(AuthCode.INVALID_REQUEST)
                }
                val connecting = connectionCode != null
                payload = JSONObject().put("display_name", displayName).put("password", String(password)).put("device_label", "Android")
                if (connectionCode != null) payload.put("code", String(connectionCode))
                password.fill('\u0000'); connectionCode?.fill('\u0000')
                val response = http.send("POST", if (connecting) NativeOnboardingPolicy.CONNECT_PATH else NativeOnboardingPolicy.SETUP_PATH,
                    gate, body = payload, nativeOnboarding = true)
                val access = NativeOnboardingPolicy.enrollmentAccess(response.status, response.body)
                gate.check(); attempt.check()
                val me = http.send("GET", "/api/v1/me", gate, accessToken = access)
                if (me.status != 200) throw AuthFailure(NativeOnboardingPolicy.error(me.status, me.body))
                val member = AuthPolicy.metadataBody("GET", "/api/v1/me", 200, me.body) as Map<*, *>
                if (member["role"] != if (connecting) "member" else "owner") throw AuthFailure(AuthCode.ACCESS_DENIED)
                attempt.install(
                    gate,
                    save = { acceptTokens(response.body, gate) },
                    unlock = { appLock.finishServerAuthentication(gate) },
                    rollback = { dropSession() },
                )
                AuthOutcome.success(mapOf("status" to "authenticated"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            finally {
                payload?.remove("password"); payload?.remove("code")
                password.fill('\u0000'); connectionCode?.fill('\u0000')
            }
            callback(outcome)
        }
    }

    fun createConnectionCode(gate: ForegroundRequest, callback: (AuthOutcome, NativeConnectionCode?) -> Unit) {
        val attempt = NativeOnboardingAttempt(SystemClock::elapsedRealtime)
        executor.execute {
            var code: NativeConnectionCode? = null
            val outcome = try {
                authorize(gate); requireAvailable(); gate.check(); attempt.check()
                val response = withAccessRetry(
                    gate = gate,
                    requiredMillis = NativeAccessLifetime.REQUIRED_MILLIS,
                    isUnauthorized = { it.status == 401 },
                ) { currentToken ->
                    http.send("POST", NativeOnboardingPolicy.CODE_PATH, gate,
                        accessToken = currentToken, nativeOnboarding = true)
                }
                code = NativeOnboardingPolicy.connectionCode(response.status, response.body)
                gate.check(); attempt.check()
                AuthOutcome.success(mapOf("status" to "created"))
            } catch (failure: AuthFailure) { code?.discard(); code = null; AuthOutcome.failure(failure.code) }
            catch (_: Exception) { code?.discard(); code = null; AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            callback(outcome, code)
        }
    }

    fun login(
        loginName: String, password: CharArray, deviceLabel: String,
        gate: ForegroundRequest, callback: (AuthOutcome) -> Unit,
    ) {
        executor.execute {
            var payload: JSONObject? = null
            val outcome = try {
                authorize(gate, AppRequestKind.LOGIN)
                requireAvailable()
                gate.check()
                val install = try { NativeInstallDevice.claim(installDevices) } catch (_: Exception) { null }
                payload = JSONObject().put("login_name", loginName).put("password", String(password))
                    .put("device_label", deviceLabel)
                install?.let { payload.put("install", JSONObject(it)) }
                password.fill('\u0000')
                val response = http.send("POST", "/api/v1/auth/native/login", gate, body = payload)
                if (response.status != 200) throw AuthFailure(AuthPolicy.credentialFailure(response.status))
                acceptTokens(response.body, gate)
                keepInstallDevice(install, response.body)
                appLock.finishServerAuthentication(gate)
                AuthOutcome.success(mapOf("status" to "authenticated"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            finally {
                payload?.remove("password")
                payload?.remove("install")
                password.fill('\u0000')
            }
            callback(outcome)
        }
    }

    fun reauthenticate(password: CharArray, gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) {
        executor.execute {
            var payload: JSONObject? = null
            val outcome = try {
                authorize(gate, AppRequestKind.REAUTHENTICATE)
                requireAvailable()
                gate.check()
                payload = JSONObject().put("password", String(password))
                password.fill('\u0000')
                val response = withAccessRetry(
                    gate = gate,
                    requiredMillis = NativeAccessLifetime.REQUIRED_MILLIS,
                    isUnauthorized = { it.status == 401 },
                ) { currentToken ->
                    http.send("POST", "/api/v1/auth/native/reauthenticate", gate,
                        body = payload, accessToken = currentToken)
                }
                if (response.status != 200) throw AuthFailure(AuthPolicy.credentialFailure(response.status))
                AuthPolicy.metadataBody("GET", "/api/v1/me", response.status, response.body)
                gate.check()
                appLock.finishServerAuthentication(gate)
                AuthOutcome.success(mapOf("status" to "authenticated"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            finally {
                payload?.remove("password")
                password.fill('\u0000')
            }
            callback(outcome)
        }
    }

    fun changePassword(current: CharArray, next: CharArray, gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) =
        accountPassword("/api/v1/auth/password", current, next, gate, callback)

    fun revokeOtherDevices(password: CharArray, gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) =
        accountPassword("/api/v1/devices/revoke-others", password, null, gate, callback)

    private fun accountPassword(
        path: String, current: CharArray, next: CharArray?, gate: ForegroundRequest, callback: (AuthOutcome) -> Unit,
    ) {
        executor.execute {
            var payload: JSONObject? = null
            val outcome = try {
                authorize(gate); requireAvailable(); gate.check()
                payload = if (next == null) JSONObject().put("password", String(current))
                else JSONObject().put("current_password", String(current)).put("new_password", String(next))
                current.fill('\u0000'); next?.fill('\u0000')
                val response = withAccessRetry(
                    gate = gate,
                    isUnauthorized = { it.status == 401 },
                ) { currentToken ->
                    http.send("POST", path, gate, body = payload, accessToken = currentToken)
                }
                if (response.status == 422) throw AuthFailure(AuthCode.VALIDATION_ERROR)
                if (response.status != 200) throw AuthFailure(AuthPolicy.credentialFailure(response.status))
                AuthPolicy.revokedDevices(response.body)
                gate.check()
                AuthOutcome.success(mapOf("status" to if (next == null) "revoked" else "changed"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            finally {
                payload?.remove("password"); payload?.remove("current_password"); payload?.remove("new_password")
                current.fill('\u0000'); next?.fill('\u0000')
            }
            callback(outcome)
        }
    }

    fun acceptInvitation(
        invitation: CharArray, password: CharArray, displayName: String,
        gate: ForegroundRequest, callback: (AuthOutcome) -> Unit,
    ) {
        executor.execute {
            var payload: JSONObject? = null
            val outcome = try {
                authorize(gate, AppRequestKind.INVITATION)
                requireAvailable(); gate.check()
                payload = JSONObject().put("token", String(invitation)).put("password", String(password))
                    .put("display_name", displayName)
                password.fill('\u0000'); invitation.fill('\u0000')
                val response = http.send("POST", "/api/v1/auth/invitations/accept", gate, body = payload)
                if (response.status != 201) throw AuthFailure(AuthCode.REGISTRATION_FAILED)
                AuthOutcome.success(mapOf("status" to "accepted"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            finally {
                payload?.remove("password"); payload?.remove("token")
                password.fill('\u0000'); invitation.fill('\u0000')
            }
            callback(outcome)
        }
    }

    fun createInvitation(
        intendedLogin: String, gate: ForegroundRequest,
        callback: (AuthOutcome, NativeInvitation?) -> Unit,
    ) {
        executor.execute {
            var invitation: NativeInvitation? = null
            val outcome = try {
                authorize(gate, AppRequestKind.PROTECTED)
                requireAvailable(); gate.check()
                val response = withAccessRetry(
                    gate = gate,
                    isUnauthorized = { it.status == 401 },
                ) { currentToken ->
                    http.send("POST", "/api/v1/household/invitations", gate,
                        body = JSONObject().put("intended_login", intendedLogin), accessToken = currentToken)
                }
                if (response.status != 201) throw AuthFailure(AuthCode.ACCESS_DENIED)
                val created = NativeInvitationReply.read(response.body)
                try { gate.check() } catch (failure: AuthFailure) { created.discard(); throw failure }
                invitation = created
                AuthOutcome.success(mapOf("status" to "created"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            callback(outcome, invitation)
        }
    }

    fun logout(gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) {
        executor.execute {
            val outcome = try {
                val token = if (available && gate.isActive()) {
                    try { authorize(gate, AppRequestKind.LOGOUT); access(gate) } catch (_: AuthFailure) { null }
                } else null
                val revoked = NativeLogout.run(token, gate::isActive, {
                    http.send("POST", "/api/v1/auth/native/logout", gate, body = JSONObject(), accessToken = it).status == 204
                }, ::clearLocal)
                AuthOutcome.success(mapOf("status" to "signedOut", "serverRevoked" to revoked))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.AUTH_UNAVAILABLE) }
            callback(outcome)
        }
    }

    fun request(
        method: String, path: String, ifMatch: String?,
        gate: ForegroundRequest, callback: (AuthOutcome) -> Unit,
    ) = execute(gate, callback) {
        if (!AuthPolicy.requestAllowed(method, path, ifMatch)) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val response = withAccessRetry(
            gate = gate,
            isUnauthorized = { it.status == 401 },
            onConfirmedUnauthorized = { clearLocal() },
        ) { currentToken ->
            http.send(method, path, gate, accessToken = currentToken, ifMatch = ifMatch)
        }
        val safeBody = if (response.status in 200..299) {
            AuthPolicy.metadataBody(method, path, response.status, response.body)
        } else {
            AuthPolicy.safeError(response.status, response.body, response.requestId)
                ?: throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        }
        AuthOutcome.success(mapOf("status" to response.status, "body" to safeBody))
    }

    private fun passkeyFailure(response: NativeHttpResponse, login: Boolean = false): Nothing {
        val code = ((response.body as? Map<*, *>)?.get("error") as? Map<*, *>)?.get("code") as? String
        if (response.status == 401 && !login) clearLocal()
        throw AuthFailure(when {
            response.status == 401 && !login -> AuthCode.SESSION_EXPIRED
            response.status == 409 && code == "VERSION_CONFLICT" -> AuthCode.VERSION_CONFLICT
            response.status == 403 && code == "PASSKEY_REQUIRED" -> AuthCode.PASSKEY_REQUIRED
            response.status == 403 && code == "REAUTHENTICATION_REQUIRED" -> AuthCode.REAUTHENTICATION_REQUIRED
            response.status == 403 -> AuthCode.ACCESS_DENIED
            response.status == 503 && code == "PASSKEYS_DISABLED" -> AuthCode.PASSKEYS_DISABLED
            else -> AuthCode.PASSKEY_FAILED
        })
    }

    fun beginPasskey(
        operation: PasskeyOperation, text: String, targetId: String?, ifMatch: String?,
        gate: ForegroundRequest, callback: (AuthOutcome, NativePasskeyCeremony?) -> Unit,
    ) {
        executor.execute {
            var ceremony: NativePasskeyCeremony? = null
            val outcome = try {
                authorize(gate, if (operation == PasskeyOperation.LOGIN) AppRequestKind.LOGIN else AppRequestKind.PROTECTED)
                requireAvailable(); gate.check()
                val configuration = PasskeyConfiguration.read(app) ?: throw AuthFailure(AuthCode.PASSKEYS_DISABLED)
                var target = targetId
                if (operation == PasskeyOperation.DEVICE_REVOKE && !PasskeyPolicy.target(target, ifMatch)) {
                    throw AuthFailure(AuthCode.INVALID_REQUEST)
                }
                if (operation in setOf(PasskeyOperation.LOGIN, PasskeyOperation.INVITE) &&
                    !Regex("[A-Za-z][A-Za-z0-9_.-]{2,63}").matches(text)) throw AuthFailure(AuthCode.INVALID_REQUEST)
                if (operation == PasskeyOperation.REGISTER && (text.isBlank() || text.codePointCount(0, text.length) > 80)) {
                    throw AuthFailure(AuthCode.INVALID_REQUEST)
                }
                if (operation == PasskeyOperation.INVITE) {
                    val me = withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
                        http.send("GET", "/api/v1/me", gate, accessToken = tok)
                    }
                    if (me.status != 200) passkeyFailure(me)
                    val member = AuthPolicy.metadataBody("GET", "/api/v1/me", 200, me.body) as Map<*, *>
                    if (member["role"] != "owner") throw AuthFailure(AuthCode.ACCESS_DENIED)
                    target = member["household_id"] as String
                }
                val path = when (operation) {
                    PasskeyOperation.LOGIN -> "/api/v1/auth/native/passkeys/options"
                    PasskeyOperation.REGISTER -> "/api/v1/auth/passkeys/register/options"
                    else -> "/api/v1/auth/step-up/options"
                }
                val payload = when (operation) {
                    PasskeyOperation.LOGIN -> JSONObject().put("login_name", text).put("device_label", "Android")
                    PasskeyOperation.REGISTER -> JSONObject().put("label", text)
                    else -> JSONObject().put("purpose", when (operation) {
                        PasskeyOperation.INVITE -> "household.invite"
                        else -> "device.revoke"
                    }).put("target_id", target)
                }
                val response = if (operation == PasskeyOperation.LOGIN) {
                    http.send("POST", path, gate, body = payload, accessToken = null)
                } else {
                    withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
                        http.send("POST", path, gate, body = payload, accessToken = tok)
                    }
                }
                if (response.status != 200) passkeyFailure(response, operation == PasskeyOperation.LOGIN)
                val keys = setOf("challenge_id", "public_key", "expires_at") +
                    if (operation == PasskeyOperation.LOGIN) setOf("device_binding") else emptySet()
                val record = NativeResponseShape.fields(response.body, keys) { throw AuthFailure(AuthCode.PASSKEY_FAILED) }
                val id = record["challenge_id"] as? String ?: throw AuthFailure(AuthCode.PASSKEY_FAILED)
                if (!PasskeyPolicy.uuid.matches(id)) throw AuthFailure(AuthCode.PASSKEY_FAILED)
                val options = PasskeyPolicy.options(record["public_key"], operation == PasskeyOperation.REGISTER, configuration.rpId)
                val expiry = record["expires_at"] as? String ?: throw AuthFailure(AuthCode.PASSKEY_FAILED)
                val remaining = PasskeyPolicy.remaining(expiry, Instant.now(), 300_000)
                if (remaining == 0L) throw AuthFailure(AuthCode.PASSKEY_FAILED)
                val binding = if (operation == PasskeyOperation.LOGIN) {
                    PasskeyPolicy.encoded(record["device_binding"], 32, 128).toCharArray()
                } else null
                gate.check()
                ceremony = NativePasskeyCeremony(operation, id, options["challenge"] as String,
                    JSONObject(options).toString().toCharArray(), binding, target, ifMatch,
                    if (operation == PasskeyOperation.INVITE) text else null,
                    SystemClock.elapsedRealtime() + remaining, configuration)
                AuthOutcome.success(mapOf("status" to "ready"))
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.PASSKEY_FAILED) }
            callback(outcome, ceremony)
        }
    }

    fun finishPasskey(
        ceremony: NativePasskeyCeremony, credentialJson: CharArray, gate: ForegroundRequest,
        callback: (AuthOutcome, NativeInvitation?) -> Unit,
    ) {
        executor.execute {
            var invitation: NativeInvitation? = null
            var payload: JSONObject? = null
            var grant: CharArray? = null
            val outcome = try {
                authorize(gate, if (ceremony.operation == PasskeyOperation.LOGIN) AppRequestKind.LOGIN else AppRequestKind.PROTECTED)
                requireAvailable(); gate.check()
                if (!ceremony.claim(SystemClock.elapsedRealtime()) || credentialJson.size !in 1..100_000) {
                    throw AuthFailure(AuthCode.PASSKEY_FAILED)
                }
                val configuration = PasskeyConfiguration.read(app) ?: throw AuthFailure(AuthCode.PASSKEYS_DISABLED)
                if (configuration.rpId != ceremony.configuration.rpId || configuration.androidOrigin != ceremony.configuration.androidOrigin) {
                    throw AuthFailure(AuthCode.PASSKEYS_DISABLED)
                }
                val tokener = JSONTokener(String(credentialJson))
                val json = tokener.nextValue() as? JSONObject ?: throw AuthFailure(AuthCode.PASSKEY_FAILED)
                if (tokener.nextClean() != 0.toChar()) throw AuthFailure(AuthCode.PASSKEY_FAILED)
                credentialJson.fill('\u0000')
                val registration = ceremony.operation == PasskeyOperation.REGISTER
                val credential = PasskeyPolicy.credential(http.jsonValue(json), registration)
                val responseData = credential["response"] as Map<*, *>
                val clientDataBytes = Base64.getUrlDecoder().decode(responseData["clientDataJSON"] as String)
                val clientData = try { http.jsonValue(JSONObject(clientDataBytes.toString(Charsets.UTF_8))) }
                finally { clientDataBytes.fill(0) }
                if (!PasskeyPolicy.clientData(clientData, registration, ceremony.challenge, configuration.androidOrigin)) {
                    throw AuthFailure(AuthCode.PASSKEY_FAILED)
                }
                payload = JSONObject().put("challenge_id", ceremony.challengeId).put("credential", json)
                val operation = ceremony.operation
                val path = when (operation) {
                    PasskeyOperation.LOGIN -> "/api/v1/auth/native/passkeys/verify"
                    PasskeyOperation.REGISTER -> "/api/v1/auth/passkeys/register/verify"
                    else -> "/api/v1/auth/step-up/verify"
                }
                if (operation == PasskeyOperation.LOGIN) {
                    payload.put("device_binding", String(ceremony.binding ?: throw AuthFailure(AuthCode.PASSKEY_FAILED)))
                }
                val install = if (operation != PasskeyOperation.LOGIN) null
                else try { NativeInstallDevice.claim(installDevices) } catch (_: Exception) { null }
                install?.let { payload.put("install", JSONObject(it)) }
                val response = if (operation == PasskeyOperation.LOGIN) {
                    http.send("POST", path, gate, body = payload, accessToken = null)
                } else {
                    withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
                        http.send("POST", path, gate, body = payload, accessToken = tok)
                    }
                }
                val expected = if (registration) 201 else 200
                if (response.status != expected) passkeyFailure(response, operation == PasskeyOperation.LOGIN)
                gate.check()
                when (operation) {
                    PasskeyOperation.LOGIN -> {
                        acceptTokens(response.body, gate)
                        keepInstallDevice(install, response.body)
                        appLock.finishServerAuthentication(gate)
                        AuthOutcome.success(mapOf("status" to "authenticated"))
                    }
                    PasskeyOperation.REGISTER -> {
                        AuthPolicy.passkey(response.body)
                        AuthOutcome.success(mapOf("status" to "registered"))
                    }
                    else -> {
                        val purpose = if (operation == PasskeyOperation.INVITE) "household.invite" else "device.revoke"
                        grant = PasskeyPolicy.grant(response.body, purpose, ceremony.targetId, Instant.now()).toCharArray()
                        gate.check()
                        if (operation == PasskeyOperation.DEVICE_REVOKE) {
                            val removed = withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
                                http.send("DELETE", "/api/v1/devices/${ceremony.targetId}", gate,
                                    accessToken = tok, ifMatch = ceremony.ifMatch, stepUpToken = String(grant!!))
                            }
                            if (removed.status != 204) passkeyFailure(removed)
                            AuthOutcome.success(mapOf("status" to "revoked"))
                        } else {
                            val created = withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
                                http.send("POST", "/api/v1/household/invitations", gate,
                                    body = JSONObject().put("intended_login", ceremony.intendedLogin),
                                    accessToken = tok, stepUpToken = String(grant!!))
                            }
                            if (created.status != 201) passkeyFailure(created)
                            invitation = NativeInvitationReply.read(created.body, Instant.now())
                            AuthOutcome.success(mapOf("status" to "created"))
                        }
                    }
                }
            } catch (failure: AuthFailure) { AuthOutcome.failure(failure.code) }
            catch (_: Exception) { AuthOutcome.failure(AuthCode.PASSKEY_FAILED) }
            finally {
                payload?.remove("credential")
                payload?.remove("device_binding")
                payload?.remove("install")
                credentialJson.fill('\u0000')
                grant?.fill('\u0000')
                ceremony.discard()
            }
            callback(outcome, invitation)
        }
    }

    fun revokePasskey(id: String, ifMatch: String, gate: ForegroundRequest, callback: (AuthOutcome) -> Unit) = execute(gate, callback) {
        if (!PasskeyPolicy.target(id, ifMatch)) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val response = withAccessRetry(gate = gate, isUnauthorized = { it.status == 401 }) { tok ->
            http.send("DELETE", "/api/v1/auth/passkeys/$id", gate, accessToken = tok, ifMatch = ifMatch)
        }
        if (response.status != 204) passkeyFailure(response)
        AuthOutcome.success(mapOf("status" to "revoked"))
    }
}
