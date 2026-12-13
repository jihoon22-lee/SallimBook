package io.github.jihoon22lee.sallimbook.reminders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
        assertNull(ReminderScheduler.sanitizeRoute("/homecare\nbad"))
        assertNull(ReminderScheduler.sanitizeRoute("/" + "a".repeat(161)))
    }

    @Test
    fun reminderNotificationUsesPrivateLockscreenVisibilityAndReturnsScheduledCount() {
        val source = java.io.File("src/main/java/io/github/jihoon22lee/sallimbook/reminders/ReminderScheduler.kt").readText()
        assertTrue(source.contains("NotificationCompat.VISIBILITY_PRIVATE"))
        assertTrue(source.contains("fun scheduleAll(context: Context, items: List<ReminderItem>): Int"))
    }
}
