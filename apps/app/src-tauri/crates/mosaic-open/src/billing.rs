//! Which address of the payment provider's the installed apps open in the system's browser: its hosted checkout
//! (UC-72 step 3) and its customer area (UC-74 step 1). The server answers them, and the page checks them first
//! (@mosaic/core's isBillingUrl); the shell checks again rather than trust the page: an `https` address, with no user
//! name or password, on a host name (no IP address), printable, without spaces or backslashes. Its host is the
//! operator's setting, so it is not checked against a list. No other scheme is ever opened: not `http`, not `file`,
//! not a program.

use crate::OpenError;

/// The longest address opened: a customer-area link carries a token, and is still far shorter.
const MAX_LENGTH: usize = 4096;

/// A host name's label: letters, digits and inner hyphens, 1 to 63 of them.
fn is_label(label: &str) -> bool {
    (1..=63).contains(&label.len())
        && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        && !label.starts_with('-')
        && !label.ends_with('-')
}

/// `host` or `host:port`, with no user name or password, and a host name rather than an IP address.
fn is_authority(authority: &str) -> bool {
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    let port_ok =
        port.is_none_or(|port| (1..=5).contains(&port.len()) && port.bytes().all(|byte| byte.is_ascii_digit()));
    let address = host.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.');
    port_ok && !host.is_empty() && !address && host.len() <= 253 && host.split('.').all(is_label)
}

/// `url` when the installed apps may open it as the checkout or the customer area; `invalid-url` otherwise.
pub fn billing_url(url: &str) -> Result<&str, OpenError> {
    let printable = url.bytes().all(|byte| byte.is_ascii_graphic() && byte != b'\\');
    if url.len() > MAX_LENGTH || !printable {
        return Err(OpenError::InvalidUrl);
    }
    let rest = url.strip_prefix("https://").ok_or(OpenError::InvalidUrl)?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    if is_authority(&rest[..end]) {
        Ok(url)
    } else {
        Err(OpenError::InvalidUrl)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn given_the_checkout_or_the_customer_area_when_checked_then_it_is_opened() {
        // Arrange
        let addresses = [
            "https://moneta.example.com/checkout/chk_7Qm2kVxN".to_owned(),
            "https://pay.example.com:8443/customer/session/sl_abc?return=1#top".to_owned(),
            "https://moneta.e2e.test/customer/session/sl_9f3a".to_owned(),
            format!("https://moneta.example.com/customer/session/{}", "a".repeat(3000)),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(billing_url(address), Ok(address.as_str()), "{address}");
        }
    }

    #[test]
    fn given_another_scheme_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            "http://moneta.example.com/checkout/chk_1",
            "http://127.0.0.1:4183/checkout/chk_1",
            "HTTPS://moneta.example.com/checkout/chk_1",
            "file:///etc/passwd",
            "javascript:alert(1)//moneta.example.com",
            "mosaic://checkout/chk_1",
            "//moneta.example.com/checkout/chk_1",
        ];

        // Act and assert
        for address in addresses {
            assert_eq!(billing_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_a_user_name_an_address_or_an_odd_host_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            "https://user:secret@moneta.example.com/checkout/chk_1",
            "https://moneta.example.com@evil.example/checkout/chk_1",
            "https://203.0.113.7/checkout/chk_1",
            "https://203.0.113.7:8443/checkout/chk_1",
            "https://[::1]/checkout/chk_1",
            "https:///checkout/chk_1",
            "https://-bad.example.com/",
            "https://moneta.example.com:99999x/",
            "https://moneta.example.com\\@evil/",
            "https://moneta.example.com/check out",
            "https://moneta.example.com/\n",
            "https://monéta.example.com/",
        ];

        // Act and assert
        for address in addresses {
            assert_eq!(billing_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_an_address_past_the_limit_when_checked_then_it_is_never_opened() {
        // Arrange
        let address = format!("https://moneta.example.com/customer/session/{}", "a".repeat(4096));

        // Act and assert
        assert_eq!(billing_url(&address), Err(OpenError::InvalidUrl));
    }
}
