package io.github.jihoon22lee.sallimbook

import android.app.Activity
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.jihoon22lee.sallimbook.auth.CopiedNumber
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** The system stamps, hides and hands out the clipboard, so only a real one can tell. */
@RunWith(AndroidJUnit4::class)
class CopiedNumberTest {
    private companion object {
        const val KEPT = 1_500L
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val clipboard = context.getSystemService(ClipboardManager::class.java)
    private lateinit var number: CopiedNumber
    private var front: Activity? = null

    /** The clipboard can only be looked at from an app that is in front. */
    private fun comeToFront() {
        val intent = Intent(context, Activity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        front = instrumentation.startActivitySync(intent)
        eventually { front?.hasWindowFocus() == true }
    }

    private fun copy() = instrumentation.runOnMainSync {
        number = CopiedNumber(context, KEPT)
        assertTrue(number.copy("0000-0000", "synthetic"))
    }

    private fun eventually(condition: () -> Boolean) {
        repeat(150) { if (condition()) return else Thread.sleep(100) }
        fail("It did not happen in time")
    }

    @After fun leave() {
        clipboard.clearPrimaryClip()
        front?.finish()
    }

    @Test fun aCopiedNumberIsTakenBackWhenItsTimeIsOver() {
        comeToFront()
        copy()
        assertEquals("0000-0000", clipboard.primaryClip?.getItemAt(0)?.text.toString())
        assertTrue(clipboard.primaryClipDescription!!.extras.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE))
        eventually { !clipboard.hasPrimaryClip() }
    }

    @Test fun whatWasCopiedSinceStays() {
        comeToFront()
        copy()
        Thread.sleep(50)
        clipboard.setPrimaryClip(ClipData.newPlainText("synthetic", "something else"))
        Thread.sleep(KEPT * 2)
        instrumentation.runOnMainSync { number.clearIfDue() }
        assertEquals("something else", clipboard.primaryClip?.getItemAt(0)?.text.toString())
    }

    @Test fun aNumberThatWasDueBehindAnotherAppGoesOnReturn() {
        copy()
        Thread.sleep(KEPT * 2)
        comeToFront()
        assertTrue(clipboard.hasPrimaryClip())
        instrumentation.runOnMainSync { number.clearIfDue() }
        assertFalse(clipboard.hasPrimaryClip())
    }
}
