package dev.jarvis.os

import android.service.notification.NotificationListenerService

/** Opt-in observer: no disk retention; only explicit foreground queries expose redacted data. */
class JarvisNotificationListener : NotificationListenerService() {
    companion object {
        @Volatile var active: JarvisNotificationListener? = null
            private set
    }
    override fun onListenerConnected() {
        super.onListenerConnected()
        active = this
    }
    override fun onListenerDisconnected() {
        active = null
        super.onListenerDisconnected()
    }
    override fun onDestroy() {
        active = null
        super.onDestroy()
    }
}
