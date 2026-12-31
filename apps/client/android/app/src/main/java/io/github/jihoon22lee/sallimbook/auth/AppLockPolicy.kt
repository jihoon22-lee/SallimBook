package io.github.jihoon22lee.sallimbook.auth

/** Local screen authorization only. Optional biometric App Lock defaults to OFF in v2. */
internal enum class AppRequestKind { PROTECTED, LOGIN, INVITATION, REAUTHENTICATE, LOGOUT, SETUP_STATUS, ONBOARDING }
internal data class AppLockTicket(val generation: Long, val kind: AppRequestKind)

/** Installed by Application, never by a bridge call. Tests can exercise policies without Android. */
internal object AppLockRequests {
    @Volatile var register: ((ForegroundRequest) -> Unit)? = null
}

internal class AppLockPolicy(
    initialEnabled: Boolean = false,
    initialGraceMillis: Long = MIN_GRACE_MILLIS,
) {
    companion object {
        const val MIN_GRACE_MILLIS = 60_000L
        const val MAX_GRACE_MILLIS = 3_600_000L
    }

    var enabled: Boolean = initialEnabled; private set
    var graceMillis: Long = initialGraceMillis.coerceIn(MIN_GRACE_MILLIS, MAX_GRACE_MILLIS); private set
    var locked: Boolean = initialEnabled; private set
    var generation = 0L; private set
    private var backgroundAt: Long? = null
    private var foreground = false

    @Synchronized fun configure(enabled: Boolean, graceMillis: Long): Boolean {
        if (this.enabled && this.locked) return false
        val wasEnabled = this.enabled
        this.enabled = enabled
        this.graceMillis = graceMillis.coerceIn(MIN_GRACE_MILLIS, MAX_GRACE_MILLIS)
        if (!enabled) {
            locked = false
            backgroundAt = null
            if (wasEnabled) generation++
        }
        return true
    }

    /**
     * The chosen grace holds even when the device itself was locked in between. An app can be resumed
     * behind the device's lock screen, where nothing is visible yet, so the time keeps running there.
     */
    @Synchronized fun resume(now: Long, deviceLocked: Boolean) {
        expire(now)
        if (deviceLocked) background(now) else backgroundAt = null
        foreground = true
    }

    @Synchronized fun pause() { foreground = false }
    @Synchronized fun background(now: Long) {
        if (enabled && backgroundAt == null) backgroundAt = now
    }

    private fun graceOver(now: Long): Boolean {
        val away = backgroundAt ?: return false
        return now < away || now - away >= graceMillis
    }

    @Synchronized fun expire(now: Long): Boolean {
        if (!enabled || locked || !graceOver(now)) return false
        lock()
        return true
    }

    /** Time left until the lock, or null when nothing is counting down. */
    @Synchronized fun remaining(now: Long): Long? {
        val away = backgroundAt ?: return null
        return if (!enabled || locked) null else (graceMillis - (now - away)).coerceAtLeast(0L)
    }

    @Synchronized fun lock() {
        if (!enabled) return
        locked = true
        generation++
    }

    @Synchronized fun ticket(kind: AppRequestKind): AppLockTicket = AppLockTicket(generation, kind)
    @Synchronized fun allowed(ticket: AppLockTicket): Boolean =
        foreground && ticket.generation == generation && (!locked || ticket.kind != AppRequestKind.PROTECTED)

    @Synchronized fun unlock(ticket: AppLockTicket): Boolean {
        if (ticket.kind !in setOf(AppRequestKind.LOGIN, AppRequestKind.REAUTHENTICATE, AppRequestKind.ONBOARDING) || !allowed(ticket)) {
            return false
        }
        locked = false
        return true
    }

    @Synchronized fun isLocked(): Boolean = enabled && locked

    /** Locked as soon as the grace is over, even while the timer that would say so has yet to run. */
    @Synchronized fun isLocked(now: Long): Boolean = enabled && (locked || graceOver(now))

    /** Cancellation and the final unlock decision share the request's monitor. */
    fun unlockAfterServerProof(gate: ForegroundRequest, deviceUnlocked: () -> Boolean): Boolean = gate.whileActive {
        if (!enabled) return@whileActive true
        val ticket = gate.appLockTicket()
        ticket != null && deviceUnlocked() && unlock(ticket)
    }

    fun httpAllowed(ticket: AppLockTicket, method: String, path: String): Boolean {
        if (!allowed(ticket)) return false
        if (ticket.kind == AppRequestKind.PROTECTED) return true
        if (ticket.kind == AppRequestKind.SETUP_STATUS) {
            return method == "GET" && path == NativeOnboardingPolicy.STATUS_PATH
        }
        if (ticket.kind == AppRequestKind.ONBOARDING) {
            return method == "POST" && path in setOf(NativeOnboardingPolicy.SETUP_PATH, NativeOnboardingPolicy.CONNECT_PATH) ||
                method == "GET" && path == "/api/v1/me"
        }
        if (method != "POST") return false
        val names = when (ticket.kind) {
            AppRequestKind.LOGIN -> setOf("/api/v1/auth/native/login", "/api/v1/auth/native/passkeys/options", "/api/v1/auth/native/passkeys/verify")
            AppRequestKind.INVITATION -> setOf("/api/v1/auth/invitations/accept")
            AppRequestKind.REAUTHENTICATE -> setOf("/api/v1/auth/native/refresh", "/api/v1/auth/native/reauthenticate")
            AppRequestKind.LOGOUT -> setOf("/api/v1/auth/native/refresh", "/api/v1/auth/native/logout")
            else -> emptySet()
        }
        return path in names
    }
}
