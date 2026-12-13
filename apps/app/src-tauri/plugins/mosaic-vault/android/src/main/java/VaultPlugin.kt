package com.arturrios.mosaic.vault

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import androidx.documentfile.provider.DocumentFile
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.concurrent.Executors

@InvokeArg
class PathArgs {
    lateinit var folder: String
    lateinit var path: String
}

@InvokeArg
class ListArgs {
    lateinit var folder: String
    var path: String? = null
}

@InvokeArg
class WriteArgs {
    lateinit var folder: String
    lateinit var path: String

    /** The file's bytes, in base64. */
    lateinit var content: String
}

@InvokeArg
class MoveArgs {
    lateinit var folder: String
    lateinit var from: String
    lateinit var to: String
}

@InvokeArg
class FolderArgs {
    lateinit var folder: String
}

@InvokeArg
class ChunkArgs {
    lateinit var folder: String
    lateinit var path: String

    /** Where the piece starts in the file, in bytes. */
    var offset: Long = 0

    /** How many bytes to read at most. */
    var length: Int = 0
}

@InvokeArg
class OpenFileArgs {
    lateinit var name: String
    lateinit var mediaType: String

    /** The file's bytes, in base64. */
    lateinit var content: String
}

/** A failure the page reads by its code (apps/app/src/platform/tauri/saf-vault-store.ts). */
private class VaultFailure(message: String, val code: String? = null) : Exception(message)

private fun notFound() = VaultFailure("No file at this path.", "not-found")

private fun pathTaken() = VaultFailure("Something is already at this path.", "path-taken")

/** The user took back the app's permission to the folder, or never gave it (UC-17 AF-03): the folder is asked again. */
private fun noPermission() = VaultFailure("No permission for this folder.", "no-permission")

/**
 * The vault folder the user picked, through the Storage Access Framework (FR-VK-06): Android lets an app reach a
 * folder anywhere on the device only by its tree address, with the permission the user gave in the folder picker.
 * Only regular files at vault paths are the vault's. The work runs on one thread of its own, in order, off the
 * main thread.
 */
@TauriPlugin
class VaultPlugin(private val activity: Activity) : Plugin(activity) {
    private val worker = Executors.newSingleThreadExecutor()
    private val random = SecureRandom()

    @Command
    fun pickFolder(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        startActivityForResult(invoke, intent, "folderPicked")
    }

