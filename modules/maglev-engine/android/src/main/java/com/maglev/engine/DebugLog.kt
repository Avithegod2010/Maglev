package com.maglev.engine

import android.content.Context
import android.os.Build
import android.os.Process
import androidx.core.content.FileProvider
import com.maglev.engine.storage.FileActions
import com.maglev.engine.util.Json
import java.io.File
import org.json.JSONObject

/** Text cleaning for the debug log. Pure, so it is unit tested on the JVM. */
object DebugLogRedactor {
    private val urlWithQuery = Regex("""([A-Za-z][A-Za-z0-9+.\-]*://[^\s?#"'<>]*)\?[^\s"'<>]*""")
    private val urlUserInfo = Regex("""([A-Za-z][A-Za-z0-9+.\-]*://)[^\s/?#"'<>]*@""")
    private val urlFragment = Regex("""([A-Za-z][A-Za-z0-9+.\-]*://[^\s?#"'<>]*)#[^\s"'<>]*""")
    private val urlPath = Regex("""([A-Za-z][A-Za-z0-9+.\-]*://[^/\s?#"'<>]*)([^\s?#"'<>]*)""")

    // A whole path segment of 16+ letters and digits that includes a digit looks like a tracker passkey.
    private val passkeySegment = Regex("""(?<=/)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{16,}(?=/|$)""")
    private val bareUserInfo = Regex("""^[^\s/?#@]*@""")
    private val magnet = Regex("""magnet:\?[^\s"'<>]*""", RegexOption.IGNORE_CASE)
    private const val HEADER_NAMES = "Proxy-Authorization|Authorization|Set-Cookie|Cookie"
    private val jsonHeaderValue =
        Regex("""\b($HEADER_NAMES)("\s*[:=]\s*)"(?:[^"\\]|\\.)*\x22""", RegexOption.IGNORE_CASE)
    private val headerValue =
        Regex("""\b($HEADER_NAMES)("?\s*[:=]\s*)(?!\s*\[removed\])[^\r\n]*""", RegexOption.IGNORE_CASE)
    private val bearer = Regex("""\bBearer\s+[A-Za-z0-9._~+/=\-]+""", RegexOption.IGNORE_CASE)
    private val apiKey = Regex("""\bsk-[A-Za-z0-9_\-]{16,}""")
    // Debrid keys can appear as `token=`, `apikey=` or `check=` values outside a URL (a form body, a pasted line).
    private val keyValue = Regex("""\b(apikey|token|check)=[^\s&"'<>]+""", RegexOption.IGNORE_CASE)
    /** Shorter saved keys are not matched by text: too many false hits. Real keys are far longer. */
    private const val MIN_SECRET_LEN = 8
    private val secretKeyName = Regex("password|passwd|cookie|api_?key|token|secret|authorization", RegexOption.IGNORE_CASE)

    /**
     * Removes URL userinfo, queries, fragments and passkey path segments, magnet links, Cookie/Authorization
     * values and API keys from [text].
     */
    fun redact(text: String, secrets: Collection<String> = emptyList()): String {
        // The exact text of any saved key goes first, wherever it sits (a path segment, a header, a message).
        var out = text
        for (s in secrets) if (s.length >= MIN_SECRET_LEN) out = out.replace(s, "[key]")
        out = urlUserInfo.replace(out) { it.groupValues[1] + "…@" }
        out = urlWithQuery.replace(out) { it.groupValues[1] + "?…" }
        out = magnet.replace(out, "magnet:?…")
        out = urlFragment.replace(out) { it.groupValues[1] + "#…" }
        out = urlPath.replace(out) { it.groupValues[1] + passkeySegment.replace(it.groupValues[2], "…") }
        out = jsonHeaderValue.replace(out) { it.groupValues[1] + it.groupValues[2] + "[removed]" }
        out = headerValue.replace(out) { it.groupValues[1] + it.groupValues[2] + "[removed]" }
        out = bearer.replace(out, "Bearer [removed]")
        out = apiKey.replace(out, "[removed]")
        out = keyValue.replace(out) { it.groupValues[1] + "=[key]" }
        return out
    }

    /** Whether a config key holds a secret (proxy password, cookies, API keys, tokens). */
    fun isSecretKey(key: String): Boolean = secretKeyName.containsMatchIn(key)

    /** Copy of a parsed config with secret values replaced and every string run through [redact]. */
    fun redactConfig(value: Any?, key: String = ""): Any? = when (value) {
        is Map<*, *> -> value.entries.associateTo(linkedMapOf<String, Any?>()) { (k, v) ->
            k.toString() to redactConfig(v, k.toString())
        }
        is List<*> -> value.map { redactConfig(it, key) }
        is String -> when {
            value.isNotEmpty() && isSecretKey(key) -> "[removed]"
            // A proxy written without a scheme (user:pass@host:port) has no "://" for redact() to find.
            key.endsWith("url", ignoreCase = true) && !value.contains("://") ->
                redact(bareUserInfo.replace(value, "…@"))
            else -> redact(value)
        }
        else -> value
    }

