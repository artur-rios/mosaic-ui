//! Opening a file of the vault with the system (UC-23 AF-03), on Windows and Linux: a note links to a file Mosaic does
//! not show itself, and the system's app for it opens it. The page names the file by its vault path only; this crate
//! finds it in the vault folder, and refuses what is not a file of the vault (a path that climbs out of the folder, or
//! a link leading out of it) and what the system would run rather than show (a program, an installer, a script).
//!
//! It also says which address of Paddle's checkout the apps open in the system's browser (UC-72): [`checkout`]; and
//! which of Paddle's customer portal and buyer support site (UC-74): [`paddle`].
//!
//! A failure is answered as a code, as the keychain's are.

use std::fmt;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

pub mod checkout;
pub mod paddle;

/// Extensions of files the system runs rather than shows. @mosaic/core's isProgramFile lists the same
/// (packages/core/src/notes/attachments.ts): the page refuses them first, and the shell again rather than trust it.
const PROGRAM_EXTENSIONS: &[&str] = &[
    "apk",
    "app",
    "appimage",
    "appx",
    "appxbundle",
    "bat",
    "bin",
    "cmd",
    "com",
    "cpl",
    "deb",
    "desktop",
    "dll",
    "exe",
    "gadget",
    "hta",
    "inf",
    "ins",
    "isp",
    "jar",
    "js",
    "jse",
    "ksh",
    "lnk",
    "msc",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "pif",
    "ps1",
    "ps1xml",
    "ps2",
    "psc1",
    "psm1",
    "py",
    "pyc",
    "pyw",
    "reg",
    "rpm",
    "run",
    "scf",
    "scr",
    "sct",
    "sh",
    "shb",
    "url",
    "vb",
    "vbe",
    "vbs",
    "ws",
    "wsc",
    "wsf",
    "wsh",
    "xbap",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum OpenError {
    /// The path is not a vault path: empty, absolute, or climbing out of the folder.
    InvalidPath,
    /// The file is a program, an installer or a script: Mosaic never starts one.
    Program,
    /// No file of the vault is at the path (a folder, a link leading out of the vault, or nothing).
    NotFound,
    /// The vault folder, or the system's opener, could not be used.
    Failed,
    /// The address is not one of Paddle's that the apps open (UC-72, UC-74): see [`checkout::checkout_url`],
    /// [`paddle::portal_url`] and [`paddle::buyer_support_url`].
    InvalidUrl,
}

impl fmt::Display for OpenError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            OpenError::InvalidPath => "invalid-path",
            OpenError::Program => "program",
            OpenError::NotFound => "not-found",
            OpenError::Failed => "failed",
            OpenError::InvalidUrl => "invalid-url",
        })
    }
}

impl std::error::Error for OpenError {}

/// Whether the file named `name` is one the system would run rather than show.
pub fn is_program(name: &str) -> bool {
    let name = name.rsplit('/').next().unwrap_or(name);
    match name.rfind('.') {
        Some(dot) if dot > 0 => {
            let extension = name[dot + 1..].to_ascii_lowercase();
            PROGRAM_EXTENSIONS.contains(&extension.as_str())
        }
        _ => false,
    }
}

/// The segments of a vault path (`/`-separated, relative), or None when it is none.
fn segments(path: &str) -> Option<Vec<&str>> {
    if path.is_empty() || path.contains('\\') || path.contains(':') || path.contains('\0') {
        return None;
    }
    let segments: Vec<&str> = path.split('/').collect();
    let safe = segments.iter().all(|segment| {
        !segment.is_empty()
            && *segment != "."
            && *segment != ".."
            && matches!(Path::new(segment).components().next(), Some(Component::Normal(_)))
    });
    safe.then_some(segments)
}

