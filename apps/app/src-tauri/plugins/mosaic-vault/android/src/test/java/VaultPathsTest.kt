package com.arturrios.mosaic.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VaultPathsTest {
    @Test
    fun givenANestedVaultPath_WhenSplit_ThenAnswersItsSegments() {
        // Act
        val segments = VaultPaths.segments("notes/2026/plan.md")

        // Assert
        assertEquals(listOf("notes", "2026", "plan.md"), segments)
    }

    @Test
    fun givenPathsOutOfTheVaultOrUnsafe_WhenSplit_ThenRefusesThem() {
        // Arrange
        val unsafe = listOf("", "/abs.md", "a//b.md", "../up.md", "a/./b.md", "a\\b.md", "c:d.md", "nul.txt",
            "trailing.", "trailing ", "tab\there.md", "q?.md")

        // Act
        val answers = unsafe.map { VaultPaths.segments(it) }

        // Assert
        answers.forEach { assertNull(it) }
    }

    @Test
    fun givenAName_WhenCheckedAsTemporary_ThenOnlyThePluginsOwnAre() {
        // Act
        val temporary = VaultPaths.isTemporary(".mosaic-tmp-0a1b")
        val note = VaultPaths.isTemporary("note.md")

        // Assert
        assertEquals(true, temporary)
        assertEquals(false, note)
    }
}
