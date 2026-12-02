package com.maglev.engine.storage

/** Temp-file naming for atomic SAF tree copies. Pure JVM so it is unit tested without Android. */
object SafCopyTemp {
    const val SUFFIX = ".maglev.tmp"

    /** Temp document name inside a picked folder while copying [finalName]. */
    fun tempName(finalName: String, tag: String? = null): String =
        if (tag.isNullOrEmpty()) "$finalName$SUFFIX" else "$finalName.$tag$SUFFIX"

    /** True for a leftover temp file created by [tempName] (including providers that append `.bin`). */
    fun isTempName(name: String?): Boolean =
        name != null && (name.endsWith(SUFFIX) || name.endsWith("$SUFFIX.bin"))
}
