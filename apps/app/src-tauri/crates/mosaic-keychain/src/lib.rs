//! The device's secrets in the OS keychain (Technology Stack Document §3.1): the unlocked vault key, the device's
//! keys and its session. keyring-core with one store per platform: Windows Credential Manager, the Linux Secret
//! Service and the Android Keystore. The app's commands (`secure_get`, `secure_set`, `secure_delete`) forward here.
//!
//! A failure is answered as a code, never with the keychain's own message, which could quote what it was given.
//! Where there is no keychain (Linux without a Secret Service), the code is `unavailable`: the app says so rather
//! than keeping a key in plain text.

use std::fmt;
use std::sync::Arc;

use keyring_core::{CredentialStore, Entry, Error};
use serde::Serialize;

/// The service every Mosaic secret is stored under: the app's identifier.
pub const SERVICE: &str = "com.arturrios.mosaic";

/// The longest name a secret may have.
pub const MAX_NAME_LENGTH: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum KeychainError {
    /// There is no keychain to use on this system.
    Unavailable,
    /// The name is not one Mosaic gives a secret.
    InvalidName,
    /// The keychain answered with an error.
    Failed,
}

impl fmt::Display for KeychainError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            KeychainError::Unavailable => "unavailable",
            KeychainError::InvalidName => "invalid-name",
            KeychainError::Failed => "failed",
        })
    }
}

impl std::error::Error for KeychainError {}

pub struct Keychain {
    store: Arc<CredentialStore>,
    service: String,
}

impl Keychain {
    pub fn new(store: Arc<CredentialStore>, service: impl Into<String>) -> Self {
        Keychain {
            store,
            service: service.into(),
        }
    }

    /// The secret stored under `name`, or `None` when there is none.
    pub fn get(&self, name: &str) -> Result<Option<String>, KeychainError> {
        match self.entry(name)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(classify(&error)),
        }
    }

    /// Stores `secret` under `name`, replacing any secret already there.
    pub fn set(&self, name: &str, secret: &str) -> Result<(), KeychainError> {
        self.entry(name)?.set_password(secret).map_err(|error| classify(&error))
    }

    /// Removes the secret under `name`; answers whether there was one.
    pub fn delete(&self, name: &str) -> Result<bool, KeychainError> {
        match self.entry(name)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(Error::NoEntry) => Ok(false),
            Err(error) => Err(classify(&error)),
        }
    }

    fn entry(&self, name: &str) -> Result<Entry, KeychainError> {
        if !is_valid_name(name) {
            return Err(KeychainError::InvalidName);
        }
        Entry::new_in_store(&self.store, &self.service, name).map_err(|error| classify(&error))
    }
}

/// The names Mosaic gives its secrets: letters, digits and `-`, `_`, `.`, `:`, at most MAX_NAME_LENGTH of them.
fn is_valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_LENGTH
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte))
}

fn classify(error: &Error) -> KeychainError {
    match error {
        Error::NoStorageAccess(_) | Error::NoDefaultStore => KeychainError::Unavailable,
        _ => KeychainError::Failed,
    }
}

/// The keychain of the platform the app runs on, or `Unavailable` when there is none: on Linux, when no Secret
/// Service answers on the session bus within five seconds.
pub fn platform_store() -> Result<Arc<CredentialStore>, KeychainError> {
    #[cfg(target_os = "windows")]
    let store: keyring_core::Result<Arc<CredentialStore>> =
        windows_native_keyring_store::Store::new().map(|store| store as Arc<CredentialStore>);
    #[cfg(target_os = "linux")]
    let store: keyring_core::Result<Arc<CredentialStore>> =
        dbus_secret_service_keyring_store::Store::new_with_configuration(&std::collections::HashMap::from([(
            "connect-timeout",
            "5",
        )]))
        .map(|store| store as Arc<CredentialStore>);
    // Tauri initializes ndk-context, which the Android store reads (its README).
    #[cfg(target_os = "android")]
    let store: keyring_core::Result<Arc<CredentialStore>> =
        android_native_keyring_store::Store::new().map(|store| store as Arc<CredentialStore>);
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "android")))]
    let store: keyring_core::Result<Arc<CredentialStore>> = Err(Error::NoDefaultStore);

    store.map_err(|_| KeychainError::Unavailable)
}

#[cfg(test)]
mod tests {
    use keyring_core::mock;

    use super::*;

    fn keychain() -> (Keychain, Arc<mock::Store>) {
        let store = mock::Store::new().expect("a mock store");
        (Keychain::new(store.clone(), SERVICE), store)
    }

    /// Makes the mock fail the next call on `name` with `error`.
    fn fail_next(store: &Arc<mock::Store>, name: &str, error: Error) {
        let shared: Arc<CredentialStore> = store.clone();
        let entry = Entry::new_in_store(&shared, SERVICE, name).expect("an entry");
        let credential: &mock::Cred = entry.as_any().downcast_ref().expect("a mock credential");
        credential.set_error(error);
    }

