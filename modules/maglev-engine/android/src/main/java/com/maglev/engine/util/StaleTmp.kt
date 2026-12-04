package com.maglev.engine.util

import java.io.File

/**
 * Maglev's own atomic writes go to `<name>.tmp` and are renamed over the real file. A kill between the two leaves the
 * temp file behind, and nothing ever reads it again. This deletes such files in one folder (not below it) once they are
 * older than [minAgeMs]: a younger one may belong to a write that is still running. Only names ending in one of
 * [suffixes] are touched. Returns how many went. Pure file work, so it is unit tested.
 */
object StaleTmp {
    const val DAY_MS = 24L * 60 * 60 * 1000

    fun sweep(dir: File, suffixes: List<String>, minAgeMs: Long = DAY_MS, now: Long = System.currentTimeMillis()): Int {
        var n = 0
        val files = try { dir.listFiles() } catch (_: Throwable) { null } ?: return 0
        for (f in files) {
            if (!f.isFile || suffixes.none { f.name.endsWith(it) }) continue
            if (now - f.lastModified() < minAgeMs) continue
            if (f.delete()) n++
        }
        return n
    }
}
