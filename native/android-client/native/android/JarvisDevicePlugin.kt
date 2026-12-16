package dev.jarvis.os

import android.app.Activity
import android.app.AlertDialog
import android.app.Notification
import android.content.Context
import android.content.ComponentName
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.result.ActivityResult
import androidx.documentfile.provider.DocumentFile
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Native permission boundary. Only concrete allowlisted methods are exposed;
 * no arbitrary shell, file-path read, HTTP proxy, accessibility, or root entrypoint.
 * Device-modifying operations and sensitive notification reads require native UI confirmation.
 */
@CapacitorPlugin(name = "JarvisDevice")
class JarvisDevicePlugin : Plugin() {
    private val prefs by lazy { context.getSharedPreferences("jarvis.device.permissions", Context.MODE_PRIVATE) }
    private data class DocRef(val folderId: String, val uri: Uri, val mime: String?, val size: Long, val name: String)
    private val openDocuments = ConcurrentHashMap<String, DocRef>()
    private val telemetry by lazy { JarvisTelemetrySampler(context) }
    // ACTION_POLICY: decisions are stored in app-private preferences, never supplied
    // by the WebView as a self-attested "approved" Boolean.
    private val namedCapabilities = setOf(
        "device.apps", "device.volume", "device.brightness", "device.launch", "storage.pick",
        "storage.read", "storage.revoke", "notifications.allowlist",
        "notifications.settings", "notifications.read"
    )
    private fun fromDashboard(call: PluginCall): Boolean {
        if ((activity as? MainActivity)?.permitsDeviceCall() == true) return true
        call.reject("Open JARVIS device controls in the foreground", "INACTIVE_DASHBOARD")
        return false
    }
    private fun requireCapability(call: PluginCall, capability: String): Boolean {
        if (capability !in namedCapabilities || !prefs.getBoolean("grant.$capability", false)) {
            call.reject("Capability disabled: $capability. Approve it in Android device controls first", "CAPABILITY_DENIED")
            return false
        }
        return true
    }
    @PluginMethod
    fun policyStatus(call: PluginCall) {
        if (!fromDashboard(call)) return
        val scopes = JSArray()
        namedCapabilities.sorted().forEach { key ->
            val row = JSObject(); row.put("capability", key)
            row.put("enabled", prefs.getBoolean("grant.$key", false)); scopes.put(row)
        }
        val out = JSObject(); out.put("authority", "native-user-confirmed")
        out.put("scopes", scopes); out.put("default", "deny"); call.resolve(out)
    }
    @PluginMethod
    fun requestCapability(call: PluginCall) {
        if (!fromDashboard(call)) return
        val scope = call.getString("capability") ?: ""
        val enable = call.getBoolean("enabled") ?: true
        if (scope !in namedCapabilities) { call.reject("Unsupported capability", "CAPABILITY_DENIED"); return }
        activity.runOnUiThread {
            if (!fromDashboard(call)) return@runOnUiThread
            AlertDialog.Builder(activity)
                .setTitle("JARVIS native capability")
                .setMessage("${if (enable) "Enable" else "Revoke"} $scope for JARVIS? This choice persists in the app until revoked. Sensitive actions require a separate confirmation every time. Android permissions still apply.")
                .setNegativeButton("Cancel") { _, _ -> call.reject("Cancelled by user", "USER_CANCELLED") }
                .setPositiveButton(if (enable) "Enable" else "Revoke") { _, _ ->
                    if (!fromDashboard(call)) return@setPositiveButton
                    prefs.edit().putBoolean("grant.$scope", enable).apply()
                    val out = JSObject(); out.put("capability", scope); out.put("enabled", enable)
                    out.put("authority", "native-user-confirmed"); call.resolve(out)
                }
                .setOnCancelListener { call.reject("Cancelled by user", "USER_CANCELLED") }.show()
        }
    }
    @PluginMethod
    fun telemetrySnapshot(call: PluginCall) {
        if (!fromDashboard(call)) return
        call.resolve(telemetry.snapshot())
    }

