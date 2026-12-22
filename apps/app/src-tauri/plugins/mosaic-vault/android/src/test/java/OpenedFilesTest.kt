package com.arturrios.mosaic.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenedFilesTest {
    @Test
    fun givenAFileName_WhenChecked_ThenItIsKept() {
        // Act
        val name = OpenedFiles.fileName("Holiday photo.png")

        // Assert
        assertEquals("Holiday photo.png", name)
    }

    @Test
    fun givenNamesThatAreNoFileNames_WhenChecked_ThenTheyAreRefused() {
        // Arrange
        val unsafe = listOf("", "a/b.png", "..", ".", "../up.png", "c:d.png", "nul.txt")

        // Act
        val answers = unsafe.map { OpenedFiles.fileName(it) }

        // Assert
        answers.forEach { assertNull(it) }
    }

    @Test
    fun givenProgramsAndDocuments_WhenChecked_ThenOnlyProgramsAreRefused() {
        // Assert
        listOf("app.apk", "setup.EXE", "run.sh", "tool.jar").forEach { assertTrue(it, OpenedFiles.isProgram(it)) }
        listOf("data.zip", "paper.pdf", "apk", "README").forEach { assertFalse(it, OpenedFiles.isProgram(it)) }
    }

    @Test
    fun givenAMediaTypeOrNone_WhenOpened_ThenTheGivenOneWinsElseTheExtensionsElseAnyBytes() {
        // Arrange
        val byExtension = mapOf("zip" to "application/zip")

        // Act
        val given = OpenedFiles.mediaType("paper.pdf", "application/pdf") { byExtension[it] }
        val guessed = OpenedFiles.mediaType("data.ZIP", "application/octet-stream") { byExtension[it] }
        val unknown = OpenedFiles.mediaType("data.xyz", "application/octet-stream") { byExtension[it] }

        // Assert
        assertEquals("application/pdf", given)
        assertEquals("application/zip", guessed)
        assertEquals("application/octet-stream", unknown)
    }
}