    #[test]
    fn given_no_secret_under_a_name_when_read_then_answers_none() {
        // Arrange
        let (keychain, _) = keychain();

        // Act
        let secret = keychain.get("vault-key");

        // Assert
        assert_eq!(secret, Ok(None));
    }

    #[test]
    fn given_a_stored_secret_when_read_then_answers_it() {
        // Arrange
        let (keychain, _) = keychain();
        keychain.set("vault-key", "c2VjcmV0").expect("stored");

        // Act
        let secret = keychain.get("vault-key");

        // Assert
        assert_eq!(secret, Ok(Some("c2VjcmV0".to_string())));
    }

    #[test]
    fn given_a_stored_secret_when_set_again_then_answers_the_new_one() {
        // Arrange
        let (keychain, _) = keychain();
        keychain.set("device-session", "first").expect("stored");

        // Act
        keychain.set("device-session", "second").expect("replaced");

        // Assert
        assert_eq!(keychain.get("device-session"), Ok(Some("second".to_string())));
    }

    #[test]
    fn given_a_stored_secret_when_deleted_then_answers_true_and_it_is_gone() {
        // Arrange
        let (keychain, _) = keychain();
        keychain.set("vault-key", "secret").expect("stored");

        // Act
        let deleted = keychain.delete("vault-key");

        // Assert
        assert_eq!(deleted, Ok(true));
        assert_eq!(keychain.get("vault-key"), Ok(None));
    }

    #[test]
    fn given_no_secret_when_deleted_then_answers_false() {
        // Arrange
        let (keychain, _) = keychain();

        // Act
        let deleted = keychain.delete("vault-key");

        // Assert
        assert_eq!(deleted, Ok(false));
    }

    #[test]
    fn given_a_name_mosaic_never_gives_when_used_then_refuses_it() {
        // Arrange
        let (keychain, _) = keychain();
        let too_long = "a".repeat(MAX_NAME_LENGTH + 1);

        // Act
        let results = [
            keychain.get(""),
            keychain.get("../escape"),
            keychain.get("with space"),
            keychain.get(&too_long),
        ];

        // Assert
        for result in results {
            assert_eq!(result, Err(KeychainError::InvalidName));
        }
        assert_eq!(keychain.set("a/b", "x"), Err(KeychainError::InvalidName));
        assert_eq!(keychain.delete(""), Err(KeychainError::InvalidName));
    }

    #[test]
    fn given_the_longest_name_when_used_then_accepts_it() {
        // Arrange
        let (keychain, _) = keychain();
        let longest = "k".repeat(MAX_NAME_LENGTH);

        // Act
        let stored = keychain.set(&longest, "secret");

        // Assert
        assert_eq!(stored, Ok(()));
        assert_eq!(keychain.get(&longest), Ok(Some("secret".to_string())));
    }

    #[test]
    fn given_no_access_to_the_keychain_when_used_then_answers_unavailable() {
        // Arrange
        let (keychain, store) = keychain();
        fail_next(&store, "vault-key", Error::NoStorageAccess("no Secret Service".into()));

        // Act
        let secret = keychain.get("vault-key");

        // Assert
        assert_eq!(secret, Err(KeychainError::Unavailable));
    }

    #[test]
    fn given_a_keychain_failure_when_used_then_answers_failed_without_its_message() {
        // Arrange
        let (keychain, store) = keychain();
        fail_next(&store, "vault-key", Error::BadEncoding(b"the-secret".to_vec()));
        fail_next(&store, "device-session", Error::PlatformFailure("locked".into()));

        // Act
        let read = keychain.get("vault-key");
        let written = keychain.set("device-session", "secret");

        // Assert
        assert_eq!(read, Err(KeychainError::Failed));
        assert_eq!(written, Err(KeychainError::Failed));
    }

    #[test]
    fn given_a_failure_while_deleting_when_deleted_then_answers_it() {
        // Arrange
        let (keychain, store) = keychain();
        fail_next(&store, "vault-key", Error::NoStorageAccess("locked".into()));

        // Act
        let deleted = keychain.delete("vault-key");

        // Assert
        assert_eq!(deleted, Err(KeychainError::Unavailable));
    }

    #[test]
    fn given_an_error_when_serialized_then_is_its_code() {
        // Act
        let codes = [
            KeychainError::Unavailable,
            KeychainError::InvalidName,
            KeychainError::Failed,
        ]
        .map(|error| (serde_json::to_string(&error).expect("serialized"), error.to_string()));

        // Assert
        assert_eq!(
            codes,
            [
                ("\"unavailable\"".to_string(), "unavailable".to_string()),
                ("\"invalid-name\"".to_string(), "invalid-name".to_string()),
                ("\"failed\"".to_string(), "failed".to_string()),
            ]
        );
    }
}
