# Keep Capacitor plugin methods invoked by reflection
-keep class io.github.jihoon22lee.sallimbook.auth.SallimBookAuthPlugin { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep class io.github.jihoon22lee.sallimbook.reminders.ReminderReceiver { *; }
-keep class io.github.jihoon22lee.sallimbook.widget.SallimWidgetProvider { *; }
-dontwarn okhttp3.**
-dontwarn okio.**
