package com.arturrios.mosaic.vault

import org.junit.Assert.assertEquals
import org.junit.Test

class FolderStatesTest {
    @Test
    fun givenAPermissionTakenBack_WhenTheStateIsAsked_ThenItIsNoPermission() {
        // Act
        val state = FolderStates.of(permitted = false, exists = true, isDirectory = true, canRead = true)

        // Assert
        assertEquals("no-permission", state)
    }

    @Test
    fun givenAFolderGoneOrAFileInItsPlace_WhenTheStateIsAsked_ThenItIsMissing() {
        // Act
        val gone = FolderStates.of(permitted = true, exists = false, isDirectory = false, canRead = false)
        val file = FolderStates.of(permitted = true, exists = true, isDirectory = false, canRead = true)

        // Assert
        assertEquals("missing", gone)
        assertEquals("missing", file)
    }

    @Test
    fun givenAFolderThatCannotBeRead_WhenTheStateIsAsked_ThenItIsUnreadable() {
        // Act
        val state = FolderStates.of(permitted = true, exists = true, isDirectory = true, canRead = false)

        // Assert
        assertEquals("unreadable", state)
    }

    @Test
    fun givenAFolderThere_WhenTheStateIsAsked_ThenItIsReady() {
        // Act
        val state = FolderStates.of(permitted = true, exists = true, isDirectory = true, canRead = true)

        // Assert
        assertEquals("ready", state)
    }

    @Test
    fun givenPiecesAskedTooLargeTooSmallOrBeforeTheStart_WhenBounded_ThenTheyStayWithinTheLimits() {
        // Act
        val large = Chunks.length(64 * 1024 * 1024)
        val small = Chunks.length(0)
        val start = Chunks.offset(-5)

        // Assert
        assertEquals(Chunks.MAX_BYTES, large)
        assertEquals(1, small)
        assertEquals(0L, start)
    }
}