/// The file at vault path `path` in the vault folder `root`, which the system may open: a regular file inside the
/// folder, links followed, that is no program.
pub fn vault_file(root: &Path, path: &str) -> Result<PathBuf, OpenError> {
    let segments = segments(path).ok_or(OpenError::InvalidPath)?;
    if is_program(path) {
        return Err(OpenError::Program);
    }
    let root = root.canonicalize().map_err(|_| OpenError::Failed)?;
    let file = segments
        .iter()
        .fold(root.clone(), |folder, segment| folder.join(segment))
        .canonicalize()
        .map_err(|_| OpenError::NotFound)?;
    // A link inside the vault may lead anywhere: only where it leads counts.
    if !file.starts_with(&root) || !file.is_file() {
        return Err(OpenError::NotFound);
    }
    let name = file
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(OpenError::NotFound)?;
    if is_program(name) {
        return Err(OpenError::Program);
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static FOLDERS: AtomicUsize = AtomicUsize::new(0);

    /// A vault folder of its own for one test, removed when dropped.
    struct Vault(PathBuf);

    impl Vault {
        fn new() -> Self {
            let folder = std::env::temp_dir().join(format!(
                "mosaic-open-{}-{}",
                std::process::id(),
                FOLDERS.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(folder.join("vault/attachments")).unwrap();
            fs::write(folder.join("vault/attachments/data.zip"), b"zip").unwrap();
            fs::write(folder.join("outside.txt"), b"not the vault's").unwrap();
            Vault(folder)
        }

        fn root(&self) -> PathBuf {
            self.0.join("vault")
        }
    }

    impl Drop for Vault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn given_a_file_of_the_vault_when_found_then_its_place_in_the_folder_is_answered() {
        // Arrange
        let vault = Vault::new();

        // Act
        let file = vault_file(&vault.root(), "attachments/data.zip");

        // Assert
        assert_eq!(
            file,
            Ok(vault.root().join("attachments/data.zip").canonicalize().unwrap())
        );
    }

    #[test]
    fn given_paths_that_are_no_vault_paths_when_found_then_they_are_refused() {
        // Arrange
        let vault = Vault::new();

        for path in [
            "",
            "../outside.txt",
            "attachments/../../outside.txt",
            "/etc/passwd",
            "./data.zip",
            "a//b",
            "C:\\x",
            "attachments\\data.zip",
        ] {
            // Act
            let file = vault_file(&vault.root(), path);

            // Assert
            assert_eq!(file, Err(OpenError::InvalidPath), "{path}");
        }
    }

    #[test]
    fn given_a_folder_or_nothing_at_the_path_when_found_then_there_is_no_file() {
        // Arrange
        let vault = Vault::new();

        // Act
        let folder = vault_file(&vault.root(), "attachments");
        let missing = vault_file(&vault.root(), "attachments/gone.zip");

        // Assert
        assert_eq!(folder, Err(OpenError::NotFound));
        assert_eq!(missing, Err(OpenError::NotFound));
    }

    #[test]
    fn given_a_program_in_the_vault_when_found_then_it_is_refused() {
        // Arrange
        let vault = Vault::new();
        fs::write(vault.root().join("setup.EXE"), b"MZ").unwrap();

        // Act
        let file = vault_file(&vault.root(), "setup.EXE");

        // Assert
        assert_eq!(file, Err(OpenError::Program));
    }

    #[cfg(unix)]
    #[test]
    fn given_a_link_leading_out_of_the_vault_when_found_then_there_is_no_file() {
        // Arrange
        let vault = Vault::new();
        std::os::unix::fs::symlink(vault.0.join("outside.txt"), vault.root().join("link.txt")).unwrap();

        // Act
        let file = vault_file(&vault.root(), "link.txt");

        // Assert
        assert_eq!(file, Err(OpenError::NotFound));
    }

    #[cfg(unix)]
    #[test]
    fn given_a_link_to_a_program_when_found_then_it_is_refused() {
        // Arrange
        let vault = Vault::new();
        fs::write(vault.root().join("tool.sh"), b"#!/bin/sh").unwrap();
        std::os::unix::fs::symlink(vault.root().join("tool.sh"), vault.root().join("notes.txt")).unwrap();

        // Act
        let file = vault_file(&vault.root(), "notes.txt");

        // Assert
        assert_eq!(file, Err(OpenError::Program));
    }

    #[test]
    fn given_names_when_checked_then_programs_are_told_from_documents() {
        // Assert
        for name in [
            "setup.exe",
            "a/run.BAT",
            "App.AppImage",
            "launch.desktop",
            "tool.py",
            "app.apk",
        ] {
            assert!(is_program(name), "{name}");
        }
        for name in ["data.zip", "paper.pdf", "exe", ".exe", "archive.exe.zip", "README"] {
            assert!(!is_program(name), "{name}");
        }
    }

    #[test]
    fn given_a_failure_when_answered_then_it_is_its_code() {
        // Act
        let codes: Vec<String> = [
            OpenError::InvalidPath,
            OpenError::Program,
            OpenError::NotFound,
            OpenError::Failed,
            OpenError::InvalidUrl,
        ]
        .iter()
        .map(|error| serde_json::to_string(error).unwrap())
        .collect();

        // Assert
        assert_eq!(
            codes,
            [
                "\"invalid-path\"",
                "\"program\"",
                "\"not-found\"",
                "\"failed\"",
                "\"invalid-url\""
            ]
        );
        assert_eq!(OpenError::Program.to_string(), "program");
    }
}
