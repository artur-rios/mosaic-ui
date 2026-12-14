//! `dropbox_authorize`: connecting Dropbox (UC-57) in the installed apps, in the system browser with a loopback
//! redirect (crates/mosaic-loopback) on the fixed port Dropbox's console registers: Dropbox matches a redirect address
//! exactly, port included. The page builds Dropbox's authorization request (with its state and PKCE challenge), this
//! command adds the loopback address, opens the browser and answers the query Dropbox redirects back with; the page
//! checks it and exchanges the code. A failure is answered as its code only: `port-taken` when another program holds
//! the port.

use std::time::Duration;

use mosaic_loopback::{LoopbackError, LoopbackRedirect, with_redirect_uri};
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// The only page the command sends the browser to: Dropbox's authorization page.
const DROPBOX_AUTHORIZATION_PAGE: &str = "https://www.dropbox.com/oauth2/authorize?";

/// The loopback port registered in Dropbox's console, as `http://127.0.0.1:53917/` (the page's DROPBOX_LOOPBACK_PORT).
const DROPBOX_LOOPBACK_PORT: u16 = 53917;

/// How long the person has to finish connecting Dropbox in the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[tauri::command]
pub async fn dropbox_authorize<R: Runtime>(
    app: AppHandle<R>,
    authorization_url: String,
) -> Result<String, LoopbackError> {
    let redirect = LoopbackRedirect::bind_port(DROPBOX_LOOPBACK_PORT)?;
    let url = with_redirect_uri(
        &authorization_url,
        &redirect.redirect_uri(),
        &[DROPBOX_AUTHORIZATION_PAGE],
    )?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| LoopbackError::Failed)?;
    tauri::async_runtime::spawn_blocking(move || redirect.wait(SIGN_IN_TIMEOUT))
        .await
        .map_err(|_| LoopbackError::Failed)?
}
