package io.github.jihoon22lee.sallimbook.auth

import java.net.URI

/**
 * Single security boundary for the generic parallel Android `apiRequest` proxy.
 *
 * - Enforces pinned HTTPS `BuildConfig.SALLIMBOOK_API_ORIGIN`
 * - Restricts paths to `/api/v1/...` without traversal, authority injection, or refresh-token access
 * - Whitelists safe request/response headers (tokens and cookies stay exclusively in native code)
 * - Bounds JSON vs binary upload/download payload sizes
 */
internal object ApiBoundaryPolicy {
    const val MAX_JSON_REQUEST_BYTES = 2 * 1024 * 1024
    const val MAX_JSON_RESPONSE_BYTES = 10 * 1024 * 1024
    const val MAX_BINARY_BYTES = 64 * 1024 * 1024

    private val ALLOWED_METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE")
    private val ALLOWED_REQUEST_HEADERS = mapOf(
        "content-type" to "Content-Type",
        "accept" to "Accept",
        "if-match" to "If-Match",
        "idempotency-key" to "Idempotency-Key",
        "x-step-up-token" to "X-Step-Up-Token",
        "x-sallimbook-people" to "X-SallimBook-People",
    )
    private val ALLOWED_RESPONSE_HEADERS = setOf(
        "etag",
        "location",
        "content-type",
        "content-disposition",
        "x-request-id",
        "x-export-id",
        "x-export-sha256",
        "cache-control",
    )

    private const val FORBIDDEN_NATIVE_AUTH_PREFIX = "/api/v1/auth/native"

    private val BINARY_PATH_PATTERNS = listOf(
        Regex("^/api/v1/documents/[0-9a-fA-F-]+/(content|download)$"),
        Regex("^/api/v1/exports(/.*)?$"),
    )

    fun validateMethod(method: String?): String {
        val upper = method?.uppercase()?.trim() ?: throw AuthFailure(AuthCode.INVALID_REQUEST)
        if (upper !in ALLOWED_METHODS) throw AuthFailure(AuthCode.INVALID_REQUEST)
        return upper
    }

    fun validatePath(path: String?): String {
        if (path == null || path.length !in 8..2048) throw AuthFailure(AuthCode.INVALID_REQUEST)
        if (path.any { it.code < 32 || it.code == 127 || it == '\\' || it == '#' }) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        if (!path.startsWith("/api/v1/") || path.startsWith("//")) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        val uri = try { URI(path) } catch (_: Exception) { throw AuthFailure(AuthCode.INVALID_REQUEST) }
        if (uri.isAbsolute || uri.rawAuthority != null || uri.rawFragment != null || uri.rawUserInfo != null) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        val rawPath = uri.rawPath ?: throw AuthFailure(AuthCode.INVALID_REQUEST)
        if (
            !rawPath.startsWith("/api/v1/") ||
            rawPath.contains("..") ||
            rawPath.contains("/./") ||
            rawPath.endsWith("/.") ||
            rawPath.contains("//") ||
            rawPath.contains("@") ||
            rawPath.contains("%")
        ) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        val normalized = uri.normalize().rawPath ?: throw AuthFailure(AuthCode.INVALID_REQUEST)
        if (normalized != rawPath) {
            throw AuthFailure(AuthCode.INVALID_REQUEST)
        }
        val lowerTrimmed = normalized.lowercase().trimEnd('/')
        if (
            lowerTrimmed == FORBIDDEN_NATIVE_AUTH_PREFIX ||
            lowerTrimmed.startsWith("$FORBIDDEN_NATIVE_AUTH_PREFIX/")
        ) {
            throw AuthFailure(AuthCode.ACCESS_DENIED)
        }
        return path
    }

    fun isBinaryPath(path: String): Boolean {
        val rawPath = path.substringBefore('?')
        return BINARY_PATH_PATTERNS.any { it.matches(rawPath) }
    }

    fun sanitizeRequestHeaders(raw: Map<String, Any?>?): Map<String, String> {
        if (raw == null || raw.isEmpty()) return emptyMap()
        if (raw.size > 16) throw AuthFailure(AuthCode.INVALID_REQUEST)
        val result = linkedMapOf<String, String>()
        for ((k, v) in raw) {
            val canonical = ALLOWED_REQUEST_HEADERS[k.lowercase().trim()] ?: continue
            val value = v as? String ?: throw AuthFailure(AuthCode.INVALID_REQUEST)
            if (value.length > 512 || value.any { it == '\r' || it == '\n' || it.code < 32 }) {
                throw AuthFailure(AuthCode.INVALID_REQUEST)
            }
            result[canonical] = value
        }
        return result
    }

    fun sanitizeResponseHeaders(headers: okhttp3.Headers): Map<String, String> {
        val result = linkedMapOf<String, String>()
        for (i in 0 until headers.size) {
            val name = headers.name(i)
            val lower = name.lowercase()
            if (lower in ALLOWED_RESPONSE_HEADERS) {
                result[lower] = headers.value(i)
            }
        }
        return result
    }
}
