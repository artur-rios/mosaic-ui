//! Which of Paddle's own pages the installed apps open in the system's browser, besides its checkout ([`crate::checkout`]):
//! the customer portal, whose links the server answers for the account's subscription (UC-74 step 1), and Paddle's buyer
//! support site, where a refund is asked of Paddle (UC-74 AF-02). The page checks a portal link first (@mosaic/core's
//! isPortalUrl); the shell checks it again rather than trust the page: an `https` address whose host is exactly one of
//! the page's hosts, with no port, no user name or password, printable and bounded. No other scheme is ever opened.

use crate::OpenError;

/// The longest address opened: a portal link carries a long token, still far shorter than this.
const MAX_LENGTH: usize = 4096;

/// The hosts of Paddle's customer portal, live and sandbox (@mosaic/core's PADDLE_PORTAL_HOSTS lists the same).
pub const PORTAL_HOSTS: &[&str] = &["customer-portal.paddle.com", "sandbox-customer-portal.paddle.com"];

/// The host of Paddle's buyer support site (@mosaic/core's PADDLE_BUYER_SUPPORT_URL).
pub const BUYER_SUPPORT_HOSTS: &[&str] = &["paddle.net"];

/// `url` when it is an `https` address on exactly one of `hosts`; `invalid-url` otherwise.
fn on_hosts<'a>(url: &'a str, hosts: &[&str]) -> Result<&'a str, OpenError> {
    let printable = url.bytes().all(|byte| byte.is_ascii_graphic() && byte != b'\\');
    if url.len() > MAX_LENGTH || !printable {
        return Err(OpenError::InvalidUrl);
    }
    let rest = url.strip_prefix("https://").ok_or(OpenError::InvalidUrl)?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    if hosts.contains(&&rest[..end]) {
        Ok(url)
    } else {
        Err(OpenError::InvalidUrl)
    }
}

/// `url` when the installed apps may open it as Paddle's customer portal; `invalid-url` otherwise.
pub fn portal_url(url: &str) -> Result<&str, OpenError> {
    on_hosts(url, PORTAL_HOSTS)
}

/// `url` when the installed apps may open it as Paddle's buyer support site; `invalid-url` otherwise.
pub fn buyer_support_url(url: &str) -> Result<&str, OpenError> {
    on_hosts(url, BUYER_SUPPORT_HOSTS)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "/cpl_01j7zbyqs3vah3aafp4jf62qaw?action=cancel_subscription&subscription_id=sub_01hv8x29kz0t586xy6zn1a62ny&token=pga_eyJhbGciOiJFZERTQSJ9.eyJ";

    #[test]
    fn given_a_portal_link_when_checked_then_it_is_opened() {
        // Arrange
        let addresses = [
            format!("https://customer-portal.paddle.com{LINK}"),
            format!("https://sandbox-customer-portal.paddle.com{LINK}"),
            "https://customer-portal.paddle.com".to_owned(),
            format!("https://customer-portal.paddle.com{LINK}#top"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(portal_url(address), Ok(address.as_str()), "{address}");
        }
    }

    #[test]
    fn given_another_scheme_when_a_portal_link_is_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            format!("http://customer-portal.paddle.com{LINK}"),
            format!("HTTPS://customer-portal.paddle.com{LINK}"),
            format!("file://customer-portal.paddle.com{LINK}"),
            "javascript:alert(1)//customer-portal.paddle.com".to_owned(),
            format!("//customer-portal.paddle.com{LINK}"),
            format!("mosaic://customer-portal.paddle.com{LINK}"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(portal_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_another_host_when_a_portal_link_is_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            format!("https://evil.example{LINK}"),
            format!("https://customer-portal.paddle.com.evil.example{LINK}"),
            format!("https://evil-customer-portal.paddle.com{LINK}"),
            format!("https://Customer-Portal.paddle.com{LINK}"),
            format!("https://customer-portal.paddle.com.{LINK}"),
            format!("https://paddle.com{LINK}"),
            format!("https://paddle.net{LINK}"),
            format!("https://customer-portal.paddle.com:8443{LINK}"),
            format!("https://user:secret@customer-portal.paddle.com{LINK}"),
            format!("https://customer-portal.paddle.com@evil.example{LINK}"),
            format!("https://customer-portal.paddle.com\\@evil.example{LINK}"),
            format!("https://[::1]{LINK}"),
            format!("https://{LINK}"),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(portal_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_an_odd_or_long_portal_link_when_checked_then_it_is_never_opened() {
        // Arrange
        let addresses = [
            format!("https://customer-portal.paddle.com/check out{LINK}"),
            format!("https://customer-portal.paddle.com/\n{LINK}"),
            format!("https://customer-portal.paddle.com/ä{LINK}"),
            format!("https://customer-portal.paddle.com{LINK}{}", "a".repeat(MAX_LENGTH)),
        ];

        // Act and assert
        for address in &addresses {
            assert_eq!(portal_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }

    #[test]
    fn given_paddles_buyer_support_site_when_checked_then_it_alone_is_opened() {
        // Arrange
        let opened = ["https://paddle.net", "https://paddle.net/"];
        let refused = [
            "http://paddle.net",
            "https://www.paddle.net",
            "https://paddle.net.evil.example",
            "https://evil-paddle.net",
            "https://paddle.net:8443",
            "https://user@paddle.net",
            "https://customer-portal.paddle.com/cpl_1",
            "https://paddle.com",
        ];

        // Act and assert
        for address in opened {
            assert_eq!(buyer_support_url(address), Ok(address), "{address}");
        }
        for address in refused {
            assert_eq!(buyer_support_url(address), Err(OpenError::InvalidUrl), "{address}");
        }
    }
}
