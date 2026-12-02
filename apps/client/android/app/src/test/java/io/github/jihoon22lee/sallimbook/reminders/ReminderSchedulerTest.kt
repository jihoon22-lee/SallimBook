package io.github.jihoon22lee.sallimbook.reminders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReminderSchedulerTest {
    @Test
    fun sanitizesDeepLinkRoutesStrictly() {
        assertEquals("/homecare?tab=due", ReminderScheduler.sanitizeRoute("/homecare?tab=due"))
        assertEquals("/insurance", ReminderScheduler.sanitizeRoute("  /insurance  "))
        assertNull(ReminderScheduler.sanitizeRoute(null))
        assertNull(ReminderScheduler.sanitizeRoute(""))
        assertNull(ReminderScheduler.sanitizeRoute("https://evil.example/"))
        assertNull(ReminderScheduler.sanitizeRoute("//evil.example/homecare"))
        assertNull(ReminderScheduler.sanitizeRoute("/homecare\\bad"))
    }
}
