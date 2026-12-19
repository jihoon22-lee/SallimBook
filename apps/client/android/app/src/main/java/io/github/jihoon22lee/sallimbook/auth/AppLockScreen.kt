package io.github.jihoon22lee.sallimbook.auth

import io.github.jihoon22lee.sallimbook.R

import android.content.res.Configuration
import android.graphics.drawable.GradientDrawable
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.Button
import androidx.appcompat.widget.AppCompatEditText
import androidx.core.view.isVisible
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import io.github.jihoon22lee.sallimbook.MainActivity

/**
 * DayNight-aware overlay curtain shown ONLY when the user has opted into App Lock.
 * Automatically triggers BiometricPrompt on resume and keeps WebView React state intact underneath.
 */
internal class AppLockScreen(private val activity: MainActivity) {
    private val lock = AppLockController.get(activity)
    private val auth = NativeAuthSession.get(activity)
    private val handler = Handler(Looper.getMainLooper())
    private var resumed = false
    private var autoPromptedGeneration = -1L
    private var gate: ForegroundRequest? = null
    private var password: CharArray? = null
    private var signal: CancellationSignal? = null
    private var attempt: AppLockTicket? = null
    private var success: AppLockTicket? = null
    private var deadline = 0L
    private val timeout = Runnable { cancelPrompt(); status.text = "인증 시간이 끝났어요. 다시 시도해 주세요." }

    private fun isDark(): Boolean =
        (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    private fun bgColor(): Int = if (isDark()) 0xFF101817.toInt() else 0xFFF5F7F9.toInt()
    private fun cardColor(): Int = if (isDark()) 0xFF182221.toInt() else 0xFFFFFFFF.toInt()
    private fun primaryText(): Int = if (isDark()) 0xFFECF3F1.toInt() else 0xFF172624.toInt()
    private fun secondaryText(): Int = if (isDark()) 0xFF9EB2AE.toInt() else 0xFF5A6D69.toInt()
    private val accentColor = 0xFF22675F.toInt()

    private val column = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(24.dp(), 48.dp(), 24.dp(), 24.dp())
        isSaveEnabled = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
    }

    private val title = TextView(activity).apply {
        setText(R.string.app_name)
        textSize = 24f
        setPadding(0, 12.dp(), 0, 8.dp())
        column.addView(this)
    }

    private val status = TextView(activity).apply {
        text = "앱 잠금을 해제하면 보던 화면으로 바로 돌아갑니다."
        textSize = 15f
        gravity = Gravity.CENTER
        setPadding(0, 4.dp(), 0, 24.dp())
        column.addView(this)
    }