    private fun folderId(uri: Uri): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(uri.toString().toByteArray(Charsets.UTF_8))
        return bytes.take(12).joinToString("") { "%02x".format(it) }
    }
    private fun folderUris(): Set<String> = prefs.getStringSet("folderUris", emptySet())?.toSet() ?: emptySet()
    private fun hasFolder(id: String): Boolean = folderUris().any { folderId(Uri.parse(it)) == id }
    private fun folder(id: String): DocumentFile? {
        val raw = folderUris().firstOrNull { folderId(Uri.parse(it)) == id } ?: return null
        return DocumentFile.fromTreeUri(context, Uri.parse(raw))
    }
    private fun confirm(title: String, message: String, call: PluginCall, capability: String, action: () -> Unit) {
        activity.runOnUiThread {
            if (!fromDashboard(call)) return@runOnUiThread
            AlertDialog.Builder(activity).setTitle(title).setMessage(message)
                .setNegativeButton("Cancel") { _, _ -> call.reject("Cancelled by user", "USER_CANCELLED") }
                .setPositiveButton("Allow once") { _, _ ->
                    if (!fromDashboard(call) || !requireCapability(call, capability)) return@setPositiveButton
                    try { action() } catch (e: Exception) { call.reject(e.message ?: "Android operation failed") }
                }
                .setOnCancelListener { call.reject("Cancelled by user", "USER_CANCELLED") }.show()
        }
    }
    @PluginMethod
    fun capabilities(call: PluginCall) {
        if (!fromDashboard(call)) return
        val status = JSObject()
        status.put("native", true)
        status.put("bridgeVersion", 2)
        status.put("platform", "android")
        status.put("sdk", Build.VERSION.SDK_INT)
        status.put("model", Build.MODEL ?: "Android")
        status.put("features", JSArray("[\"apps\",\"mediaVolume\",\"windowBrightness\",\"safFolders\",\"notifications\"]"))
        call.resolve(status)
    }
    @PluginMethod
    fun deviceStatus(call: PluginCall) {
        if (!fromDashboard(call)) return
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val result = JSObject()
        result.put("model", Build.MODEL ?: "Android")
        result.put("sdk", Build.VERSION.SDK_INT)
        result.put("volumePercent", audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / max)
        result.put("brightnessOverride", activity.window.attributes.screenBrightness.toDouble())
        result.put("folders", folderUris().size)
        result.put("notificationAccess", notificationAccessGranted())
        call.resolve(result)
    }
    @PluginMethod
    fun setMediaVolume(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "device.volume")) return
        val percent = call.getInt("percent")
        if (percent == null || percent !in 0..100) { call.reject("percent must be 0–100"); return }
        confirm("Adjust media volume", "Set music/media output to $percent% on this device?", call, "device.volume") {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, ((max * percent) + 50) / 100, 0)
            val result = JSObject(); result.put("applied", true); result.put("percent", percent); call.resolve(result)
        }
    }
    @PluginMethod
    fun setWindowBrightness(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "device.brightness")) return
        val percent = call.getInt("percent")
        if (percent == null || percent !in -1..100) { call.reject("percent must be -1 (system) or 0–100"); return }
        confirm("Adjust JARVIS brightness", if (percent == -1) "Restore Android automatic/system brightness for this app?" else "Use $percent% brightness while JARVIS is visible?", call, "device.brightness") {
            val params = activity.window.attributes
            params.screenBrightness = if (percent == -1) WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE else percent / 100f
            activity.window.attributes = params
            val result = JSObject(); result.put("applied", true); result.put("percent", percent); result.put("scope", "this_app_window")
            call.resolve(result)
        }
    }
    private fun launchable(): List<Pair<String, String>> {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return context.packageManager.queryIntentActivities(intent, 0)
            .mapNotNull { info ->
                val pkg = info.activityInfo?.packageName ?: return@mapNotNull null
                if (pkg == context.packageName) return@mapNotNull null
                val name = info.loadLabel(context.packageManager).toString().take(90)
                pkg to name
            }.distinctBy { it.first }.sortedBy { it.second.lowercase() }
    }
    @PluginMethod
    fun listApps(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "device.apps")) return
        val apps = JSArray()
        val available = launchable()
        available.take(350).forEach { (pkg, label) ->
            val row = JSObject(); row.put("packageName", pkg); row.put("label", label); apps.put(row)
        }
        val result = JSObject(); result.put("apps", apps); result.put("limited", available.size > 350); call.resolve(result)
    }
    @PluginMethod
    fun launchApp(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "device.launch")) return
        val pkg = call.getString("packageName")?.trim() ?: ""
        val selected = launchable().firstOrNull { it.first == pkg }
        if (selected == null) { call.reject("App is not in launchable allowlist"); return }
        val intent = context.packageManager.getLaunchIntentForPackage(pkg)
        if (intent == null) { call.reject("Android has no launch intent for this app"); return }
        confirm("Open Android app", "Launch ${selected.second} ($pkg)?", call, "device.launch") {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            val out = JSObject(); out.put("launched", true); out.put("packageName", pkg); call.resolve(out)
        }
    }
    @PluginMethod
    fun pickFolder(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "storage.pick")) return
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        startActivityForResult(call, intent, "onFolderPicked")
    }
    @ActivityCallback
    private fun onFolderPicked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null || uri.scheme != "content" || !DocumentsContract.isTreeUri(uri)) {
            call.reject("Folder selection cancelled", "USER_CANCELLED"); return
        }
        try {
            if (!requireCapability(call, "storage.pick")) return
            context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val updated = folderUris().toMutableSet(); updated.add(uri.toString())
            prefs.edit().putStringSet("folderUris", updated).apply()
            val folder = DocumentFile.fromTreeUri(context, uri)
            val out = JSObject(); out.put("folderId", folderId(uri)); out.put("name", folder?.name ?: "Granted folder")
            call.resolve(out)
        } catch (e: Exception) { call.reject("Cannot retain folder access: ${e.message}") }
    }
    @PluginMethod
    fun listFolders(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "storage.read")) return
        val arr = JSArray()
        folderUris().forEach { raw ->
            val uri = Uri.parse(raw); val folder = DocumentFile.fromTreeUri(context, uri)
            val obj = JSObject(); obj.put("folderId", folderId(uri)); obj.put("name", folder?.name ?: "Folder unavailable")
            obj.put("accessible", folder?.exists() == true); arr.put(obj)
        }
        val out = JSObject(); out.put("folders", arr); call.resolve(out)
    }
    @PluginMethod
    fun listFolderEntries(call: PluginCall) {
        if (!fromDashboard(call) || !requireCapability(call, "storage.read")) return
        val id = call.getString("folderId") ?: ""
        val folder = folder(id)
        if (folder == null) { call.reject("Folder grant not found"); return }
        val arr = JSArray(); openDocuments.entries.removeIf { it.value.folderId == id }
        folder.listFiles().take(80).forEach { doc ->
            val row = JSObject(); row.put("name", doc.name ?: "Unnamed"); row.put("directory", doc.isDirectory)
            row.put("size", doc.length()); row.put("mime", doc.type ?: "")
            if (doc.isFile) {
                val ref = UUID.randomUUID().toString(); openDocuments[ref] = DocRef(id, doc.uri, doc.type, doc.length(), doc.name ?: "Unnamed")
                row.put("ref", ref)
            }
            arr.put(row)
        }
        val result = JSObject(); result.put("entries", arr); result.put("limit", 80); call.resolve(result)
    }
    @PluginMethod
    fun readDocumentText(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "storage.read")) return
        val ref = call.getString("ref") ?: ""
        val item = openDocuments[ref]
        if (item == null || !hasFolder(item.folderId)) { call.reject("Document reference invalid or revoked"); return }
        if (item.size > 262144L || item.size < 0) { call.reject("Text preview limited to 256 KiB"); return }
        val mime = item.mime ?: ""
        val allowed = mime.startsWith("text/") || mime in setOf("application/json", "application/xml", "application/javascript", "application/x-yaml")
        if (!allowed) { call.reject("Only text documents can be previewed"); return }
        confirm("Read approved document", "Read ${item.name} (${item.size} bytes) from ${folder(item.folderId)?.name ?: item.folderId}?\n${item.uri}", call, "storage.read") {
            if (!hasFolder(item.folderId) || openDocuments[ref] != item) throw IllegalStateException("Document reference changed")
            bridge.execute {
              try {
                if (!prefs.getBoolean("grant.storage.read", false) || !hasFolder(item.folderId)) throw IllegalStateException("Folder permission changed")
                context.contentResolver.openInputStream(item.uri).use { stream ->
                    if (stream == null) throw IllegalStateException("Cannot open selected document")
                    val bytes = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
                    while (bytes.size() <= 262144) { val n = stream.read(buffer); if (n < 0) break; bytes.write(buffer, 0, n) }
                    val data = bytes.toByteArray()
                    if (data.size > 262144 || data.any { it == 0.toByte() }) throw IllegalArgumentException("Invalid or oversized text document")
                    val out = JSObject(); out.put("text", String(data, Charsets.UTF_8)); out.put("bytes", data.size)
                    if (!fromDashboard(call) || !requireCapability(call, "storage.read")) return@execute
                    if (hasFolder(item.folderId) && openDocuments[ref] == item) call.resolve(out)
                    else call.reject("Document permission changed")
                }
              } catch (e: Exception) { call.reject(e.message ?: "Document preview failed") }
            }
        }
    }
    @PluginMethod
    fun revokeFolder(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "storage.revoke")) return
        val id = call.getString("folderId") ?: ""
        val raw = folderUris().firstOrNull { folderId(Uri.parse(it)) == id }
        if (raw == null) { call.reject("Unknown folder"); return }
        confirm("Revoke JARVIS folder", "Remove JARVIS access to ${folder(id)?.name ?: id}?\n$raw", call, "storage.revoke") {
            val uri = Uri.parse(raw)
            try { context.contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
            prefs.edit().putStringSet("folderUris", folderUris().filterNot { it == raw }.toSet()).apply()
            openDocuments.entries.removeIf { it.value.folderId == id }
            val out = JSObject(); out.put("revoked", true); call.resolve(out)
        }
    }
    private fun notificationAccessGranted(): Boolean {
        val enabled = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: ""
        return enabled.split(":").any { ComponentName.unflattenFromString(it) == ComponentName(context, JarvisNotificationListener::class.java) }
    }
    @PluginMethod
    fun notificationStatus(call: PluginCall) {
        if (!fromDashboard(call)) return
        val out = JSObject(); out.put("granted", notificationAccessGranted()); out.put("listenerConnected", JarvisNotificationListener.active != null)
        val allowed = JSArray(); (prefs.getStringSet("notificationApps", emptySet()) ?: emptySet()).forEach { allowed.put(it) }; out.put("allowedPackages", allowed)
        call.resolve(out)
    }
    @PluginMethod
    fun openNotificationSettings(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "notifications.settings")) return
        confirm("Notification access", "Open Android settings to decide whether JARVIS may observe notifications?", call, "notifications.settings") {
            val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            activity.startActivity(intent)
            val out = JSObject(); out.put("opened", true); call.resolve(out)
        }
    }
    @PluginMethod
    fun setNotificationApps(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "notifications.allowlist")) return
        val input = call.getArray("packages") ?: JSONArray()
        if (input.length() > 12) { call.reject("At most 12 approved apps"); return }
        val selected = mutableSetOf<String>()
        val available = launchable().map { it.first }.toSet()
        for (i in 0 until input.length()) {
            val pkg = input.optString(i)
            if (pkg !in available) { call.reject("Only installed, launchable apps can be approved"); return }
            selected.add(pkg)
        }
        confirm("Notification allowlist", "Update notification sources to this exact set?\n${selected.sorted().joinToString("\n").ifEmpty { "(none)" }}", call, "notifications.allowlist") {
            prefs.edit().putStringSet("notificationApps", selected).apply()
            val out = JSObject(); out.put("updated", true); out.put("count", selected.size); call.resolve(out)
        }
    }
    @PluginMethod
    fun listNotifications(call: PluginCall) {
        if (!fromDashboard(call)) return
        if (!requireCapability(call, "notifications.read")) return
        val listener = JarvisNotificationListener.active
        if (!notificationAccessGranted() || listener == null) { call.reject("Enable notification listener in Android Settings first"); return }
        val allow = prefs.getStringSet("notificationApps", emptySet()) ?: emptySet()
        if (allow.isEmpty()) { call.reject("Choose allowed apps first"); return }
        confirm("Read notifications", "Display up to 12 current notifications from these apps?\n${allow.sorted().joinToString("\n")}", call, "notifications.read") {
            val arr = JSArray()
            if (allow != prefs.getStringSet("notificationApps", emptySet()) || !notificationAccessGranted()) throw IllegalStateException("Notification permission changed")
            (listener.activeNotifications ?: emptyArray()).filter { it.packageName in allow }.take(12).forEach { sbn ->
                val extras = sbn.notification.extras
                val row = JSObject(); row.put("packageName", sbn.packageName)
                row.put("title", extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.take(140) ?: "")
                row.put("text", extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.take(350) ?: "")
                row.put("postedAt", sbn.postTime)
                arr.put(row)
            }
            val out = JSObject(); out.put("notifications", arr); call.resolve(out)
        }
    }
}
