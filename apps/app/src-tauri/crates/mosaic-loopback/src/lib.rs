//! The loopback redirect of a sign-in in the system browser (RFC 8252 §7.3), for the installed desktop apps: Google
//! Sign-In (UC-03) and Dropbox (UC-57). The app listens on a port of 127.0.0.1, one the system chooses for Google or
//! the fixed one Dropbox's console registers (its redirect addresses must match exactly, port included), sends the
//! person's browser to the provider's authorization page with that address as its redirect, and reads the one
//! request the provider redirects the browser to: its query holds the authorization code, or why there is none. The
//! app's page then checks the state and exchanges the code; nothing here reads or keeps them.
//!
//! Nothing outside this computer can reach the listener, which answers only one redirect and stops at the deadline.
//! A failure is answered as a code, as the keychain's are.

use std::fmt;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

/// The largest request head read from the browser: a redirect's query is well under this.
const MAX_REQUEST_BYTES: usize = 16 * 1024;

/// How long one connection may take to send its request.
const READ_TIMEOUT: Duration = Duration::from_secs(2);

/// How often the listener looks for a connection while it waits.
const POLL_INTERVAL: Duration = Duration::from_millis(50);

/// The page the browser shows once it is redirected back: the person goes on in the app.
const DONE_PAGE: &str = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Mosaic</title></head>\
<body><p>You can close this tab and go back to Mosaic.</p></body></html>";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LoopbackError {
    /// The browser was never redirected back before the deadline: the person gave up, or closed the page.
    TimedOut,
    /// The authorization page is not one the app signs in through.
    InvalidUrl,
    /// The fixed port is in use by another program: the sign-in cannot be answered on it.
    PortTaken,
    /// The listener, or the browser, could not be used.
    Failed,
}

impl fmt::Display for LoopbackError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            LoopbackError::TimedOut => "timed-out",
            LoopbackError::InvalidUrl => "invalid-url",
            LoopbackError::PortTaken => "port-taken",
            LoopbackError::Failed => "failed",
        })
    }
}

impl std::error::Error for LoopbackError {}

/// A listener on a loopback port, waiting for the provider to redirect the browser to it.
pub struct LoopbackRedirect {
    listener: TcpListener,
    port: u16,
}

impl LoopbackRedirect {
    /// Listens on a port of 127.0.0.1 the system chooses.
    pub fn bind() -> Result<Self, LoopbackError> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| LoopbackError::Failed)?;
        let port = listener.local_addr().map_err(|_| LoopbackError::Failed)?.port();
        Ok(LoopbackRedirect { listener, port })
    }

    /// Listens on `port` of 127.0.0.1, for a provider whose redirect address names it (Dropbox): `PortTaken` when
    /// another program holds it.
    pub fn bind_port(port: u16) -> Result<Self, LoopbackError> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|error| match error.kind() {
            io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied => LoopbackError::PortTaken,
            _ => LoopbackError::Failed,
        })?;
        Ok(LoopbackRedirect { listener, port })
    }

    /// The redirect address to give the provider: the IP literal, as RFC 8252 §7.3 recommends over `localhost`.
    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }

    /// Waits until the browser is redirected back, answering the redirect's query (without its `?`), or until
    /// `timeout` passes. Requests for anything but the redirect, such as a favicon, are answered 404 and ignored.
    pub fn wait(self, timeout: Duration) -> Result<String, LoopbackError> {
        let deadline = Instant::now() + timeout;
        self.listener.set_nonblocking(true).map_err(|_| LoopbackError::Failed)?;
        loop {
            match self.listener.accept() {
                Ok((stream, _)) => {
                    if let Some(query) = answer(stream) {
                        return Ok(query);
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(LoopbackError::TimedOut);
                    }
                    thread::sleep(POLL_INTERVAL);
                }
                Err(_) => return Err(LoopbackError::Failed),
            }
        }
    }
}

