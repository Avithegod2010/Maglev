package com.maglev.engine.storage

/** Temp-file naming for atomic SAF tree copies. Pure JVM so it is unit tested without Android. */
object SafCopyTemp {
    const val SUFFIX = ".maglev.tmp"

    /**
     * Temp document name inside a picked folder while copying [finalName]. The random [tag] keeps two copies of the
     * same name from sharing a document. The name is only a hint for people browsing the folder: Maglev finds its own
     * leftovers by the URIs it recorded, never by this name.
     */
    fun tempName(finalName: String, tag: String): String = "$finalName.$tag$SUFFIX"

    /**
     * True when a document's current display name still carries the temp marker. Providers may append an extension
     * after it, so this is a contains check. It only confirms a URI Maglev recorded; it never selects files by itself.
     */
    fun isTempName(name: String?): Boolean = name != null && name.contains(SUFFIX)
}