    /** Keeps the tail of [text] that fits in [maxBytes] of UTF-8, cut at a line start. */
    fun capBytes(text: String, maxBytes: Int): String {
        var s = text
        while (s.toByteArray(Charsets.UTF_8).size > maxBytes) {
            val cut = s.length / 10 + 1
            val nl = s.indexOf('\n', cut)
            s = if (nl < 0) s.substring(cut) else s.substring(nl + 1)
        }
        return s
    }
}

/** JS exportDebugLog: writes one text file to the app cache and returns a content:// uri for the share sheet. */
object DebugLog {
    private const val MAX_LOGCAT_LINES = 2000
    private const val MAX_BYTES = 2 * 1024 * 1024
    private const val DIR = "debug"
    private const val LOGCAT_TIMEOUT_MS = 5000L

    fun export(c: Context, effectiveConfigJson: String): Map<String, Any?> {
        val dir = File(c.cacheDir, DIR)
        if (!dir.isDirectory && !dir.mkdirs()) return Json.failure("INTERNAL", "Couldn't make the debug log.")

        val head = StringBuilder()
        head.append(header(c)).append("\n\n== Settings (secrets removed) ==\n")
        head.append(configText(effectiveConfigJson))
        // The updater's last events (utils/update/audit.ts, update/UpdateAudit.kt): why an update did or didn't arrive.
        head.append("\n\n== Updates ==\n").append(updatesText(c))
        head.append("\n\n== Log (last ").append(MAX_LOGCAT_LINES).append(" lines) ==\n")
        // Saved debrid keys are removed by their exact text too, wherever they appear.
        val secrets = com.maglev.engine.debrid.DebridTokenStore.usableKeys(c).values
        val headText = DebugLogRedactor.redact(head.toString(), secrets)
        // Only the logcat part is trimmed, so the version, device and settings always stay at the top.
        val logBudget = maxOf(0, MAX_BYTES - headText.toByteArray(Charsets.UTF_8).size)
        val text = headText + DebugLogRedactor.capBytes(DebugLogRedactor.redact(logcat(), secrets), logBudget)

        val file = File(dir, "maglev-log-${System.currentTimeMillis()}.txt")
        try {
            file.writeText(text, Charsets.UTF_8)
        } catch (e: java.io.IOException) {
            return Json.failure("INTERNAL", "Couldn't make the debug log.")
        }
        // Older files go only after the new one is safely written.
        dir.listFiles()?.forEach { if (it.name != file.name) it.delete() }
        val uri = FileProvider.getUriForFile(c, FileActions.authority(c), file)
        return linkedMapOf("ok" to true, "uri" to uri.toString())
    }

    private fun header(c: Context): String {
        val info = c.packageManager.getPackageInfo(c.packageName, 0)
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        return buildString {
            append("Maglev ").append(info.versionName).append(" (").append(code).append(")\n")
            append("Device: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n')
            append("Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")")
        }
    }

    private fun updatesText(c: Context): String = try {
        com.maglev.engine.update.UpdateAudit.dump(c)
    } catch (e: Exception) {
        "(update events unavailable)"
    }

    private fun configText(json: String): String = try {
        val parsed = Json.parseObject(json)
        JSONObject(Json.toJson(DebugLogRedactor.redactConfig(parsed))).toString(2)
    } catch (e: Exception) {
        "(settings unavailable)"
    }

    /** Reads logcat on a side thread so the 5 s limit holds even if logcat hangs; returns what was read. */
    internal fun logcat(maxLines: Int = MAX_LOGCAT_LINES, level: String? = null): String {
        val lines = ArrayDeque<String>()
        try {
            val cmd = mutableListOf("logcat", "-d", "-v", "threadtime", "--pid", Process.myPid().toString())
            // A level alone (for example W) shows that level and worse from every tag.
            if (level != null) cmd.add("*:$level")
            val p = ProcessBuilder(cmd)
                .redirectErrorStream(true)
                .start()
            val reader = Thread {
                try {
                    p.inputStream.bufferedReader(Charsets.UTF_8).useLines { seq ->
                        for (line in seq) {
                            synchronized(lines) {
                                lines.addLast(line)
                                if (lines.size > maxLines) lines.removeFirst()
                            }
                        }
                    }
                } catch (e: Exception) {
                    // The stream closed under us after the timeout; keep what was read.
                }
            }
            reader.isDaemon = true
            reader.start()
            reader.join(LOGCAT_TIMEOUT_MS)
            if (reader.isAlive) {
                synchronized(lines) { lines.addLast("(logcat timed out; the log may be cut short)") }
            }
            p.destroy()
            reader.join(500)
        } catch (e: Exception) {
            synchronized(lines) { lines.addLast("(logcat unavailable: ${e.javaClass.simpleName})") }
        }
        return synchronized(lines) { lines.joinToString("\n") }
    }
}
