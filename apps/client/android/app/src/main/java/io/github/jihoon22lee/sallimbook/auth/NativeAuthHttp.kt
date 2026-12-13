package io.github.jihoon22lee.sallimbook.auth

import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.StringReader
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class NativeHttpResponse(val status: Int, val body: Any?, val requestId: String?)

internal class RawHttpResponse(
    val status: Int,
    val headers: Map<String, String>,
    val bodyBytes: ByteArray,
    val contentType: String?,
)

internal class StreamDownloadResponse(
    val status: Int,
    val headers: Map<String, String>,
    val contentType: String?,
    val bytesWritten: Long,
)

/** 503 Retry-After follow-ups must not resend a rotating credential, even with retries off. */
internal class OneShotAuthBody(
    private val bytes: ByteArray,
    private val mediaType: String = "application/json; charset=utf-8",
    private val beforeWrite: () -> Unit = {},
) : RequestBody() {
    private val written = AtomicBoolean(false)
    override fun contentType() = mediaType.toMediaType()
    override fun contentLength() = bytes.size.toLong()
    override fun isOneShot() = true
    override fun writeTo(sink: BufferedSink) {
        if (!written.compareAndSet(false, true)) throw IOException("A native auth body cannot be replayed")
        beforeWrite()
        sink.write(bytes)
    }
}

/** A per-client policy, independent of Capacitor's process-global java.net cookie handler. */
internal fun accountHttpClient(timeoutSeconds: Long = 15): OkHttpClient = OkHttpClient.Builder()
    .cookieJar(CookieJar.NO_COOKIES)
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .authenticator(Authenticator.NONE)
    .proxyAuthenticator(Authenticator.NONE)
    .cache(null)
    .callTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .writeTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .build()

