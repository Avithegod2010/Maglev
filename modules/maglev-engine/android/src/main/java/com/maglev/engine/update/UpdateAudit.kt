package com.maglev.engine.update

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

/**
 * The last [MAX] things the updater did, so a report says what happened on a phone where an update never arrived:
 * when, what triggered it (`tap`, `auto`, `restore`, `worker`, `notification`, or `system` for Android's own answers and
 * native rechecks), the event, the state before and after, and a result code. Kept in memory and saved in one small
 * SharedPreferences value, so the background job, the install receiver and the app all write to the same list, and the
 * exported debug log ([com.maglev.engine.DebugLog]) prints it under "Updates".
 *
 * Nothing personal can get in: every field is cut to [FIELD_MAX] characters and anything but letters, digits and
 * `_ . : + > -` becomes `_`. Callers pass state names and codes, never addresses.
 */
object UpdateAudit {
    private const val PREFS = "maglev_update_audit"
    private const val KEY = "events"
    /** How many events are kept; the oldest goes first. */
    const val MAX = 40
    private const val FIELD_MAX = 40
    private val lock = Any()
    private var cache: ArrayList<JSONObject>? = null

    /** A field as it is stored: short, and with no characters that could carry an address or a name. */
    fun clean(raw: String?): String = (raw ?: "").take(FIELD_MAX).map { if (it.isLetterOrDigit() && it.code < 128 || it in "_.:+>-") it else '_' }.joinToString("")

    /** Adds one event. Never throws: a log must not break an update. */
    fun record(c: Context, trigger: String, event: String, from: String, to: String, code: String?) {
        try {
            val e = JSONObject()
                .put("at", System.currentTimeMillis())
                .put("trigger", clean(trigger)).put("event", clean(event))
                .put("from", clean(from)).put("to", clean(to))
                .put("code", if (code == null) JSONObject.NULL else clean(code))
            synchronized(lock) {
                val list = load(c)
                list.add(e)
                while (list.size > MAX) list.removeAt(0)
                val arr = JSONArray()
                list.forEach { arr.put(it) }
                c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, arr.toString()).apply()
            }
        } catch (_: Throwable) {
            // Nothing to do: the next event tries again.
        }
    }

    private fun load(c: Context): ArrayList<JSONObject> {
        cache?.let { return it }
        val out = ArrayList<JSONObject>()
        val raw = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        if (raw != null) {
            try {
                val arr = JSONArray(raw)
                for (k in 0 until arr.length()) arr.optJSONObject(k)?.let { out.add(it) }
            } catch (_: Exception) {
                // A damaged copy starts over.
            }
        }
        while (out.size > MAX) out.removeAt(0)
        cache = out
        return out
    }

    /** The "Updates" section of the debug log: one line per event, oldest first, plus what the updater remembers. */
    fun dump(c: Context): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        val sb = StringBuilder()
        val last = UpdateStore.lastChecked(c)
        sb.append("Last successful check: ").append(if (last == null) "never" else fmt.format(Date(last))).append('\n')
        sb.append("Releases known to be pulled: ").append(UpdateStore.pulled(c).size).append('\n')
        val list = synchronized(lock) { ArrayList(load(c)) }
        if (list.isEmpty()) sb.append("(no update events yet)")
        for (e in list) {
            sb.append(fmt.format(Date(e.optLong("at"))))
                .append(' ').append(e.optString("trigger")).append(' ').append(e.optString("event"))
                .append(' ').append(e.optString("from")).append(" -> ").append(e.optString("to"))
            if (!e.isNull("code")) sb.append(" [").append(e.optString("code")).append(']')
            sb.append('\n')
        }
        return sb.toString().trimEnd()
    }
}