/// Reads one request and answers it: the redirect's query when it is the redirect, `None` for anything else.
fn answer(stream: TcpStream) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(READ_TIMEOUT)).ok()?;
    let mut writer = stream.try_clone().ok()?;
    let mut reader = BufReader::new(stream.take(MAX_REQUEST_BYTES as u64));
    let mut request_line = String::new();
    reader.read_line(&mut request_line).ok()?;
    // The rest of the head is read so the browser sees its request taken; its headers are not needed.
    let mut line = String::new();
    while reader.read_line(&mut line).ok()? > 0 && line != "\r\n" && line != "\n" {
        line.clear();
    }
    let query = redirect_query(&request_line);
    let response = match query {
        Some(_) => format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             Cache-Control: no-store\r\nConnection: close\r\n\r\n{DONE_PAGE}",
            DONE_PAGE.len()
        ),
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned(),
    };
    writer.write_all(response.as_bytes()).ok();
    writer.flush().ok();
    query
}

/// The query of a `GET /?…` request line: the provider redirects to the root with a query.
fn redirect_query(request_line: &str) -> Option<String> {
    let mut parts = request_line.split_whitespace();
    let (method, target) = (parts.next()?, parts.next()?);
    let query = target.strip_prefix("/?")?;
    (method == "GET" && !query.is_empty()).then(|| query.to_owned())
}

/// `authorization_url` with `redirect_uri` added to its query, when it starts with one of `allowed`: the app only ever
/// sends the browser to the providers it signs in through.
pub fn with_redirect_uri(
    authorization_url: &str,
    redirect_uri: &str,
    allowed: &[&str],
) -> Result<String, LoopbackError> {
    if !allowed.iter().any(|prefix| authorization_url.starts_with(prefix)) || authorization_url.contains('#') {
        return Err(LoopbackError::InvalidUrl);
    }
    let separator = if authorization_url.contains('?') { '&' } else { '?' };
    Ok(format!(
        "{authorization_url}{separator}redirect_uri={}",
        percent_encode(redirect_uri)
    ))
}

