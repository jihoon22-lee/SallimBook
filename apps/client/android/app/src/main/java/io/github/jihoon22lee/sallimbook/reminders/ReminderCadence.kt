package io.github.jihoon22lee.sallimbook.reminders

import java.time.Instant
import java.time.ZoneId

/** The two due summaries repeat at Seoul wall time, independent of the phone time zone. */
internal object ReminderCadence {
    private val seoul = ZoneId.of("Asia/Seoul")

    fun next(item: ReminderItem, now: Long): ReminderItem? {
        val minute = when (item.id) {
            "homecare-due" -> 0
            "insurance-docs" -> 5
            else -> return null
        }
        val today = Instant.ofEpochMilli(now).atZone(seoul).toLocalDate()
        val slot = today.atTime(9, minute).atZone(seoul)
        val future = if (slot.toInstant().toEpochMilli() > now) slot else slot.plusDays(1)
        return item.copy(triggerAtMillis = future.toInstant().toEpochMilli())
    }

    fun restore(items: List<ReminderItem>, now: Long): List<ReminderItem> =
        items.mapNotNull { if (it.triggerAtMillis > now) it else next(it, now) }

    /** Ignore cancelled, replaced, duplicate or early deliveries. */
    fun due(items: List<ReminderItem>, id: String, scheduled: Long, now: Long): ReminderItem? =
        items.singleOrNull { it.id == id && it.triggerAtMillis == scheduled && scheduled <= now }
}
