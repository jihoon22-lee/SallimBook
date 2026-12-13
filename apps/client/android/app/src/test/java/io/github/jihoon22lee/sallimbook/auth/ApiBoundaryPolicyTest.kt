package io.github.jihoon22lee.sallimbook.auth

import okhttp3.Headers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ApiBoundaryPolicyTest {
    @Test
    fun acceptsValidMethodsAndApiPaths() {
        assertEquals("GET", ApiBoundaryPolicy.validateMethod("get"))
        assertEquals("PUT", ApiBoundaryPolicy.validateMethod("PUT"))
        assertEquals("/api/v1/household-overview?month=2026-04", ApiBoundaryPolicy.validatePath("/api/v1/household-overview?month=2026-04"))
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/documents/11111111-1111-1111-1111-111111111111/content"))
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/exports"))
        assertFalse(ApiBoundaryPolicy.isBinaryPath("/api/v1/assets"))
    }

    @Test
    fun rejectsTraversalAuthorityAndRefreshPaths() {
        val badPaths = listOf(
            "",
            "/assets",
            "//evil.example/api/v1/me",
            "https://evil.example/api/v1/me",
            "/api/v1/../admin",
            "/api/v1/./auth/native/refresh",
            "/api/v1/auth/native/%72efresh",
            "/api/v1/%2e%2e/admin",
            "/api/v1/assets/.",
            "/api/v1/assets@evil.example",
            "/api/v1/me#frag",
            "/api/v1/auth/native/refresh",
            "/api/v1/auth/native/login",
            "/api/v1/auth/native/setup",
            "/api/v1/auth/native/connect",
            "/api/v1/auth/native/passkeys/verify",
            "/api/v1/auth/native/reauthenticate",
            "/api/v1/auth/native/logout",
            "/api/v1/AUTH/NATIVE/LOGIN/",
        )
        for (path in badPaths) {
            try {
                ApiBoundaryPolicy.validatePath(path)
                fail("Expected rejection for $path")
            } catch (_: AuthFailure) {
                // expected
            }
        }
        // Query parameters may still carry percent-encoded UTF-8 search terms.
        assertEquals(
            "/api/v1/search?q=%EC%8B%A4%EC%86%90",
            ApiBoundaryPolicy.validatePath("/api/v1/search?q=%EC%8B%A4%EC%86%90"),
        )
    }

    @Test
    fun stripsUnsafeHeadersAndForwardsAllowedOnes() {
        val sanitized = ApiBoundaryPolicy.sanitizeRequestHeaders(
            mapOf(
                "Authorization" to "Bearer stolen",
                "Cookie" to "session=evil",
                "If-Match" to "\"3\"",
                "Idempotency-Key" to "key-123",
                "Content-Type" to "application/json",
                "X-SallimBook-People" to "1",
            ),
        )
        assertEquals(
            mapOf(
                "If-Match" to "\"3\"",
                "Idempotency-Key" to "key-123",
                "Content-Type" to "application/json",
                "X-SallimBook-People" to "1",
            ),
            sanitized,
        )

        val respHeaders = Headers.headersOf(
            "ETag", "\"4\"",
            "Set-Cookie", "secret=1",
            "X-Request-ID", "abc",
        )
        assertEquals(mapOf("etag" to "\"4\"", "x-request-id" to "abc"), ApiBoundaryPolicy.sanitizeResponseHeaders(respHeaders))
    }

    @Test
    fun appLockDefaultsOffAndRespectsConfigurableGracePeriod() {
        val off = AppLockPolicy()
        assertFalse(off.enabled)
        assertFalse(off.isLocked())
        off.resume(1_000L, deviceLocked = false)
        off.background(2_000L)
        assertFalse(off.expire(500_000L))
        assertFalse(off.isLocked())

        off.configure(enabled = true, graceMillis = 180_000L)
        val genBefore = off.generation
        off.configure(enabled = true, graceMillis = 300_000L)
        assertEquals(genBefore, off.generation) // changing graceMillis must not kill in-flight requests
        off.resume(10_000L, deviceLocked = false)
        off.background(20_000L)
        assertFalse(off.expire(100_000L)) // 80s < 300s
        assertTrue(off.expire(325_000L)) // 305s >= 300s
        assertTrue(off.isLocked())
    }

    @Test
    fun binarySizeLimitAccommodates50MiBDocumentsAndExports() {
        assertEquals(64 * 1024 * 1024, ApiBoundaryPolicy.MAX_BINARY_BYTES)
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/documents/11111111-1111-1111-1111-111111111111/download"))
    }
}
