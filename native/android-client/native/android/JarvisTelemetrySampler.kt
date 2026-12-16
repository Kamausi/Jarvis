package dev.jarvis.os

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.SystemClock
import android.os.Process
import com.getcapacitor.JSObject
import java.io.File
import org.json.JSONObject

/**
 * On-demand samples only. Nothing is broadcast, persisted, or uploaded.
 * Device-wide CPU may be inaccessible on modern Android: return null rather
 * than substituting JavaScript animation, app CPU, or a fabricated estimate.
 */
class JarvisTelemetrySampler(private val ctx: Context) {
    private data class Cpu(val total: Long, val idle: Long)
    private var prevCpu: Cpu? = null
    private var prevAppCpuMs: Long? = null
    private var prevAppClockMs: Long? = null

    private fun deviceCpu(): Cpu? { return try {
        val row = File("/proc/stat").useLines { lines -> lines.firstOrNull() } ?: return null
        val fields = row.trim().split(Regex("\\s+"))
        if (fields.firstOrNull() != "cpu" || fields.size < 5) return null
        val numbers = fields.drop(1).map { it.toLong() }
        Cpu(numbers.take(8).sum(), numbers[3] + numbers.getOrElse(4) { 0L })
    } catch (_: Exception) { null } }

    @Synchronized fun snapshot(): JSObject {
        val data = JSObject()
        data.put("source", "android-native")
        data.put("at", System.currentTimeMillis())
        data.put("scope", "physical-device")
        data.put("model", Build.MODEL ?: "Android")

        val batteryIntent = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val battery = JSObject()
        val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        battery.put("percent", if (level >= 0 && scale > 0) level * 100.0 / scale else JSONObject.NULL)
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        battery.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL)
        val temp = batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1) ?: -1
        battery.put("temperatureC", if (temp >= 0) temp / 10.0 else JSONObject.NULL)
        data.put("battery", battery)

        val activity = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        activity.getMemoryInfo(mi)
        val memory = JSObject()
        memory.put("totalBytes", mi.totalMem)
        memory.put("availableBytes", mi.availMem)
        memory.put("percent", if (mi.totalMem > 0) (mi.totalMem - mi.availMem) * 100.0 / mi.totalMem else JSONObject.NULL)
        memory.put("lowMemory", mi.lowMemory)
        memory.put("appPssBytes", runCatching { Debug.getPss() * 1024L }.getOrNull() ?: JSONObject.NULL)
        memory.put("scope", "android-device")
        data.put("memory", memory)

        val cpu = JSObject()
        val sample = deviceCpu()
        val old = prevCpu
        val percent = if (sample != null && old != null && sample.total > old.total) {
            val delta = sample.total - old.total
            val idleDelta = sample.idle - old.idle
            if (idleDelta in 0..delta) (100.0 * (delta - idleDelta) / delta).coerceIn(0.0, 100.0) else null
        } else null
        prevCpu = sample
        cpu.put("percent", percent ?: JSONObject.NULL) // device-wide CPU; null if /proc/stat is denied
        val coreCount = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
        cpu.put("cores", coreCount)
        val appTime = Process.getElapsedCpuTime()
        val clock = SystemClock.elapsedRealtime()
        val oldAppTime = prevAppCpuMs
        val oldClock = prevAppClockMs
        val appPercent = if (oldAppTime != null && oldClock != null && clock > oldClock && appTime >= oldAppTime) {
            (100.0 * (appTime - oldAppTime) / ((clock - oldClock) * coreCount)).coerceIn(0.0, 100.0)
        } else null
        prevAppCpuMs = appTime
        prevAppClockMs = clock
        cpu.put("appPercent", appPercent ?: JSONObject.NULL)
        cpu.put("scope", "android-device")
        data.put("cpu", cpu)

        val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
        data.put("thermalStatus", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) pm.currentThermalStatus else JSONObject.NULL)

        // Connectivity is an Android system observation, not an API health check.
        val network = JSObject()
        try {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val cap = cm.getNetworkCapabilities(cm.activeNetwork)
            network.put("available", cap != null)
            network.put("validated", cap?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
            network.put("wifi", cap?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true)
            network.put("cellular", cap?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true)
        } catch (_: Exception) {
            network.put("available", JSONObject.NULL)
            network.put("validated", JSONObject.NULL)
            network.put("wifi", JSONObject.NULL)
            network.put("cellular", JSONObject.NULL)
        }
        data.put("network", network)
        return data
    }
}
