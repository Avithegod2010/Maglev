package com.maglev.engine.share

import android.content.Context
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.debrid.DebridAccounts
import com.maglev.engine.debrid.DebridService
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.util.Json

/**
 * Where a shared magnet goes when the user has a debrid service. The card must not read the magnet from peers before the
 * user chose where it downloads (the same rule as Add torrent, `peerReadAllowed` in utils/debridAdd.ts), so with a
 * service connected a magnet either goes straight to the default service or opens Add torrent, where the choice is made.
 */
object ShareDebrid {
    /**
     * AllDebrid stays hidden until it is checked against a real account. Twin of `DEBRID_SHOW_ALLDEBRID` in
     * constants/debridFlags.ts; change both together.
     */
    const val ALLDEBRID_SHOWN = false

    sealed class Route {
        /** No usable choice: the card works as before. */
        object Maglev : Route()
        /** Open Add torrent with the magnet. The card reads nothing. */
        object OpenAdd : Route()
        /** Send it to this service now (Add without asking is on). */
        data class Send(val service: DebridService) : Route()
    }

    private fun shown(s: DebridService) = s != DebridService.ALLDEBRID || ALLDEBRID_SHOWN

    /**
     * The route for a shared magnet. "Ask" opens Add torrent. A default service that is connected sends (with Add without
     * asking) or opens Add torrent (with the card); one that is marked signed out always opens Add torrent, where the chips
     * explain it. A default service that is not connected any more is this phone.
     */
    fun routeFor(c: Context, addWithoutAsking: Boolean): Route {
        val accounts = DebridAccounts.accounts(c).filter { a -> DebridService.fromWire(a["service"] as? String ?: "")?.let { shown(it) } == true }
        val connected = accounts.filter { it["connected"] == true }
        if (connected.isEmpty()) return Route.Maglev
        val pref = QuickSharePrefs.debridDefault(c)
        if (pref == "ask") return Route.OpenAdd
        val service = DebridService.fromWire(pref) ?: return Route.Maglev
        val account = connected.firstOrNull { it["service"] == service.wire } ?: return Route.Maglev
        return if (account["state"] == "ok" && addWithoutAsking) Route.Send(service) else Route.OpenAdd
    }

    /** Sends the magnet to the service and says whether it worked. Blocking: call from a worker thread. */
    fun send(c: Context, source: String, service: DebridService): QuickShareAdd.Outcome {
        if (!QuickShareAdd.startEngine(c)) return QuickShareAdd.Outcome(false, "ENGINE_UNAVAILABLE", false, false)
        val opts = linkedMapOf<String, Any?>("service" to service.wire, "folder" to StorageManager.activeTarget(c).path, "approved" to false)
        val res = EngineHost.call { NativeCore.nativeAddDebridTorrent(source, Json.toJson(opts)) }
        val code = res["code"] as? String
        return QuickShareAdd.Outcome(res["ok"] == true, code, code == "DUPLICATE", false)
    }

    fun sentText(service: DebridService) = "Sent to ${if (service == DebridService.TORBOX) "TorBox" else "AllDebrid"}"
}