    @ActivityCallback
    fun folderPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        val answer = JSObject()
        if (result.resultCode == Activity.RESULT_OK && uri != null) {
            // Kept across restarts, so the app reaches the folder again without asking.
            activity.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
            answer.put("folder", uri.toString())
        } else {
            answer.put("folder", JSONObject.NULL)
        }
        invoke.resolve(answer)
    }

    @Command
    fun read(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val file = find(root(args.folder), segments(args.path))?.takeIf { it.isFile } ?: throw notFound()
        val bytes = activity.contentResolver.openInputStream(file.uri)?.use { it.readBytes() }
            ?: throw VaultFailure("The file cannot be opened.")
        JSObject().put("content", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    /**
     * Up to `length` bytes of a file from `offset` (UC-17): a file is hashed in pieces, never held whole. An empty
     * answer is the end of the file.
     */
    @Command
    fun readChunk(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(ChunkArgs::class.java)
        val file = find(root(args.folder), segments(args.path))?.takeIf { it.isFile } ?: throw notFound()
        val descriptor = activity.contentResolver.openFileDescriptor(file.uri, "r")
            ?: throw VaultFailure("The file cannot be opened.")
        val bytes = ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { stream ->
            val channel = stream.channel
            channel.position(Chunks.offset(args.offset))
            val buffer = ByteBuffer.allocate(Chunks.length(args.length))
            while (buffer.hasRemaining()) {
                if (channel.read(buffer) <= 0) break
            }
            buffer.array().copyOf(buffer.position())
        }
        JSObject().put("content", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    /**
     * Whether the folder can be read as a whole (UC-17 AF-03): a permission taken back, a folder gone or one that cannot
     * be read is never taken as every file deleted.
     */
    @Command
    fun folderState(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(FolderArgs::class.java)
        val uri = Uri.parse(args.folder)
        val permitted = permitted(uri)
        val state = try {
            val tree = if (permitted) DocumentFile.fromTreeUri(activity, uri) else null
            FolderStates.of(permitted, tree?.exists() == true, tree?.isDirectory == true, tree?.canRead() == true)
        } catch (failure: SecurityException) {
            FolderStates.of(false, false, false, false)
        }
        JSObject().put("state", state)
    }

    /** Every folder of the vault, empty ones included (UC-17: one another app made becomes a folder item). */
    @Command
    fun folders(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(FolderArgs::class.java)
        val found = mutableListOf<String>()
        collectFolders(root(args.folder), "", found)
        val answer = JSArray()
        found.sorted().forEach { answer.put(it) }
        JSObject().put("folders", answer)
    }

    @Command
    fun write(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(WriteArgs::class.java)
        val segments = segments(args.path)
        val folder = makeFolders(root(args.folder), segments.dropLast(1))
        val name = segments.last()
        val existing = folder.findFile(name)
        if (existing?.isDirectory == true) throw pathTaken()
        // A temporary file beside the target first, so a failed write never leaves half a note under its name.
        val temporary = folder.createFile("application/octet-stream", temporaryName())
            ?: throw VaultFailure("The file cannot be created.")
        try {
            activity.contentResolver.openOutputStream(temporary.uri, "wt")?.use {
                it.write(Base64.decode(args.content, Base64.DEFAULT))
            } ?: throw VaultFailure("The file cannot be written.")
            if (existing != null && !existing.delete()) throw VaultFailure("The old file cannot be replaced.")
            if (!temporary.renameTo(name)) throw VaultFailure("The file cannot be renamed.")
        } catch (failure: Exception) {
            temporary.delete()
            throw failure
        }
        null
    }

    @Command
    fun list(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(ListArgs::class.java)
        val root = root(args.folder)
        val prefix = args.path
        val start = if (prefix == null) root else find(root, segments(prefix))
        val entries = mutableListOf<Pair<String, DocumentFile>>()
        if (start?.isDirectory == true) collect(start, prefix ?: "", entries)
        val answer = JSArray()
        entries.sortedBy { it.first }.forEach { (path, file) -> answer.put(entry(path, file)) }
        JSObject().put("entries", answer)
    }

    @Command
    fun stat(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val file = find(root(args.folder), segments(args.path))?.takeIf { it.isFile }
        JSObject().put("entry", if (file == null) JSONObject.NULL else entry(args.path, file))
    }

    @Command
    fun delete(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val file = find(root(args.folder), segments(args.path))?.takeIf { it.isFile }
        if (file != null && !file.delete()) throw VaultFailure("The file cannot be deleted.")
        JSObject().put("deleted", file != null)
    }

    @Command
    fun move(invoke: Invoke) = work(invoke) {
        val args = invoke.parseArgs(MoveArgs::class.java)
        val root = root(args.folder)
        val from = segments(args.from)
        val to = segments(args.to)
        val source = find(root, from)?.takeIf { it.isFile } ?: throw notFound()
        val folder = makeFolders(root, to.dropLast(1))
        if (folder.findFile(to.last()) != null) throw pathTaken()
        if (from.dropLast(1) == to.dropLast(1)) {
            if (!source.renameTo(to.last())) throw VaultFailure("The file cannot be renamed.")
        } else {
            // Not every provider moves a document between folders: a copy, then the removal of the original.
            val copy = folder.createFile("application/octet-stream", temporaryName())
                ?: throw VaultFailure("The file cannot be created.")
            activity.contentResolver.openInputStream(source.uri)?.use { input ->
                activity.contentResolver.openOutputStream(copy.uri, "wt")?.use { input.copyTo(it) }
            }
            if (!copy.renameTo(to.last())) {
                copy.delete()
                throw VaultFailure("The file cannot be renamed.")
            }
            source.delete()
        }
        null
    }

    /**
     * Opens a file of the vault in the app the user picks for it (UC-23 AF-03): a copy in the app's cache, which the
     * app is let read through the plugin's FileProvider. The copies of files opened before go first. Programs are
     * refused; a file no app opens says so (`no-app`).
     */
    @Command
    fun openFile(invoke: Invoke) {
        worker.execute {
            try {
                val args = invoke.parseArgs(OpenFileArgs::class.java)
                val name = OpenedFiles.fileName(args.name) ?: throw VaultFailure("Not a file name.", "unsafe-path")
                if (OpenedFiles.isProgram(name)) throw VaultFailure("Mosaic does not start programs.", "program")
                val opened = File(activity.cacheDir, OpenedFiles.FOLDER)
                opened.deleteRecursively()
                val file = File(File(opened, temporaryName()), name)
                if (file.parentFile?.mkdirs() != true) throw VaultFailure("The file cannot be copied.")
                file.writeBytes(Base64.decode(args.content, Base64.DEFAULT))
                val uri = FileProvider.getUriForFile(activity, activity.packageName + OpenedFiles.AUTHORITY_SUFFIX, file)
                val type = OpenedFiles.mediaType(name, args.mediaType) {
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(it)
                }
                val intent = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, type)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                activity.runOnUiThread {
                    try {
                        activity.startActivity(intent)
                        invoke.resolve()
                    } catch (failure: ActivityNotFoundException) {
                        invoke.reject("No app on this device opens this file.", "no-app")
                    }
                }
            } catch (failure: VaultFailure) {
                invoke.reject(failure.message, failure.code)
            } catch (failure: Exception) {
                invoke.reject(failure.message ?: failure.javaClass.simpleName)
            }
        }
    }

    /** Runs `task` on the plugin's thread, answering its result, or its failure with the failure's code. */
    private fun work(invoke: Invoke, task: () -> JSObject?) {
        worker.execute {
            try {
                val answer = task()
                if (answer == null) invoke.resolve() else invoke.resolve(answer)
            } catch (failure: VaultFailure) {
                invoke.reject(failure.message, failure.code)
            } catch (failure: Exception) {
                invoke.reject(failure.message ?: failure.javaClass.simpleName)
            }
        }
    }

    private fun permitted(uri: Uri): Boolean =
        activity.contentResolver.persistedUriPermissions.any {
            it.uri == uri && it.isReadPermission && it.isWritePermission
        }

    private fun root(folder: String): DocumentFile {
        val uri = Uri.parse(folder)
        if (!permitted(uri)) throw noPermission()
        return DocumentFile.fromTreeUri(activity, uri) ?: throw noPermission()
    }

    private fun segments(path: String): List<String> =
        VaultPaths.segments(path) ?: throw VaultFailure("Not a vault path.", "unsafe-path")

    private fun find(root: DocumentFile, segments: List<String>): DocumentFile? =
        segments.fold(root as DocumentFile?) { folder, name -> folder?.takeIf { it.isDirectory }?.findFile(name) }

    /** The folder at `segments`, created as needed; taken when a file stands where one of them goes. */
    private fun makeFolders(root: DocumentFile, segments: List<String>): DocumentFile =
        segments.fold(root) { folder, name ->
            val child = folder.findFile(name)
            when {
                child == null -> folder.createDirectory(name) ?: throw VaultFailure("The folder cannot be created.")
                child.isDirectory -> child
                else -> throw pathTaken()
            }
        }

    private fun collect(folder: DocumentFile, prefix: String, entries: MutableList<Pair<String, DocumentFile>>) {
        for (child in folder.listFiles()) {
            val name = child.name ?: continue
            if (VaultPaths.isTemporary(name)) continue
            val path = if (prefix.isEmpty()) name else "$prefix/$name"
            when {
                child.isDirectory -> collect(child, path, entries)
                child.isFile && VaultPaths.segments(path) != null -> entries.add(path to child)
            }
        }
    }

    private fun collectFolders(folder: DocumentFile, prefix: String, found: MutableList<String>) {
        for (child in folder.listFiles()) {
            val name = child.name ?: continue
            if (!child.isDirectory || VaultPaths.isTemporary(name)) continue
            val path = if (prefix.isEmpty()) name else "$prefix/$name"
            if (VaultPaths.segments(path) == null) continue
            found.add(path)
            collectFolders(child, path, found)
        }
    }

    private fun entry(path: String, file: DocumentFile): JSObject =
        JSObject().put("path", path).put("size", file.length()).put("modifiedAt", file.lastModified())

    private fun temporaryName(): String {
        val bytes = ByteArray(8).also(random::nextBytes)
        return VaultPaths.TEMPORARY_PREFIX + bytes.joinToString("") { "%02x".format(it) }
    }
}
