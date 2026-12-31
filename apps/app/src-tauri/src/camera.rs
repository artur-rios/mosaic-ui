//! The camera of the pairing screen (UC-11 step 3) on Linux, where the page reads the other device's QR code with
//! `getUserMedia`, as the web version does. WebKitGTK keeps media capture off, and has no prompt of its own: a request
//! the shell does not answer is refused. So the shell turns capture on for the app's windows, and answers a request
//! for the camera itself: allowed for the app's own page, which opens it only when the User chooses to scan. The
//! microphone, the screen and every other request are left to WebKitGTK, which refuses them, as before. Windows needs
//! none of this (WebView2 asks the User itself), and Android scans through the barcode scanner plugin.

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, Runtime, Url, Webview};
use webkit2gtk::{SettingsExt, WebViewExt};

/// Whether `url` is a page of the app itself: its own build, which the shell serves as `tauri://localhost`, or,
/// while developing, the dev server's (`dev_url`).
fn is_app_page(url: &Url, dev_url: Option<&Url>) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || dev_url.is_some_and(|dev| url.origin() == dev.origin())
}

/// Answers a web view's permission request: the camera for the app's own page, and nothing else.
pub fn answer<R: Runtime>(webview: Webview<R>, kind: PermissionKind) -> PermissionResponse {
    let dev_url = if tauri::is_dev() {
        webview.config().build.dev_url.as_ref()
    } else {
        None
    };
    match kind {
        PermissionKind::Camera if webview.url().is_ok_and(|url| is_app_page(&url, dev_url)) => {
            PermissionResponse::Allow
        }
        _ => PermissionResponse::Default,
    }
}

/// Turns media capture on in the app's windows, so the page has `navigator.mediaDevices` at all.
pub fn enable<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    for window in app.webview_windows().values() {
        window.with_webview(|webview| {
            if let Some(settings) = webview.inner().settings() {
                settings.set_enable_media_stream(true);
            }
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_app_page;
    use tauri::Url;

    fn url(address: &str) -> Url {
        Url::parse(address).expect("a URL")
    }

    #[test]
    fn given_the_apps_own_build_when_asked_then_it_is_the_apps_page() {
        assert!(is_app_page(&url("tauri://localhost/pair"), None));
    }

    #[test]
    fn given_another_site_or_another_scheme_when_asked_then_it_is_not_the_apps_page() {
        assert!(!is_app_page(&url("https://example.com/pair"), None));
        assert!(!is_app_page(&url("tauri://example.com/pair"), None));
        assert!(!is_app_page(&url("http://localhost:1420/pair"), None));
        assert!(!is_app_page(&url("about:blank"), None));
    }

    #[test]
    fn given_the_dev_server_when_developing_then_it_is_the_apps_page_and_no_other_port_is() {
        let dev = url("http://localhost:1420");
        assert!(is_app_page(&url("http://localhost:1420/pair"), Some(&dev)));
        assert!(!is_app_page(&url("http://localhost:8080/pair"), Some(&dev)));
        assert!(!is_app_page(&url("https://example.com/"), Some(&dev)));
    }
}
