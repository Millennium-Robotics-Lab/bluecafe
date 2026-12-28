//! The build embeds the feed and verification key. Neither is supplied by
//! the webview. Unsigned local builds never contact a default endpoint.
use serde_json::{Value, json};
use std::{sync::Mutex, time::Duration};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[tauri::command]
pub fn updates_configured() -> bool {
    option_env!("BLUECAFE_UPDATE_FEED").is_some()
        && option_env!("BLUECAFE_UPDATE_PUBLIC_KEY").is_some()
}

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<Value, String> {
    let (Some(endpoint), Some(key)) = (
        option_env!("BLUECAFE_UPDATE_FEED"),
        option_env!("BLUECAFE_UPDATE_PUBLIC_KEY"),
    ) else {
        return Err(
            "App updates are not configured for this build. Install a signed release manually."
                .into(),
        );
    };
    let url = tauri::Url::parse(endpoint).map_err(|_| "Invalid release feed.")?;
    if url.scheme() != "https" || url.host_str().is_none() || key.trim().is_empty() {
        return Err("Missing a trusted HTTPS release feed or public key.".into());
    }
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .pubkey(key.trim())
        .timeout(Duration::from_secs(60))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version > current
        })
        .configure_client(|c| c.https_only(true))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|_| "Could not check for updates. Check your connection and retry.")?;
    if let Some(u) = &update
        && u.download_url.scheme() != "https"
    {
        return Err("The update download must use HTTPS.".into());
    }
    let info = update
        .as_ref()
        .map(|u| json!({"version":u.version,"notes":u.body}));
    *app.state::<Pending>()
        .0
        .lock()
        .map_err(|_| "Update unavailable.")? = update;
    Ok(info.unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    version: String,
    document_id: String,
    revision: u64,
) -> Result<(), String> {
    #[cfg(feature = "downloader")]
    if crate::sync::running() {
        return Err("Wait for the asset operation to finish.".into());
    }
    let update = app
        .state::<Pending>()
        .0
        .lock()
        .map_err(|_| "Update unavailable.")?
        .take()
        .filter(|u| u.version == version)
        .ok_or("The available version changed. Check again.")?;
    let mut received = 0u64;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                let _ = app.emit_to(
                    "main",
                    "update-progress",
                    json!({"received":received,"total":total}),
                );
            },
            || {},
        )
        .await
        .map_err(|_| "Download or signature verification failed. Check again to retry.")?;
    // Keep recovery through verification. Some installers exit the process
    // immediately, so complete the user's Save or Discard before handing off.
    crate::desktop::with_services(&app, |s| s.store.remove_recovery(&document_id, revision))?;
    update
        .install(bytes)
        .map_err(|_| "Installation failed. Keep your current installer and retry.")?;
    app.request_restart();
    Ok(())
}
