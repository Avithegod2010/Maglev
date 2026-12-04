package com.maglev.engine.debrid

/**
 * The notification for a debrid job that stops and needs you, decided from the snapshot alone (no JS runs while Maglev is
 * closed). Pure, so it can be read and tested apart from Android. The words match the Transfers row's status line
 * (`utils/debridCopy.ts`, `debridRowCopy`); the screen can't be asked for them while it is closed.
 */
object DebridAlerts {
    /** What to post and clear after one look at the jobs, and what the next look compares against. */
    data class Plan(val post: List<Alert>, val clear: List<String>, val next: Map<String, String>)

    data class Alert(val jobId: String, val title: String, val text: String)

    fun serviceName(wire: String?): String = when (wire) {
        "torbox" -> "TorBox"
        "alldebrid" -> "AllDebrid"
        else -> "Your debrid service"
    }

    /** The status line of a phase that needs the user, or null when nothing is asked of them. */
    fun line(service: String?, phase: String?): String? {
        val n = serviceName(service)
        return when (phase) {
            "choose" -> "Ready on $n · Choose files"
            "limit" -> "Your $n account is full"
            "sign_in" -> "Sign in to $n again"
            "failed" -> "$n couldn't fetch this"
            "ask" -> "$n doesn't have this yet"
            else -> null
        }
    }

    /**
     * [alerted] is job id to the phase already told. A job in a stopped phase that was not told in that phase gets one
     * alert; a job that left it has its alert cleared and may be told again if it stops again. With [announce] false (the
     * app is on screen) nothing is posted but the phases are still recorded, so leaving the app later says nothing about
     * what the user already saw.
     */
    fun plan(alerted: Map<String, String>, jobs: List<Map<String, Any?>>, announce: Boolean): Plan {
        val next = LinkedHashMap<String, String>()
        val post = ArrayList<Alert>()
        for (j in jobs) {
            val id = j["id"] as? String ?: continue
            val phase = j["phase"] as? String ?: continue
            val text = line(j["service"] as? String, phase) ?: continue
            next[id] = phase
            if (announce && alerted[id] != phase) {
                val name = (j["name"] as? String)?.takeIf { it.isNotBlank() } ?: "Torrent"
                post.add(Alert(id, "${serviceName(j["service"] as? String)}: $name", text))
            }
        }
        val clear = alerted.keys.filter { it !in next }
        return Plan(post, clear, next)
    }
}