    private fun styledButton(label: String, primary: Boolean, action: () -> Unit) = Button(activity).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        minimumHeight = 52.dp()
        filterTouchesWhenObscured = true
        setOnClickListener { action() }
        val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = 12.dp()
        }
        layoutParams = lp
        tag = primary
        column.addView(this)
    }

    private val unlock = styledButton("생체·기기 인증으로 잠금 해제", true, ::startPrompt)

    private val input = object : AppCompatEditText(activity) {
        override fun onTextContextMenuItem(id: Int): Boolean = false
    }.apply {
        hint = "또는 계정 비밀번호 입력"
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        isSaveEnabled = false; isSaveFromParentEnabled = false; freezesText = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO
        setSingleLine(true)
        setPadding(16.dp(), 14.dp(), 16.dp(), 14.dp())
        val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = 16.dp()
            bottomMargin = 12.dp()
        }
        layoutParams = lp
        column.addView(this)
    }

    private val reauthenticate = styledButton("비밀번호로 잠금 해제", false, ::passwordUnlock)

    private val curtain = ScrollView(activity).apply {
        isClickable = true
        isFocusable = true
        isSaveEnabled = false
        isFillViewport = true
        addView(column)
    }

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { if (curtain.isVisible) activity.finish() }
    }

    private val changed: () -> Unit = {
        activity.applyPrivacyFlag(lock.enabled)
        render()
    }

    init {
        (activity.findViewById<View>(android.R.id.content) as ViewGroup).addView(
            curtain,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        activity.onBackPressedDispatcher.addCallback(activity, back)
        ViewCompat.setOnApplyWindowInsetsListener(curtain) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        lock.addListener(changed)
        activity.applyPrivacyFlag(lock.enabled)
        render()
    }

    private fun applyColors() {
        curtain.setBackgroundColor(bgColor())
        title.setTextColor(primaryText())
        status.setTextColor(secondaryText())
        input.setTextColor(primaryText())
        input.setHintTextColor(secondaryText())
        input.background = GradientDrawable().apply {
            setColor(cardColor())
            cornerRadius = 12.dp().toFloat()
        }
        for (btn in listOf(unlock, reauthenticate)) {
            val isPrimary = btn.tag == true
            btn.setTextColor(if (isPrimary) 0xFFFFFFFF.toInt() else primaryText())
            btn.background = GradientDrawable().apply {
                setColor(if (isPrimary) accentColor else cardColor())
                cornerRadius = 14.dp().toFloat()
            }
        }
    }

    private fun ready() = resumed && activity.hasWindowFocus() && !activity.isFinishing && !activity.isDestroyed

    private fun render() {
        applyColors()
        val needsLock = lock.enabled && lock.locked && auth.hasLocalSession()
        // Never hide WebView on ordinary pause/resume when App Lock is disabled.
        val covered = needsLock || (lock.enabled && !resumed)
        activity.setAppContentVisible(!covered)
        curtain.visibility = if (covered) View.VISIBLE else View.GONE
        back.isEnabled = covered
        if (!needsLock) {
            clearInput()
            cancelPrompt()
            return
        }
        if (attempt?.let { !lock.isCurrent(it) } == true) cancelPrompt()
        val interactive = resumed && auth.available && gate == null && signal == null
        unlock.isEnabled = interactive
        reauthenticate.isEnabled = interactive
        val gen = lock.newUnlockAttempt().generation
        if (ready() && interactive && autoPromptedGeneration != gen) {
            autoPromptedGeneration = gen
            handler.post { startPrompt() }
        }
    }

    private fun startPrompt() {
        if (!ready() || !lock.locked || !auth.hasLocalSession() || gate != null || signal != null) return
        val types = BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        if (activity.getSystemService(BiometricManager::class.java).canAuthenticate(types) != BiometricManager.BIOMETRIC_SUCCESS) {
            status.text = "기기 인증을 사용할 수 없어요. 비밀번호로 잠금을 해제해 주세요."
            return
        }
        clearInput()
        val owner = lock.newUnlockAttempt().also { attempt = it }
        success = null
        val cancellation = CancellationSignal().also { signal = it }
        deadline = SystemClock.elapsedRealtime() + 60_000
        handler.postDelayed(timeout, 60_000)
        render()
        try {
            BiometricPrompt.Builder(activity)
                .setTitle("SallimBook 잠금 해제")
                .setSubtitle("기기에 등록된 인증수단으로 확인합니다")
                .setAllowedAuthenticators(types)
                .build()
                .authenticate(cancellation, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        if (attempt !== owner || signal !== cancellation) return
                        signal = null; success = owner
                        finishPrompt()
                    }
                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                        if (attempt !== owner) return
                        cancelPrompt()
                        status.text = "인증이 취소됐어요. 버튼을 눌러 다시 시도해 주세요."
                        render()
                    }
                })
        } catch (_: Exception) {
            cancelPrompt()
            status.text = "기기 인증을 시작하지 못했어요. 비밀번호로 해제해 주세요."
            render()
        }
    }

    private fun finishPrompt() {
        val owner = success ?: return
        if (SystemClock.elapsedRealtime() >= deadline) { cancelPrompt(); render(); return }
        if (!ready()) return
        if (!lock.finishOsAuthentication(owner, activity)) {
            status.text = "앱 상태가 바뀌었어요. 다시 인증해 주세요."
        }
        cancelPrompt()
        render()
    }

    private fun passwordUnlock() {
        if (!ready() || gate != null || signal != null || !auth.hasLocalSession()) return
        val editable = input.text ?: return
        val characters = CharArray(editable.length).also { editable.getChars(0, editable.length, it, 0) }
        editable.clear()
        if (characters.isEmpty() || characters.size > 1024) { characters.fill('\u0000'); return }
        password = characters
        val request = ForegroundRequest().also { gate = it }
        render()
        auth.reauthenticate(characters, request) { outcome -> activity.runOnUiThread {
            if (gate !== request) return@runOnUiThread
            gate = null; clearInput()
            status.text = when (outcome.code) {
                null -> "잠금을 해제했어요."
                AuthCode.SESSION_EXPIRED -> "로그인이 만료됐어요. 다시 로그인해 주세요."
                AuthCode.NETWORK_UNAVAILABLE -> "네트워크 연결을 확인한 뒤 다시 시도해 주세요."
                AuthCode.RATE_LIMITED -> "요청이 너무 많아요. 잠시 후 다시 시도해 주세요."
                else -> "비밀번호를 확인해 주세요."
            }
            render()
        } }
    }

    private fun clearInput() { input.text?.clear(); password?.fill('\u0000'); password = null }
    private fun cancelPrompt() {
        handler.removeCallbacks(timeout)
        attempt = null; success = null
        val old = signal; signal = null; old?.cancel()
    }

    fun onResume() { resumed = true; render(); finishPrompt() }
    fun onFocusChanged(focused: Boolean) {
        if (focused) { render(); finishPrompt() } else clearInput()
    }
    fun onPause() { resumed = false; clearInput(); gate?.cancel(); gate = null; render() }
    fun onStop() {
        // Keep an active BiometricPrompt alive during DEVICE_CREDENTIAL PIN/pattern handoff
        // (which launches a separate system activity and triggers onStop on MainActivity).
        if (signal == null || SystemClock.elapsedRealtime() >= deadline) {
            cancelPrompt()
        }
    }
    fun onDestroy() { onPause(); cancelPrompt(); lock.removeListener(changed) }
    private fun Int.dp(): Int = (this * activity.resources.displayMetrics.density).toInt()
}
