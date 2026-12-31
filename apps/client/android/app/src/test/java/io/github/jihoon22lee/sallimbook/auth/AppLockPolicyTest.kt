package io.github.jihoon22lee.sallimbook.auth

import org.junit.Assert.*
import org.junit.Test

class AppLockPolicyTest {
    private fun enabledPolicy(graceMillis: Long = 60_000L): AppLockPolicy =
        AppLockPolicy(initialEnabled = true, initialGraceMillis = graceMillis)

    private fun unlocked(graceMillis: Long = 60_000L): AppLockPolicy = enabledPolicy(graceMillis).also {
        it.resume(0, false)
        assertTrue(it.unlock(it.ticket(AppRequestKind.REAUTHENTICATE)))
    }
    private fun denied(action: () -> Unit) {
        try { action(); fail("A locked request was accepted") }
        catch (failure: AuthFailure) { assertEquals(AuthCode.APP_LOCKED, failure.code) }
    }
    @Test fun appLockDefaultsToOffAndSupportsGracePeriodConfiguration() {
        val policy = AppLockPolicy().also { it.resume(0, false) }
        assertFalse(policy.enabled)
        assertFalse(policy.isLocked())
        assertTrue(policy.allowed(policy.ticket(AppRequestKind.PROTECTED)))
        policy.configure(enabled = true, graceMillis = 180_000L)
        assertTrue(policy.enabled)
        assertEquals(180_000L, policy.graceMillis)
        policy.pause(); policy.background(1_000L)
        policy.resume(180_999L, false)
        assertFalse(policy.isLocked())
        policy.pause(); policy.background(1_000L)
        policy.resume(181_000L, false)
        assertTrue(policy.isLocked())
    }
    @Test fun coldStartAndNewProcessNeverRestoreUnlockedStateWhenEnabled() {
        val old = unlocked()
        val restarted = enabledPolicy().also { it.resume(10, false) }
        assertFalse(old.isLocked()); assertTrue(restarted.isLocked())
        assertFalse(restarted.allowed(restarted.ticket(AppRequestKind.PROTECTED)))
    }
    @Test fun backgroundBoundaryIsExactlyTheChosenGrace() {
        for (grace in listOf(60_000L, 180_000L, 300_000L, 900_000L, 1_800_000L, 3_600_000L)) {
            for (duration in listOf(grace - 1, grace, grace + 1)) {
                val policy = unlocked(grace)
                policy.pause(); policy.background(100)
                assertEquals(duration >= grace, policy.isLocked(100 + duration))
                policy.resume(100 + duration, false)
                assertEquals(duration >= grace, policy.isLocked())
            }
        }
    }
    @Test fun graceStaysBetweenOneMinuteAndOneHour() {
        for ((asked, kept) in listOf(0L to 60_000L, 900_000L to 900_000L, 86_400_000L to 3_600_000L)) {
            assertEquals(kept, enabledPolicy(asked).graceMillis)
            val policy = AppLockPolicy()
            assertTrue(policy.configure(enabled = true, graceMillis = asked))
            assertEquals(kept, policy.graceMillis)
        }
    }
    @Test fun lockingTheDeviceNeitherShortensNorExtendsTheGrace() {
        val back = unlocked(900_000L)
        val ticket = back.ticket(AppRequestKind.PROTECTED)
        back.pause(); back.background(1_000L)
        back.resume(600_000L, false)
        assertFalse(back.isLocked()); assertTrue(back.allowed(ticket))
        assertNull(back.remaining(600_000L))

        // Resumed behind the device's lock screen: the time since leaving keeps counting.
        val behind = unlocked(900_000L)
        behind.pause(); behind.background(1_000L)
        behind.resume(600_000L, true)
        assertFalse(behind.isLocked())
        assertEquals(301_000L, behind.remaining(600_000L))
        behind.resume(900_999L, false)
        assertFalse(behind.isLocked())

        val late = unlocked(900_000L)
        late.pause(); late.background(1_000L)
        late.resume(600_000L, true)
        late.resume(901_000L, false)
        assertTrue(late.isLocked())
    }
    @Test fun aFirstResumeBehindTheDeviceLockStartsTheCountdown() {
        val policy = unlocked()
        policy.resume(5_000L, true)
        assertEquals(60_000L, policy.remaining(5_000L))
        assertTrue(policy.expire(65_000L)); assertTrue(policy.isLocked())
        assertNull(policy.remaining(65_000L))
    }
    @Test fun theClockLocksEvenWhenTheTimerSleptThroughTheGrace() {
        val policy = unlocked()
        policy.pause(); policy.background(1_000L)
        assertFalse(policy.isLocked(60_999L)); assertTrue(policy.isLocked(61_000L))
        // Only asked, not yet locked: coming back is what ends the old tickets.
        assertFalse(policy.isLocked())
        policy.resume(61_000L, false)
        assertTrue(policy.isLocked())
    }
    @Test fun wallClockIsNotUsedAndInvalidMonotonicOrderFailsClosed() {
        val policy = unlocked()
        policy.pause(); policy.background(100); policy.resume(99, false)
        assertTrue(policy.isLocked())
    }
    @Test fun InternalActivityPauseWithoutExternalStopDoesNotStartBackgroundTimeout() {
        val policy = unlocked()
        policy.pause(); policy.resume(100_000, false)
        assertFalse(policy.isLocked())
    }
    @Test fun expiryAndManualLockInvalidateEveryOldAttempt() {
        for (expired in listOf(false, true)) {
            val policy = unlocked()
            val old = policy.ticket(AppRequestKind.REAUTHENTICATE)
            if (expired) { policy.background(1); policy.resume(60_001, true) } else policy.lock()
            assertFalse(policy.unlock(old)); assertTrue(policy.isLocked())
        }
    }
    @Test fun elapsedBackgroundTimerLocksBeforeActivityReturns() {
        val policy = unlocked()
        policy.pause(); policy.background(20)
        assertFalse(policy.expire(60_019)); assertTrue(policy.expire(60_020))
        assertTrue(policy.isLocked())
    }
    @Test fun backgroundCannotConsumeServerOrOsAuthentication() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        val ticket = policy.ticket(AppRequestKind.REAUTHENTICATE)
        policy.pause()
        assertFalse(policy.unlock(ticket))
        assertFalse(policy.allowed(ticket))
    }
    @Test fun recoveryGrantsCannotFetchMetadataOrRevealNumbers() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        for (kind in AppRequestKind.entries) {
            val ticket = policy.ticket(kind)
            assertEquals(kind == AppRequestKind.ONBOARDING, policy.httpAllowed(ticket, "GET", "/api/v1/me"))
            assertFalse(policy.httpAllowed(ticket, "GET", "/api/v1/assets"))
            assertFalse(policy.httpAllowed(ticket, "POST", "/api/v1/accounts/00000000-0000-4000-8000-000000000001/reveal"))
        }
        assertTrue(policy.httpAllowed(policy.ticket(AppRequestKind.REAUTHENTICATE), "POST", "/api/v1/auth/native/refresh"))
        assertTrue(policy.httpAllowed(policy.ticket(AppRequestKind.REAUTHENTICATE), "POST", "/api/v1/auth/native/reauthenticate"))
        assertFalse(policy.httpAllowed(policy.ticket(AppRequestKind.REAUTHENTICATE), "POST", "/api/v1/auth/native/login"))
        assertTrue(policy.httpAllowed(policy.ticket(AppRequestKind.LOGIN), "POST", "/api/v1/auth/native/login"))
        assertFalse(policy.httpAllowed(policy.ticket(AppRequestKind.LOGIN), "POST", "/api/v1/auth/native/refresh"))
    }
    @Test fun invitationLogoutAndProtectedTicketsNeverUnlock() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        for (kind in listOf(AppRequestKind.INVITATION, AppRequestKind.LOGOUT, AppRequestKind.PROTECTED, AppRequestKind.SETUP_STATUS))
            assertFalse(policy.unlock(policy.ticket(kind)))
    }
    @Test fun queuedRequestKeepsCreationGenerationAcrossLockAndUnlock() {
        val policy = unlocked()
        val gate = ForegroundRequest()
        gate.captureAppLock(policy, policy.ticket(AppRequestKind.PROTECTED)) { true }
        policy.lock(); policy.unlock(policy.ticket(AppRequestKind.REAUTHENTICATE))
        denied { gate.bindAppLock(policy, policy.ticket(AppRequestKind.PROTECTED)) { true } }
        denied { gate.check() }
    }
    @Test fun boundRequestCannotChangeItsRecoveryScope() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        val gate = ForegroundRequest()
        gate.bindAppLock(policy, policy.ticket(AppRequestKind.INVITATION)) { true }
        gate.checkHttp("POST", "/api/v1/auth/invitations/accept")
        denied { gate.bindAppLock(policy, policy.ticket(AppRequestKind.REAUTHENTICATE)) { true } }
        denied { gate.checkHttp("GET", "/api/v1/accounts") }
    }
    @Test fun transportRejectsUnboundAndDeviceLockedRequests() {
        denied { ForegroundRequest().checkHttp("GET", "/api/v1/me") }
        val policy = unlocked(); val gate = ForegroundRequest()
        gate.bindAppLock(policy, policy.ticket(AppRequestKind.PROTECTED)) { false }
        denied { gate.checkHttp("GET", "/api/v1/me") }
    }
    @Test fun replyPublicationRechecksGenerationEvenAfterAnEarlierSuccessfulCheck() {
        val policy = unlocked(); val gate = ForegroundRequest()
        gate.bindAppLock(policy, policy.ticket(AppRequestKind.PROTECTED)) { true }
        gate.checkHttp("GET", "/api/v1/accounts")
        policy.lock(); policy.unlock(policy.ticket(AppRequestKind.REAUTHENTICATE))
        denied { gate.whileActive { fail("Stale callback published metadata") } }
    }
    @Test fun cancelledServerProofCannotUnlockAfterAQuickPauseAndResume() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        val gate = ForegroundRequest()
        gate.bindAppLock(policy, policy.ticket(AppRequestKind.REAUTHENTICATE)) { true }
        gate.check() // HTTP succeeded; cancellation wins before final proof consumption.
        policy.pause(); gate.cancel(); policy.resume(10, false)
        try {
            policy.unlockAfterServerProof(gate) { true }
            fail("A cancelled server authentication unlocked the screen")
        } catch (failure: AuthFailure) { assertEquals(AuthCode.AUTH_CANCELLED, failure.code) }
        assertTrue(policy.isLocked())
    }
    @Test fun setupAvailabilityTicketCannotEnrollAuthenticateRefreshOrUnlock() {
        val policy = enabledPolicy().also { it.resume(0, false) }; val ticket = policy.ticket(AppRequestKind.SETUP_STATUS)
        assertTrue(policy.httpAllowed(ticket, "GET", NativeOnboardingPolicy.STATUS_PATH))
        for (path in listOf(NativeOnboardingPolicy.SETUP_PATH, NativeOnboardingPolicy.CONNECT_PATH,
            NativeOnboardingPolicy.CODE_PATH, "/api/v1/auth/native/login", "/api/v1/auth/native/refresh"))
            assertFalse(policy.httpAllowed(ticket, "POST", path))
        assertFalse(policy.unlock(ticket))
    }
    @Test fun onboardingTicketCanOnlyEnrollAndVerifyItsNewMeBeforeRealServerUnlock() {
        val policy = enabledPolicy().also { it.resume(0, false) }; val ticket = policy.ticket(AppRequestKind.ONBOARDING)
        assertTrue(policy.httpAllowed(ticket, "POST", NativeOnboardingPolicy.SETUP_PATH))
        assertTrue(policy.httpAllowed(ticket, "POST", NativeOnboardingPolicy.CONNECT_PATH))
        assertTrue(policy.httpAllowed(ticket, "GET", "/api/v1/me"))
        for (path in listOf(NativeOnboardingPolicy.CODE_PATH, "/api/v1/auth/native/refresh", "/api/v1/auth/native/login"))
            assertFalse(policy.httpAllowed(ticket, "POST", path))
        assertFalse(policy.httpAllowed(ticket, "GET", "/api/v1/household/members"))
        policy.pause(); assertFalse(policy.unlock(ticket))
    }

    @Test fun onlyUnlockedProtectedRequestsCanChangeThePasswordOrSignOutOthers() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        for (kind in AppRequestKind.entries.filter { it != AppRequestKind.PROTECTED }) {
            for (path in listOf("/api/v1/auth/password", "/api/v1/devices/revoke-others")) {
                assertFalse(policy.httpAllowed(policy.ticket(kind), "POST", path))
            }
        }
    }

    @Test fun lockedPolicyCannotBeDisabledOrReconfiguredWithoutUnlock() {
        val policy = enabledPolicy().also { it.resume(0, false) }
        assertTrue(policy.isLocked())
        val genBefore = policy.generation
        assertFalse(policy.configure(enabled = false, graceMillis = 60_000L))
        assertTrue(policy.enabled)
        assertTrue(policy.isLocked())
        assertEquals(genBefore, policy.generation)

        assertTrue(policy.unlock(policy.ticket(AppRequestKind.REAUTHENTICATE)))
        assertFalse(policy.isLocked())
        assertTrue(policy.configure(enabled = false, graceMillis = 60_000L))
        assertFalse(policy.enabled)
        assertFalse(policy.isLocked())
    }
}
