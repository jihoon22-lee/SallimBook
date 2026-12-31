package io.github.jihoon22lee.sallimbook

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.TextView
import androidx.webkit.WebViewFeature
import com.getcapacitor.BridgeActivity
import com.getcapacitor.CapConfig
import io.github.jihoon22lee.sallimbook.auth.AppLockController
import io.github.jihoon22lee.sallimbook.auth.AppLockScreen
import io.github.jihoon22lee.sallimbook.auth.SallimBookAuthPlugin
import io.github.jihoon22lee.sallimbook.reminders.ReminderScheduler

class MainActivity : BridgeActivity() {
    companion object {
        const val EXTRA_DEEP_LINK_ROUTE = "sallimbook.deep_link.route"
        private const val PHOTO_KEPT_MILLIS = 10 * 60_000L
    }

    private var secureWebView: SecureBridgeWebView? = null
    private var appLockScreen: AppLockScreen? = null
    private var userPresentReceiver: BroadcastReceiver? = null
    val secureBridgeReady: Boolean get() = secureWebView?.isBoundaryReady == true

    private fun authPlugin(): SallimBookAuthPlugin? =
        bridge?.getPlugin("SallimBookAuth")?.instance as? SallimBookAuthPlugin

    override fun onCreate(savedInstanceState: Bundle?) {
        val lock = AppLockController.get(this)
        applyPrivacyFlag(lock.enabled)
        if (Build.VERSION.SDK_INT >= 33) {
            setRecentsScreenshotEnabled(false)
        }
        registerPlugin(SallimBookAuthPlugin::class.java)
        super.onCreate(savedInstanceState)
        registerUserPresentReceiver()
        dispatchDeepLinkIntent(intent)
    }

    private fun registerUserPresentReceiver() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action == Intent.ACTION_USER_PRESENT) {
                    authPlugin()?.onHostReady()
                }
            }
        }
        val filter = IntentFilter(Intent.ACTION_USER_PRESENT)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(receiver, filter)
        }
        userPresentReceiver = receiver
    }

    private fun dispatchDeepLinkIntent(incoming: Intent?) {
        val route = ReminderScheduler.sanitizeRoute(incoming?.getStringExtra(EXTRA_DEEP_LINK_ROUTE))
            ?: return
        incoming?.removeExtra(EXTRA_DEEP_LINK_ROUTE)
        authPlugin()?.deliverDeepLink(route)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        dispatchDeepLinkIntent(intent)
    }

    internal fun applyPrivacyFlag(enabled: Boolean) {
        if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun load() {
        val original = findViewById<WebView>(com.getcapacitor.android.R.id.webview)
        val parent = original.parent as ViewGroup
        val position = parent.indexOfChild(original)
        val parameters = original.layoutParams
        parent.removeView(original)
        original.destroy()
        val secured = SecureBridgeWebView(this).also { it.id = com.getcapacitor.android.R.id.webview }
        secured.visibility = if (AppLockController.get(this).locked) View.INVISIBLE else View.VISIBLE
        secureWebView = secured
        parent.addView(secured, position, parameters)
        try {
            val bundled = CapConfig.loadDefault(this)
            config = bundled
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
                bundled.isUsingLegacyBridge || bundled.serverUrl != null ||
                bundled.hostname != "localhost" || bundled.androidScheme != "https" ||
                !bundled.allowNavigation.isNullOrEmpty() || bundled.isMixedContentAllowed) {
                showUnsupportedWebView()
                return
            }
            super.load()
            if (!secured.activate()) showUnsupportedWebView()
            else appLockScreen = AppLockScreen(this)
        } catch (_: Exception) {
            showUnsupportedWebView()
        }
    }

    internal fun setAppContentVisible(visible: Boolean) {
        secureWebView?.visibility = if (visible) View.VISIBLE else View.INVISIBLE
        secureWebView?.importantForAccessibility = if (visible) {
            View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        } else {
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
    }

    override fun onStart() {
        super.onStart()
        removeUsedPhotos()
    }

    /** A photo taken for an attachment is read as soon as the camera closes. No copy stays here. */
    private fun removeUsedPhotos() {
        val before = System.currentTimeMillis() - PHOTO_KEPT_MILLIS
        getExternalFilesDir(Environment.DIRECTORY_PICTURES)
            ?.listFiles { photo -> photo.lastModified() < before }
            ?.forEach { it.delete() }
    }

    override fun onResume() {
        super.onResume()
        appLockScreen?.onResume()
        authPlugin()?.onHostReady()
    }

    override fun onPause() { appLockScreen?.onPause(); super.onPause() }
    override fun onStop() { appLockScreen?.onStop(); super.onStop() }
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        appLockScreen?.onFocusChanged(hasFocus)
        if (hasFocus) authPlugin()?.onHostReady()
    }

    override fun onDestroy() {
        userPresentReceiver?.let {
            try { unregisterReceiver(it) } catch (_: Exception) { }
        }
        userPresentReceiver = null
        appLockScreen?.onDestroy()
        appLockScreen = null
        super.onDestroy()
    }

    private fun showUnsupportedWebView() {
        bridge?.onDestroy()
        bridge = null
        secureWebView?.let { view ->
            (view.parent as? ViewGroup)?.removeView(view)
            view.stopLoading()
            view.destroy()
        }
        secureWebView = null
        setContentView(TextView(this).apply {
            setText(R.string.webview_unavailable)
            setPadding(32, 48, 32, 32)
            textSize = 18f
        })
    }
}
