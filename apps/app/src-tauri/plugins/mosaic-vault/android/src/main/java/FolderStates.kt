package com.arturrios.mosaic.vault

/**
 * What the page is told of the vault folder as a whole (UC-17 AF-03, apps/app/src/platform/tauri/saf-vault-store.ts):
 * `no-permission` when the user took back the app's permission, `missing` when the folder is gone, `unreadable` when it
 * cannot be read, `ready` otherwise. Only `ready` lets a scan compare its files with the index.
 */
object FolderStates {
    fun of(permitted: Boolean, exists: Boolean, isDirectory: Boolean, canRead: Boolean): String =
        when {
            !permitted -> "no-permission"
            !exists || !isDirectory -> "missing"
            !canRead -> "unreadable"
            else -> "ready"
        }
}

/** The pieces `read_chunk` answers: never more than MAX_BYTES at a time across the IPC, nor from before the start. */
object Chunks {
    const val MAX_BYTES = 4 * 1024 * 1024

    fun length(requested: Int): Int = requested.coerceIn(1, MAX_BYTES)

    fun offset(requested: Long): Long = requested.coerceAtLeast(0)
}
