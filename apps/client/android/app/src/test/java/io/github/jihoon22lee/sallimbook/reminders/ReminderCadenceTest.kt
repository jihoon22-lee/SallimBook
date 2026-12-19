package io.github.jihoon22lee.sallimbook.reminders

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderCadenceTest {
    private val seoul = ZoneId.of("Asia/Seoul")
    private val start = Instant.parse("2028-02-26T00:00:00Z").toEpochMilli()
    private val home = ReminderItem("homecare-due", "title", "body", start)
    private val docs = home.copy(id = "insurance-docs", triggerAtMillis = start + 300000)

    @Test fun repeatsForSevenDeliveriesAcrossLeapDayAtSeoulWallTime() {
        for (initial in listOf(home, docs)) {
            var current = initial
            repeat(7) { day ->
                val arrival = current.triggerAtMillis + 600000
                assertEquals(current, ReminderCadence.due(listOf(current), current.id, current.triggerAtMillis, arrival))
                val next = requireNotNull(ReminderCadence.next(current, arrival))
                val whenNext = Instant.ofEpochMilli(next.triggerAtMillis).atZone(seoul)
                assertEquals(9, whenNext.hour)
                assertEquals(if (initial == home) 0 else 5, whenNext.minute)
                assertEquals(initial.triggerAtMillis + (day + 1) * 86400000L, next.triggerAtMillis)
                assertNull(ReminderCadence.due(listOf(next), initial.id, current.triggerAtMillis, arrival))
                current = next
            }
        }
    }

    @Test fun rebootAfterMissedDayDropsExpiredOneShotsAndRetainsFutureDeliveries() {
        val oneShot = home.copy(id = "one-off")
        val at = start + 86400000L
        val restored = ReminderCadence.restore(listOf(home, docs, oneShot), at)
        assertEquals(listOf(at + 86400000, at + 300000), restored.map { it.triggerAtMillis })
        assertEquals(restored, ReminderCadence.restore(restored, at))
        assertNull(ReminderCadence.next(oneShot, at))
    }

    @Test fun cancellationAndReplacementsCannotReviveOldAlarms() {
        assertTrue(ReminderCadence.restore(emptyList(), start).isEmpty())
        assertNull(ReminderCadence.due(emptyList(), home.id, start, start))
        assertNull(ReminderCadence.due(listOf(docs), home.id, start, start))
        assertNull(ReminderCadence.due(listOf(home), home.id, start, start - 1))
        assertNull(ReminderCadence.due(listOf(home), home.id, start - 1, start))
    }
}
