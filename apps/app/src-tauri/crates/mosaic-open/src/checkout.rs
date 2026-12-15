//! Which address of Paddle's checkout the installed apps open in the system's browser (UC-72 step 3). The server
//! answers it, and the page checks it first (@mosaic/core's isCheckoutUrl); the shell checks it again rather than trust
//! the page: an `https` address, with no user name or password, a plain host name, and exactly one `_ptxn` that is a
//! Paddle transaction identifier. No other scheme is ever opened: not `http`, not `file`, not a program.

use crate::OpenError;

/// The longest address opened: Paddle's checkout addresses are far shorter.
const MAX_LENGTH: usize = 2048;

/// Paddle's transaction identifiers: `txn_` and 26 lowercase letters and digits.
fn is_transaction_id(value: &str) -> bool {
    value.len() == 30
        && value.starts_with("txn_")
        && value[4..]
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

/// A host name's label: letters, digits and inner hyphens, 1 to 63 of them.
fn is_label(label: &str) -> bool {
    (1..=63).contains(&label.len())
        && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        && !label.starts_with('-')
        && !label.ends_with('-')
}

/// `host` or `host:port`, with no user name or password and no IP literal in brackets.
fn is_authority(authority: &str) -> bool {
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    let port_ok =
        port.is_none_or(|port| (1..=5).contains(&port.len()) && port.bytes().all(|byte| byte.is_ascii_digit()));
    port_ok && !host.is_empty() && host.len() <= 253 && host.split('.').all(is_label)
}

/// `url` when the installed apps may open it as Paddle's checkout; `invalid-url` otherwise.
pub fn checkout_url(url: &str) -> Result<&str, OpenError> {
    let printable = url.bytes().all(|byte| byte.is_ascii_graphic() && byte != b'\\');
    if url.len() > MAX_LENGTH || !printable {
        return Err(OpenError::InvalidUrl);
    }
    let rest = url.strip_prefix("https://").ok_or(OpenError::InvalidUrl)?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    if !is_authority(&rest[..end]) {
        return Err(OpenError::InvalidUrl);
    }
    let without_fragment = rest[end..].split('#').next().unwrap_or("");
    let query = without_fragment.split_once('?').map_or("", |(_, query)| query);
    let mut transactions = query.split('&').filter_map(|pair| pair.strip_prefix("_ptxn="));
    match (transactions.next(), transactions.next()) {
        (Some(transaction), None) if is_transaction_id(transaction) => Ok(url),
        _ => Err(OpenError::InvalidUrl),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TXN: &str = "txn_01hv8wptq8987qeep44cyrewp9";

    #[test]
    fn given_a_checkout_address_when_checked_then_it_is_opened() {
        // Arrange
        let addresses = [
            format!("https://mosaic.example.com/checkout?_ptxn={TXN}"),
            format!("https://pay.example.com:8443/?a=1&_ptxn={TXN}&_paction=recovery"),
            format!("https://mosaic.example.com/checkout?_ptxn={TXN}#top"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(checkout_url(address), Ok(address.as_str()), "{address}");
        }
    }

    #[test]
    fn given_another_scheme_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            format!("http://mosaic.example.com/checkout?_ptxn={TXN}"),
            format!("http://127.0.0.1:4182/checkout?_ptxn={TXN}"),
            format!("HTTPS://mosaic.example.com/checkout?_ptxn={TXN}"),
            format!("file:///etc/passwd?_ptxn={TXN}"),
            format!("javascript:alert(1)//?_ptxn={TXN}"),
            format!("mosaic://checkout?_ptxn={TXN}"),
            format!("//mosaic.example.com/checkout?_ptxn={TXN}"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(checkout_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_a_user_name_or_an_odd_host_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            format!("https://user:secret@mosaic.example.com/checkout?_ptxn={TXN}"),
            format!("https://mosaic.example.com@evil.example/checkout?_ptxn={TXN}"),
            format!("https://[::1]/checkout?_ptxn={TXN}"),
            format!("https:///checkout?_ptxn={TXN}"),
            format!("https://-bad.example.com/?_ptxn={TXN}"),
            format!("https://mosaic.example.com:99999x/?_ptxn={TXN}"),
            format!("https://mosaic.example.com\\@evil/?_ptxn={TXN}"),
            format!("https://mosaic.example.com/check out?_ptxn={TXN}"),
            format!("https://mosaic.example.com/\n?_ptxn={TXN}"),
            format!("https://mosäic.example.com/?_ptxn={TXN}"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(checkout_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_no_single_paddle_transaction_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            "https://mosaic.example.com/checkout".to_owned(),
            "https://mosaic.example.com/checkout?_ptxn=".to_owned(),
            "https://mosaic.example.com/checkout?_ptxn=txn_X".to_owned(),
            "https://mosaic.example.com/checkout?_ptxn=TXN_01HV8WPTQ8987QEEP44CYREWP9".to_owned(),
            format!("https://mosaic.example.com/checkout?_ptxn={TXN}&_ptxn={TXN}"),
            format!("https://mosaic.example.com/checkout#?_ptxn={TXN}"),
            format!("https://mosaic.example.com/checkout?x_ptxn={TXN}"),
            format!("https://mosaic.example.com/checkout?_ptxn={TXN}{}", "a".repeat(2048)),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(checkout_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }
}
