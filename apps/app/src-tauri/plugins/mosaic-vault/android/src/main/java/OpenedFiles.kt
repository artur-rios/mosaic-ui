package com.arturrios.mosaic.vault

/**
 * Handing a file of the vault to another app (UC-23 AF-03): the checks of `openFile`, apart from Android so they are
 * tested on the JVM. The page checks the same first (@mosaic/core's isProgramFile); the plugin checks again rather than
 * trust what crosses the IPC.
 */
object OpenedFiles {
    /** The folder of the app's cache the copies handed to other apps are in. */
    const val FOLDER = "opened"

    /** The FileProvider's authority, after the app's package name (src/main/AndroidManifest.xml). */
    const val AUTHORITY_SUFFIX = ".mosaic-vault.files"

    private const val ANY_BYTES = "application/octet-stream"

    /** As isProgramFile's list in @mosaic/core (packages/core/src/notes/attachments.ts). */
    private val programExtensions = setOf(
        "apk", "app", "appimage", "appx", "appxbundle", "bat", "bin", "cmd", "com", "cpl", "deb", "desktop", "dll",
        "exe", "gadget", "hta", "inf", "ins", "isp", "jar", "js", "jse", "ksh", "lnk", "msc", "msi", "msix",
        "msixbundle", "msp", "mst", "pif", "ps1", "ps1xml", "ps2", "psc1", "psm1", "py", "pyc", "pyw", "reg", "rpm",
        "run", "scf", "scr", "sct", "sh", "shb", "url", "vb", "vbe", "vbs", "ws", "wsc", "wsf", "wsh", "xbap",
    )

    /** `name` when it is one file's name of the vault, else null. */
    fun fileName(name: String): String? = VaultPaths.segments(name)?.singleOrNull()

    /** Whether the file named `name` is one the system would run rather than show: never handed on. */
    fun isProgram(name: String): Boolean {
        val dot = name.lastIndexOf('.')
        return dot > 0 && name.substring(dot + 1).lowercase() in programExtensions
    }

    /** The type the file is handed on as: the page's, else the one its extension names on Android, else any bytes. */
    fun mediaType(name: String, given: String, byExtension: (String) -> String?): String {
        if (given != ANY_BYTES) return given
        val dot = name.lastIndexOf('.')
        val extension = if (dot > 0) name.substring(dot + 1).lowercase() else return ANY_BYTES
        return byExtension(extension) ?: ANY_BYTES
    }
}