/// Percent-encodes everything but RFC 3986's unreserved characters.
fn percent_encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (byte as char).to_string(),
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOGLE: &str = "https://accounts.google.com/o/oauth2/v2/auth";

    /// Sends `request` to the listener's port, as a browser would, and answers what came back.
    fn browse(port: u16, request: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    fn port_of(redirect: &LoopbackRedirect) -> u16 {
        redirect
            .redirect_uri()
            .trim_start_matches("http://127.0.0.1:")
            .trim_end_matches('/')
            .parse()
            .unwrap()
    }

    #[test]
    fn given_a_listener_when_its_redirect_uri_is_read_then_it_is_the_loopback_ip_and_its_port() {
        // Act
        let redirect = LoopbackRedirect::bind().unwrap();

        // Assert
        assert!(redirect.redirect_uri().starts_with("http://127.0.0.1:"));
        assert!(port_of(&redirect) > 0);
    }

    #[test]
    fn given_the_browser_is_redirected_back_when_waited_for_then_the_query_is_answered_and_the_page_says_go_back() {
        // Arrange
        let redirect = LoopbackRedirect::bind().unwrap();
        let port = port_of(&redirect);
        let browser = thread::spawn(move || {
            browse(
                port,
                "GET /?state=s&code=4%2F0Abc HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: text/html\r\n\r\n",
            )
        });

        // Act
        let query = redirect.wait(Duration::from_secs(5));

        // Assert
        assert_eq!(query, Ok("state=s&code=4%2F0Abc".to_owned()));
        let page = browser.join().unwrap();
        assert!(page.starts_with("HTTP/1.1 200 OK"));
        assert!(page.contains("go back to Mosaic"));
    }

    #[test]
    fn given_other_requests_first_when_waited_for_then_they_are_404_and_the_redirect_is_still_answered() {
        // Arrange
        let redirect = LoopbackRedirect::bind().unwrap();
        let port = port_of(&redirect);
        let browser = thread::spawn(move || {
            let favicon = browse(port, "GET /favicon.ico HTTP/1.1\r\n\r\n");
            let bare = browse(port, "GET / HTTP/1.1\r\n\r\n");
            let posted = browse(port, "POST /?code=c HTTP/1.1\r\n\r\n");
            browse(port, "GET /?error=access_denied&state=s HTTP/1.1\r\n\r\n");
            (favicon, bare, posted)
        });

        // Act
        let query = redirect.wait(Duration::from_secs(5));

        // Assert
        assert_eq!(query, Ok("error=access_denied&state=s".to_owned()));
        let (favicon, bare, posted) = browser.join().unwrap();
        for response in [favicon, bare, posted] {
            assert!(response.starts_with("HTTP/1.1 404"), "{response}");
        }
    }

    #[test]
    fn given_a_free_port_when_bound_to_it_then_the_redirect_uri_names_that_port() {
        // Arrange
        let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();

        // Act
        let redirect = LoopbackRedirect::bind_port(free).unwrap();

        // Assert
        assert_eq!(redirect.redirect_uri(), format!("http://127.0.0.1:{free}/"));
    }

    #[test]
    fn given_another_program_holds_the_port_when_bound_to_it_then_the_port_is_taken() {
        // Arrange
        let other = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = other.local_addr().unwrap().port();

        // Act
        let result = LoopbackRedirect::bind_port(port);

        // Assert
        assert_eq!(result.err(), Some(LoopbackError::PortTaken));
    }

    #[test]
    fn given_no_redirect_when_the_deadline_passes_then_it_timed_out() {
        // Arrange
        let redirect = LoopbackRedirect::bind().unwrap();

        // Act
        let result = redirect.wait(Duration::from_millis(150));

        // Assert
        assert_eq!(result, Err(LoopbackError::TimedOut));
    }

    #[test]
    fn given_an_allowed_authorization_url_when_the_redirect_is_added_then_it_is_percent_encoded_in_the_query() {
        // Act
        let url = with_redirect_uri(
            &format!("{GOOGLE}?client_id=c&state=s"),
            "http://127.0.0.1:5000/",
            &[GOOGLE],
        );

        // Assert
        assert_eq!(
            url,
            Ok(format!(
                "{GOOGLE}?client_id=c&state=s&redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2F"
            ))
        );
    }

    #[test]
    fn given_an_authorization_url_without_a_query_when_the_redirect_is_added_then_it_starts_the_query() {
        // Act
        let url = with_redirect_uri(GOOGLE, "http://127.0.0.1:5000/", &[GOOGLE]);

        // Assert
        assert_eq!(
            url,
            Ok(format!("{GOOGLE}?redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2F"))
        );
    }

    #[test]
    fn given_a_page_of_another_site_when_the_redirect_is_added_then_it_is_refused() {
        // Act
        let other = with_redirect_uri(
            "https://accounts.google.com.example.net/?a=b",
            "http://127.0.0.1:1/",
            &[GOOGLE],
        );
        let fragment = with_redirect_uri(&format!("{GOOGLE}?a=b#c"), "http://127.0.0.1:1/", &[GOOGLE]);

        // Assert
        assert_eq!(other, Err(LoopbackError::InvalidUrl));
        assert_eq!(fragment, Err(LoopbackError::InvalidUrl));
    }

    #[test]
    fn given_each_error_when_serialized_then_it_is_its_code() {
        // Act
        let codes: Vec<String> = [
            LoopbackError::TimedOut,
            LoopbackError::InvalidUrl,
            LoopbackError::PortTaken,
            LoopbackError::Failed,
        ]
        .iter()
        .map(|error| serde_json::to_string(error).unwrap())
        .collect();

        // Assert
        assert_eq!(
            codes,
            ["\"timed-out\"", "\"invalid-url\"", "\"port-taken\"", "\"failed\""]
        );
        assert_eq!(LoopbackError::PortTaken.to_string(), "port-taken");
        assert_eq!(LoopbackError::TimedOut.to_string(), "timed-out");
        assert_eq!(LoopbackError::InvalidUrl.to_string(), "invalid-url");
        assert_eq!(LoopbackError::Failed.to_string(), "failed");
    }
}
