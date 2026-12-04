//! `google_authorize`: Google Sign-In (UC-03) on Windows and Linux, in the system browser with a loopback redirect
//! (crates/mosaic-loopback). The page builds Google's authorization request (with its state, nonce and PKCE
//! challenge), this command adds the loopback address, opens the browser and answers the query Google redirects back
//! with; the page checks it and exchanges the code. A failure is answered as its code only.

use std::time::Duration;

use mosaic_loopback::{LoopbackError, LoopbackRedirect, with_redirect_uri};
use serde::Serialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// The only page the command sends the browser to: Google's authorization endpoint.
const GOOGLE_AUTHORIZATION_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth?";

/// How long the person has to finish signing in to Google in the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleAuthorization {
    /// The loopback address Google redirected to, which the code exchange names again.
    redirect_uri: String,
    /// The redirect's query: the code and the state, or Google's error.
    query: String,
}

#[tauri::command]
pub async fn google_authorize<R: Runtime>(
    app: AppHandle<R>,
    authorization_url: String,
) -> Result<GoogleAuthorization, LoopbackError> {
    let redirect = LoopbackRedirect::bind()?;
    let redirect_uri = redirect.redirect_uri();
    let url = with_redirect_uri(&authorization_url, &redirect_uri, &[GOOGLE_AUTHORIZATION_ENDPOINT])?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| LoopbackError::Failed)?;
    let query = tauri::async_runtime::spawn_blocking(move || redirect.wait(SIGN_IN_TIMEOUT))
        .await
        .map_err(|_| LoopbackError::Failed)??;
    Ok(GoogleAuthorization { redirect_uri, query })
}