/** Default HTTPS certificate/hostname checks, no redirects, no cookies, no logging/retry. */
internal class NativeAuthHttp(
    private val origin: String,
    private val client: OkHttpClient = accountHttpClient(15),
    private val transferClient: OkHttpClient = client.newBuilder()
        .callTimeout(180, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(180, TimeUnit.SECONDS)
        .build(),
) {
    companion object { const val REFRESH_PATH = "/api/v1/auth/native/refresh" }

    fun refresh(token: String, gate: ForegroundRequest, consume: () -> Unit): NativeHttpResponse {
        gate.checkHttp("POST", REFRESH_PATH)
        if (AuthPolicy.apiOrigin(origin) == null) throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
        if (!Regex("[A-Za-z0-9_-]{32,128}").matches(token)) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val requestBytes = "{\"refresh_token\":\"$token\"}".toByteArray(Charsets.UTF_8)
        try {
            val request = Request.Builder()
                .url(origin + REFRESH_PATH)
                .post(OneShotAuthBody(requestBytes) { gate.checkHttp("POST", REFRESH_PATH); consume() })
                .header("Accept", "application/json")
                .header("X-SallimBook-Native", "1")
                .build()
            return client.newCall(request).execute().use { response ->
                val requestId = requestId(response)
                if (response.code != 200) NativeHttpResponse(response.code, null, requestId)
                else NativeHttpResponse(200, readStrictJson(response, 262_144), requestId)
            }
        } catch (failure: AuthFailure) {
            throw failure
        } catch (_: Exception) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } finally {
            requestBytes.fill(0)
        }
    }

    /** Generic authenticated API proxy transport for the React UI. */
    fun rawSend(
        method: String,
        path: String,
        requestHeaders: Map<String, String>,
        bodyBytes: ByteArray?,
        contentType: String?,
        accessToken: String?,
        gate: ForegroundRequest,
        maxResponseBytes: Int,
        longTimeout: Boolean = false,
    ): RawHttpResponse {
        gate.checkHttp(method, path)
        if (AuthPolicy.apiOrigin(origin) == null) throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
        val http = if (longTimeout) transferClient else client
        if (bodyBytes != null && method in setOf("GET", "HEAD")) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        try {
            val body = when {
                bodyBytes != null -> OneShotAuthBody(
                    bodyBytes,
                    contentType ?: "application/json; charset=utf-8",
                ) { gate.checkHttp(method, path) }
                method in setOf("POST", "PUT", "PATCH") -> OneShotAuthBody(
                    byteArrayOf(),
                    contentType ?: "application/json; charset=utf-8",
                ) { gate.checkHttp(method, path) }
                else -> null
            }
            val builder = Request.Builder()
                .url(origin + path)
                .method(method, body)
                .header("X-SallimBook-Native", "1")
            if ("Accept" !in requestHeaders) builder.header("Accept", "application/json")
            if (accessToken != null) builder.header("Authorization", "Bearer $accessToken")
            for ((k, v) in requestHeaders) {
                if (k.equals("Content-Type", ignoreCase = true)) continue
                builder.header(k, v)
            }
            val request = builder.build()
            gate.checkHttp(method, path)
            val call = http.newCall(request)
            gate.bindNetworkCancellation { call.cancel() }
            return call.execute().use { response ->
                val status = response.code
                if (status in 300..399) throw AuthFailure(AuthCode.ACCESS_DENIED)
                val out = ByteArrayOutputStream()
                if (status != 204 && status != 304) {
                    response.body.byteStream().use { stream ->
                        val buffer = ByteArray(8192)
                        while (true) {
                            val count = stream.read(buffer)
                            if (count < 0) break
                            if (out.size() + count > maxResponseBytes) {
                                throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
                            }
                            out.write(buffer, 0, count)
                        }
                    }
                }
                gate.checkHttp(method, path)
                RawHttpResponse(
                    status = status,
                    headers = ApiBoundaryPolicy.sanitizeResponseHeaders(response.headers),
                    bodyBytes = out.toByteArray(),
                    contentType = response.header("Content-Type"),
                )
            }
        } catch (failure: AuthFailure) {
            throw failure
        } catch (_: IOException) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } catch (_: Exception) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } finally {
            gate.releaseNetworkCancellation()
        }
    }

    /** Streaming download transport writing directly to an OutputStream without buffering in RAM. */
    fun rawStreamDownload(
        method: String,
        path: String,
        requestHeaders: Map<String, String>,
        bodyBytes: ByteArray?,
        contentType: String?,
        accessToken: String?,
        gate: ForegroundRequest,
        maxResponseBytes: Long,
        openSink: (status: Int, headers: Map<String, String>, contentType: String?) -> OutputStream?,
    ): StreamDownloadResponse {
        gate.checkHttp(method, path)
        if (AuthPolicy.apiOrigin(origin) == null) throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
        try {
            val body = when {
                bodyBytes != null -> OneShotAuthBody(
                    bodyBytes,
                    contentType ?: "application/json; charset=utf-8",
                ) { gate.checkHttp(method, path) }
                method in setOf("POST", "PUT", "PATCH") -> OneShotAuthBody(
                    byteArrayOf(),
                    contentType ?: "application/json; charset=utf-8",
                ) { gate.checkHttp(method, path) }
                else -> null
            }
            val builder = Request.Builder()
                .url(origin + path)
                .method(method, body)
                .header("X-SallimBook-Native", "1")
            if ("Accept" !in requestHeaders) builder.header("Accept", "*/*")
            if (accessToken != null) builder.header("Authorization", "Bearer $accessToken")
            for ((k, v) in requestHeaders) {
                if (k.equals("Content-Type", ignoreCase = true)) continue
                builder.header(k, v)
            }
            val request = builder.build()
            gate.checkHttp(method, path)
            val call = transferClient.newCall(request)
            gate.bindNetworkCancellation { call.cancel() }
            return call.execute().use { response ->
                val status = response.code
                if (status in 300..399) throw AuthFailure(AuthCode.ACCESS_DENIED)
                val headers = ApiBoundaryPolicy.sanitizeResponseHeaders(response.headers)
                val respContentType = response.header("Content-Type")
                var totalWritten = 0L
                if (status in 200..299 && status != 204) {
                    val sink = openSink(status, headers, respContentType)
                    if (sink != null) {
                        sink.use { out ->
                            response.body.byteStream().use { stream ->
                                val buffer = ByteArray(16 * 1024)
                                while (true) {
                                    val count = stream.read(buffer)
                                    if (count < 0) break
                                    totalWritten += count
                                    if (totalWritten > maxResponseBytes) {
                                        throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
                                    }
                                    out.write(buffer, 0, count)
                                }
                            }
                            out.flush()
                        }
                    }
                }
                gate.checkHttp(method, path)
                StreamDownloadResponse(
                    status = status,
                    headers = headers,
                    contentType = respContentType,
                    bytesWritten = totalWritten,
                )
            }
        } catch (failure: AuthFailure) {
            throw failure
        } catch (_: IOException) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } catch (_: Exception) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } finally {
            gate.releaseNetworkCancellation()
        }
    }

    /** Internal auth/onboarding/passkey JSON transport. */
    fun send(
        method: String,
        path: String,
        gate: ForegroundRequest,
        body: JSONObject? = null,
        accessToken: String? = null,
        ifMatch: String? = null,
        stepUpToken: String? = null,
        nativeOnboarding: Boolean = false,
    ): NativeHttpResponse {
        gate.checkHttp(method, path)
        if (AuthPolicy.apiOrigin(origin) == null) throw AuthFailure(AuthCode.AUTH_UNAVAILABLE)
        val internalAuthPath = path in setOf(
            "/api/v1/auth/native/login", "/api/v1/auth/native/logout", "/api/v1/auth/invitations/accept",
            "/api/v1/household/invitations",
            "/api/v1/auth/native/passkeys/options", "/api/v1/auth/native/passkeys/verify",
            "/api/v1/auth/passkeys/register/options", "/api/v1/auth/passkeys/register/verify",
            "/api/v1/auth/step-up/options", "/api/v1/auth/step-up/verify",
            "/api/v1/auth/native/reauthenticate",
            "/api/v1/auth/password", "/api/v1/devices/revoke-others",
        ) && method == "POST" && ifMatch == null
        val onboarding = nativeOnboarding &&
            NativeOnboardingPolicy.httpAllowed(method, path, body?.let { jsonValue(it) }, accessToken != null,
                ifMatch, stepUpToken, null)
        if (nativeOnboarding && !onboarding) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val internalRevoke = method == "DELETE" && PasskeyPolicy.revokePath(path) &&
            PasskeyPolicy.target(path.substringAfterLast('/'), ifMatch) && body == null
        if (!onboarding && !internalAuthPath && !internalRevoke &&
            (body != null || !AuthPolicy.requestAllowed(method, path, ifMatch))) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        if (stepUpToken != null && !PasskeyPolicy.stepUpHeaderAllowed(method, path, ifMatch, stepUpToken)) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        var requestBytes: ByteArray? = null
        try {
            requestBytes = if (onboarding && path == NativeOnboardingPolicy.CODE_PATH) byteArrayOf()
            else body?.toString()?.toByteArray(Charsets.UTF_8)
            val request = Request.Builder()
                .url(origin + path)
                .method(method, requestBytes?.let { OneShotAuthBody(it) { gate.checkHttp(method, path) } })
                .header("Accept", "application/json")
                .header("X-SallimBook-Native", "1")
                .apply {
                    if (accessToken != null) header("Authorization", "Bearer $accessToken")
                    if (ifMatch != null) header("If-Match", ifMatch)
                    if (stepUpToken != null) header("X-Step-Up-Token", stepUpToken)
                }.build()
            gate.checkHttp(method, path)
            val call = client.newCall(request)
            gate.bindNetworkCancellation { call.cancel() }
            return call.execute().use { response ->
                val status = response.code
                if (status in 300..399) throw AuthFailure(AuthCode.ACCESS_DENIED)
                val parsed = if (status == 204) null else readJson(response, 262_144)
                gate.checkHttp(method, path)
                NativeHttpResponse(status, parsed, requestId(response))
            }
        } catch (failure: AuthFailure) {
            throw failure
        } catch (_: IOException) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } catch (_: Exception) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } finally {
            gate.releaseNetworkCancellation()
            requestBytes?.fill(0)
        }
    }

    private fun requestId(response: Response): String? = response.header("X-Request-ID")?.takeIf {
        Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}").matches(it)
    }

    private fun readBody(response: Response, maximumBytes: Int): ByteArray {
        if (response.body.contentType()?.type != "application" ||
            response.body.contentType()?.subtype != "json") {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        }
        return response.body.byteStream().use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(4096)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                if (output.size() + count > maximumBytes) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
                output.write(buffer, 0, count)
            }
            buffer.fill(0)
            output.toByteArray()
        }
    }

    private fun readJson(response: Response, maximumBytes: Int): Any? {
        val bytes = readBody(response, maximumBytes)
        try {
            val tokener = JSONTokener(bytes.toString(Charsets.UTF_8))
            val value = tokener.nextValue()
            if (tokener.nextClean() != 0.toChar()) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
            return jsonValue(value)
        } finally { bytes.fill(0) }
    }

    private fun readStrictJson(response: Response, maximumBytes: Int): Any? {
        val bytes = readBody(response, maximumBytes)
        try {
            val reader = JsonReader(StringReader(bytes.toString(Charsets.UTF_8)))
            val parsed = parseStrict(reader, 0)
            if (reader.peek() != JsonToken.END_DOCUMENT) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
            return parsed
        } catch (failure: AuthFailure) {
            throw failure
        } catch (_: Exception) {
            throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        } finally { bytes.fill(0) }
    }

    private fun parseStrict(reader: JsonReader, depth: Int): Any? {
        if (depth > 16) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        return when (reader.peek()) {
            JsonToken.BEGIN_OBJECT -> {
                reader.beginObject()
                val map = linkedMapOf<String, Any?>()
                while (reader.hasNext()) {
                    val key = reader.nextName()
                    if (key in map) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
                    map[key] = parseStrict(reader, depth + 1)
                }
                reader.endObject()
                map
            }
            JsonToken.BEGIN_ARRAY -> {
                reader.beginArray()
                val list = mutableListOf<Any?>()
                while (reader.hasNext()) list.add(parseStrict(reader, depth + 1))
                reader.endArray()
                list
            }
            JsonToken.STRING -> reader.nextString()
            JsonToken.BOOLEAN -> reader.nextBoolean()
            JsonToken.NULL -> { reader.nextNull(); null }
            JsonToken.NUMBER -> {
                val raw = reader.nextString()
                if (!Regex("-?(0|[1-9][0-9]*)").matches(raw)) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
                raw.toIntOrNull() ?: raw.toLongOrNull() ?: throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
            }
            else -> throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        }
    }

    internal fun jsonValue(value: Any?, depth: Int = 0): Any? {
        if (depth > 16) throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        return when (value) {
            null, JSONObject.NULL -> null
            is JSONObject -> value.keys().asSequence().associateWith { jsonValue(value.get(it), depth + 1) }
            is JSONArray -> (0 until value.length()).map { jsonValue(value.get(it), depth + 1) }
            is String, is Boolean, is Int, is Long, is Double -> value
            else -> throw AuthFailure(AuthCode.NETWORK_UNAVAILABLE)
        }
    }
}
