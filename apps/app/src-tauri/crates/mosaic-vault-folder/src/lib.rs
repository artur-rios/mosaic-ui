//! The vault folder of the Windows and Linux apps (UC-54 step 2, FR-VK-06): Documents/Mosaic by default, or a folder the
//! User picks, empty or already holding notes. A picked folder is used only once it can be read and written (AF-02),
//! and is kept in a file of the app's own configuration folder, so the shell admits it to the file system scope again at
//! every start, and finds it when it opens a file of the vault (UC-23 AF-03). The page never names a folder to admit:
//! the shell asks the User with the system's dialog.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// The file the chosen folder is kept in, in the app's configuration folder.
pub const KEPT_FILE: &str = "vault-folder.json";

/// A probe file's name: hidden, as the page's own probe is (apps/app/src/platform/vault-folder-check.ts).
const PROBE_PREFIX: &str = ".mosaic-tmp-check-";

/// Whether `folder` is a folder that can be listed, and a file in it written, read back and removed (AF-02).
pub fn usable(folder: &Path) -> bool {
    if !folder.is_dir() || fs::read_dir(folder).is_err() {
        return false;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let probe = folder.join(format!("{PROBE_PREFIX}{}-{nanos}", std::process::id()));
    let content = nanos.to_le_bytes();
    let written = fs::write(&probe, content).is_ok();
    let read = written && fs::read(&probe).is_ok_and(|bytes| bytes == content);
    let removed = fs::remove_file(&probe).is_ok();
    written && read && removed
}

#[derive(Serialize, Deserialize)]
struct Kept {
    format: u32,
    folder: PathBuf,
}

/// The chosen folder, kept in `file` (KEPT_FILE in the app's configuration folder).
pub struct KeptFolder {
    file: PathBuf,
}

impl KeptFolder {
    pub fn new(file: PathBuf) -> Self {
        Self { file }
    }

    /// The folder kept; None when none is, or what is kept cannot be read: the default folder then.
    pub fn load(&self) -> Option<PathBuf> {
        let text = fs::read_to_string(&self.file).ok()?;
        let kept: Kept = serde_json::from_str(&text).ok()?;
        (kept.format == 1 && kept.folder.is_absolute()).then_some(kept.folder)
    }

    /// Keeps `folder`, replacing what was kept.
    pub fn save(&self, folder: &Path) -> io::Result<()> {
        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)?;
        }
        let text = serde_json::to_string(&Kept {
            format: 1,
            folder: folder.to_path_buf(),
        })
        .map_err(io::Error::other)?;
        fs::write(&self.file, text)
    }

    /// Forgets the folder kept: the default folder is the vault folder again.
    pub fn forget(&self) -> io::Result<()> {
        match fs::remove_file(&self.file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// What choosing a folder answered the page: chosen and kept, cancelled, or unusable (AF-02).
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Choice {
    Chosen { folder: String },
    Cancelled,
    Unusable { folder: Option<String> },
}

/// Settles a folder the User picked in the dialog (None when they cancelled): kept in `kept` once usable.
pub fn settle(picked: Option<PathBuf>, kept: &KeptFolder) -> Choice {
    let Some(folder) = picked else {
        return Choice::Cancelled;
    };
    let shown = folder.to_string_lossy().into_owned();
    if !folder.is_absolute() || !usable(&folder) || kept.save(&folder).is_err() {
        return Choice::Unusable { folder: Some(shown) };
    }
    Choice::Chosen { folder: shown }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("mosaic-vault-folder-{name}-{}-{nanos}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn given_a_folder_that_can_be_read_and_written_when_checked_then_it_is_usable_and_nothing_is_left() {
        // Arrange
        let folder = TempDir::new("usable");
        fs::write(folder.0.join("Obsidian note.md"), "# Note").unwrap();

        // Act
        let usable = usable(&folder.0);

        // Assert
        assert!(usable);
        let names: Vec<_> = fs::read_dir(&folder.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("Obsidian note.md")]);
    }

    #[test]
    fn given_a_path_that_is_not_a_folder_when_checked_then_it_is_not_usable() {
        // Arrange
        let folder = TempDir::new("file");
        let file = folder.0.join("note.md");
        fs::write(&file, "text").unwrap();

        // Act + Assert
        assert!(!usable(&file));
        assert!(!usable(&folder.0.join("missing")));
    }

    #[cfg(unix)]
    #[test]
    fn given_a_folder_that_cannot_be_written_when_checked_then_it_is_not_usable() {
        use std::os::unix::fs::PermissionsExt;
        // Arrange
        let folder = TempDir::new("read-only");
        fs::set_permissions(&folder.0, fs::Permissions::from_mode(0o555)).unwrap();
        // Root writes anywhere: the check is meaningless there.
        let writable_anyway = fs::write(folder.0.join("probe"), "x").is_ok();

        // Act
        let usable = usable(&folder.0);

        // Assert
        fs::set_permissions(&folder.0, fs::Permissions::from_mode(0o755)).unwrap();
        if !writable_anyway {
            assert!(!usable);
        }
    }

    #[test]
    fn given_a_folder_saved_when_loaded_then_it_is_the_folder_and_forgetting_it_leaves_none() {
        // Arrange
        let config = TempDir::new("config");
        let kept = KeptFolder::new(config.0.join("nested").join(KEPT_FILE));
        let folder = TempDir::new("chosen");

        // Act
        kept.save(&folder.0).unwrap();
        let loaded = kept.load();
        kept.forget().unwrap();

        // Assert
        assert_eq!(loaded, Some(folder.0.clone()));
        assert_eq!(kept.load(), None);
        kept.forget().unwrap();
    }

    #[test]
    fn given_something_else_kept_when_loaded_then_there_is_no_folder() {
        // Arrange
        let config = TempDir::new("garbage");
        let file = config.0.join(KEPT_FILE);
        let kept = KeptFolder::new(file.clone());

        // Act + Assert
        fs::write(&file, "not json").unwrap();
        assert_eq!(kept.load(), None);
        fs::write(&file, r#"{"format":1,"folder":"relative/path"}"#).unwrap();
        assert_eq!(kept.load(), None);
        fs::write(&file, r#"{"format":2,"folder":"/abs"}"#).unwrap();
        assert_eq!(kept.load(), None);
    }

    #[test]
    fn given_a_usable_folder_picked_when_settled_then_it_is_chosen_and_kept() {
        // Arrange
        let config = TempDir::new("settle-config");
        let kept = KeptFolder::new(config.0.join(KEPT_FILE));
        let folder = TempDir::new("settle-chosen");

        // Act
        let choice = settle(Some(folder.0.clone()), &kept);

        // Assert
        assert_eq!(
            choice,
            Choice::Chosen {
                folder: folder.0.to_string_lossy().into_owned()
            }
        );
        assert_eq!(kept.load(), Some(folder.0.clone()));
    }

    #[test]
    fn given_an_unusable_folder_picked_when_settled_then_it_is_unusable_and_not_kept() {
        // Arrange
        let config = TempDir::new("settle-unusable");
        let kept = KeptFolder::new(config.0.join(KEPT_FILE));
        let missing = config.0.join("missing");

        // Act
        let choice = settle(Some(missing.clone()), &kept);

        // Assert
        assert_eq!(
            choice,
            Choice::Unusable {
                folder: Some(missing.to_string_lossy().into_owned())
            }
        );
        assert_eq!(kept.load(), None);
    }

    #[test]
    fn given_the_dialog_cancelled_when_settled_then_it_is_cancelled() {
        // Arrange
        let config = TempDir::new("settle-cancel");
        let kept = KeptFolder::new(config.0.join(KEPT_FILE));

        // Act + Assert
        assert_eq!(settle(None, &kept), Choice::Cancelled);
    }

    #[test]
    fn given_a_choice_when_serialized_then_the_page_reads_its_kind_and_folder() {
        // Act
        let chosen = serde_json::to_string(&Choice::Chosen {
            folder: "/home/ada/Notes".into(),
        })
        .unwrap();
        let cancelled = serde_json::to_string(&Choice::Cancelled).unwrap();
        let unusable = serde_json::to_string(&Choice::Unusable { folder: None }).unwrap();

        // Assert
        assert_eq!(chosen, r#"{"kind":"chosen","folder":"/home/ada/Notes"}"#);
        assert_eq!(cancelled, r#"{"kind":"cancelled"}"#);
        assert_eq!(unusable, r#"{"kind":"unusable","folder":null}"#);
    }
}
