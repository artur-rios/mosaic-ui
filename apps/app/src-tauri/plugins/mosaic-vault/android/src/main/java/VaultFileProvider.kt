package com.arturrios.mosaic.vault

import androidx.core.content.FileProvider

/**
 * The plugin's own FileProvider, which hands a copy of a file of the vault to the app that opens it (UC-23 AF-03). A
 * class of its own, as Android asks of a library's provider: the app already declares FileProvider itself, and a
 * manifest names each provider by its class.
 */
class VaultFileProvider : FileProvider()
