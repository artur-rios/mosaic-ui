package com.arturrios.mosaic.vault

/**
 * The vault paths the plugin accepts, as @mosaic/core's isVaultPath does (packages/core/src/storage/vault-path.ts): the
 * page checks them first, and the plugin checks again rather than trust what crosses the IPC.
 */
object VaultPaths {
    /** The prefix of a file being written, before it takes its name. */
    const val TEMPORARY_PREFIX = ".mosaic-tmp-"

    private val forbiddenCharacters = Regex("[<>:\"|?*\\\\]")
    private val windowsDeviceName = Regex("^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\\..*)?$", RegexOption.IGNORE_CASE)

    /** The path's segments, or null when it is not a vault path. */
    fun segments(path: String): List<String>? {
        if (path.isEmpty()) return null
        val segments = path.split("/")
        return if (segments.all(::isSafeSegment)) segments else null
    }

    fun isTemporary(name: String): Boolean = name.startsWith(TEMPORARY_PREFIX)

    private fun isSafeSegment(segment: String): Boolean =
        segment.isNotEmpty() &&
            segment != "." &&
            segment != ".." &&
            !forbiddenCharacters.containsMatchIn(segment) &&
            segment.none { it.code < 0x20 } &&
            !segment.endsWith(".") &&
            !segment.endsWith(" ") &&
            !windowsDeviceName.matches(segment)
}
