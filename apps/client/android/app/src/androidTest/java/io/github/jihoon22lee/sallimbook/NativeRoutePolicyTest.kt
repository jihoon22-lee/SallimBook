package io.github.jihoon22lee.sallimbook

import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.jihoon22lee.sallimbook.auth.ApiBoundaryPolicy
import io.github.jihoon22lee.sallimbook.auth.AuthCode
import io.github.jihoon22lee.sallimbook.auth.AuthFailure
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Android uses ICU regex, which rejects unescaped literal braces or syntax quirks
 * that the host JVM regex engine may accept. Exercise ApiBoundaryPolicy on-device.
 */
@RunWith(AndroidJUnit4::class)
class NativeRoutePolicyTest {
    private val id = "00000000-0000-4000-8000-000000000010"

    @Test
    fun allV2DomainRoutesValidateOnAndroid() {
        val paths = listOf(
            "/api/v1/overview?month=2026-10",
            "/api/v1/household-trends?to=2026-10&months=12",
            "/api/v1/assets?status=active&limit=200",
            "/api/v1/accounts?status=active&limit=100",
            "/api/v1/expense-plans/calendar?month=2026-10",
            "/api/v1/income?month=2026-10&limit=100",
            "/api/v1/insurance/cases?limit=100",
            "/api/v1/insurance/cases/$id/summary",
            "/api/v1/homecare/status?limit=100",
            "/api/v1/documents/$id/download",
            "/api/v1/exports",
        )
        for (path in paths) {
            assertEquals(path, ApiBoundaryPolicy.validatePath(path))
        }
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/documents/$id/content"))
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/documents/$id/download"))
        assertTrue(ApiBoundaryPolicy.isBinaryPath("/api/v1/exports"))
        assertFalse(ApiBoundaryPolicy.isBinaryPath("/api/v1/overview?month=2026-10"))
    }

    @Test
    fun dangerousPathsAndRefreshTokenRouteAreRejectedOnAndroid() {
        val invalidPaths = listOf(
            "https://synthetic.invalid/api/v1/me",
            "//synthetic.invalid/api/v1/me",
            "/api/v1/assets/../secrets",
            "/api/v1/assets#fragment",
            "/api/v1/assets\\evil",
            "/api/v2/me",
        )
        for (bad in invalidPaths) {
            try {
                ApiBoundaryPolicy.validatePath(bad)
                fail("Accepted invalid path: $bad")
            } catch (failure: AuthFailure) {
                assertEquals(AuthCode.INVALID_REQUEST, failure.code)
            }
        }
        try {
            ApiBoundaryPolicy.validatePath("/api/v1/auth/native/refresh")
            fail("Accepted forbidden refresh path")
        } catch (failure: AuthFailure) {
            assertEquals(AuthCode.ACCESS_DENIED, failure.code)
        }
    }

    @Test
    fun requestHeadersAndBinaryLimitAreEnforcedOnAndroid() {
        val sanitized = ApiBoundaryPolicy.sanitizeRequestHeaders(
            mapOf(
                "Authorization" to "Bearer evil",
                "Cookie" to "session=evil",
                "If-Match" to "\"2\"",
                "X-SallimBook-People" to "1",
            ),
        )
        assertEquals(mapOf("If-Match" to "\"2\"", "X-SallimBook-People" to "1"), sanitized)
        assertEquals(64 * 1024 * 1024, ApiBoundaryPolicy.MAX_BINARY_BYTES)
    }
}
