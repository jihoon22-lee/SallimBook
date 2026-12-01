package io.github.jihoon22lee.sallimbook.auth

import android.view.View
import android.widget.TextView

internal object NativeSecretViews {
    fun sensitive(view: TextView): TextView = view.apply {
        isSaveEnabled = false
        freezesText = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO
    }
}
