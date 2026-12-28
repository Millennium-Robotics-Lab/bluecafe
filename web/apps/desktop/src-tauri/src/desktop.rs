use crate::{bridge::Bridge, pack::decode_path, services::Services, store::Result};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    Emitter, Manager,
    async_runtime::spawn_blocking,
    http::{Method, Request, Response, StatusCode, header},
};
use tauri_plugin_dialog::DialogExt;

pub(crate) type State = Mutex<Result<Services>>;

pub(crate) fn with_services<T>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&mut Services) -> Result<T>,
) -> Result<T> {
    let state = app.state::<State>();
    let mut locked = state.lock().map_err(|_| "Desktop service unavailable.")?;
    f(locked.as_mut().map_err(|e| e.clone())?)
}

fn reveal(path: &Path) -> Result<()> {
    crate::store::check_path(path)?;
    if !path.exists() {
        return Err("The selected location no longer exists.".into());
    }
    #[cfg(target_os = "linux")]
    let command = std::process::Command::new("xdg-open")
        .arg(if path.is_dir() {
            path
        } else {
            path.parent().ok_or("Missing containing folder.")?
        })
        .spawn();
    #[cfg(target_os = "macos")]
    let command = std::process::Command::new("open")
        .arg("-R")
        .arg(path)
        .spawn();
    #[cfg(windows)]
    let command = std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", path.display()))
        .spawn();
    let mut child = command.map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn request(app: &tauri::AppHandle, path: &str, method: &str, data: Value) -> Result<Value> {
    match (method, path) {
        #[cfg(feature = "downloader")]
        ("POST", "sync") => crate::sync::request(app, data),
        #[cfg(not(feature = "downloader"))]
        ("POST", "sync") => Ok(Value::Null),
        ("POST", "packs/choose" | "migration/choose" | "library/choose") => {
            let title = match path {
                "packs/choose" => "Choose a prepared BlueCafe pack",
                "migration/choose" => "Choose a BlueCafe profile folder",
                _ => "Choose a cafe library folder",
            };
            let Some(file) = app.dialog().file().set_title(title).blocking_pick_folder() else {
                return Ok(Value::Null);
            };
            let root = file.into_path().map_err(|_| "Choose a local folder.")?;
            with_services(app, |s| match path {
                "packs/choose" => s.select_pack(root),
                "migration/choose" => s.store.preview_migration(Some(root)),
                _ => s
                    .change_library(root, &data)
                    .map(|bound| json!({"bound":bound})),
            })
        }
        ("POST", "files/open" | "files/import") => {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter("Cafe or layout", &["json"])
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let file = file.into_path().map_err(|_| "Choose a local layout.")?;
            with_services(app, |s| s.open_file(file, path == "files/open"))
        }
        ("POST", "files/export") => {
            let png = data["png"].is_string();
            let (filter, ext) = if png {
                ("PNG snapshot", "png")
            } else {
                ("Portable layout", "json")
            };
            let name = data["name"]
                .as_str()
                .filter(|n| !n.contains(['/', '\\', ':', '\0']) && n.ends_with(ext))
                .unwrap_or(if png { "Cafe.png" } else { "Cafe.layout.json" });
            let Some(file) = app
                .dialog()
                .file()
                .add_filter(filter, &[ext])
                .set_file_name(name)
                .blocking_save_file()
            else {
                return Ok(Value::Null);
            };
            let file = file
                .into_path()
                .map_err(|_| "Choose a local destination.")?;
            with_services(app, |s| s.export_file(file, &data))?;
            Ok(json!(true))
        }
        ("POST", "reveal") => {
            let location = with_services(app, |s| match data["cafeId"].as_str() {
                Some(id) => s.store.cafe_path(id),
                None => s.store.cafes_root(),
            })
            .or_else(|_| app.path().app_data_dir().map_err(|e| e.to_string()))?;
            let target = if !location.exists() && data["cafeId"].is_null() {
                app.path().app_data_dir().map_err(|e| e.to_string())?
            } else {
                location
            };
            reveal(&target)?;
            Ok(Value::Null)
        }
        _ => with_services(app, |s| s.request(path, method, data)),
    }
}

#[tauri::command]
async fn editor_request(
    app: tauri::AppHandle,
    path: String,
    method: String,
    data: Value,
) -> Result<Value> {
    spawn_blocking(move || request(&app, &path, &method, data))
        .await
        .map_err(|_| "Desktop operation interrupted.")?
}

#[tauri::command]
fn bridge_ready(app: tauri::AppHandle, ready: bool) -> Result<()> {
    app.try_state::<Bridge>()
        .ok_or("Local agent unavailable.")?
        .ready(ready);
    Ok(())
}
#[tauri::command]
fn bridge_claim(bridge: tauri::State<'_, Bridge>, id: String) -> bool {
    bridge.claim(&id)
}
#[tauri::command]
fn bridge_reply(bridge: tauri::State<'_, Bridge>, id: String, result: Value) {
    bridge.reply(&id, result)
}

fn read_request(
    app: &tauri::AppHandle,
    req: &Request<Vec<u8>>,
) -> std::result::Result<Vec<u8>, StatusCode> {
    if req.method() != Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let (source, path) = decode_path(req.uri().path()).map_err(|_| StatusCode::BAD_REQUEST)?;
    let state = app.state::<State>();
    let services = state
        .lock()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    services
        .as_ref()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .bank
        .resource(source, &path)
        .map_err(|err| match err.kind() {
            std::io::ErrorKind::InvalidData => StatusCode::CONFLICT,
            _ => StatusCode::NOT_FOUND,
        })
}
fn serve(app: &tauri::AppHandle, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let mut response = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if let Some(origin) = req.headers().get(header::ORIGIN) {
        let allowed = matches!(
            origin.as_bytes(),
            b"tauri://localhost" | b"http://tauri.localhost" | b"https://tauri.localhost"
        ) || cfg!(debug_assertions) && origin == "http://127.0.0.1:4873";
        if !allowed {
            return response
                .status(StatusCode::FORBIDDEN)
                .body(Vec::new())
                .unwrap();
        }
        response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    let mime = if req.uri().path().ends_with(".png") {
        "image/png"
    } else {
        "application/json"
    };
    match read_request(app, &req) {
        Ok(bytes) => response.header(header::CONTENT_TYPE, mime).body(bytes),
        Err(status) => response.status(status).body(Vec::new()),
    }
    .expect("valid pack response")
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(crate::updates::Pending::default())
        .setup(|app| {
            let root: PathBuf = app.path().app_data_dir()?;
            let services = Services::new(root.clone());
            let handle = app.handle().clone();
            if services.is_ok()
                && let Ok(bridge) = Bridge::new(&root, move |command| {
                    handle.emit_to("main", "bluecafe-command", command).is_ok()
                })
            {
                app.manage(bridge);
            }
            app.manage(Mutex::new(services));
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
                && let Some(bridge) = webview.try_state::<Bridge>()
            {
                bridge.ready(false);
            }
        })
        .invoke_handler(tauri::generate_handler![
            editor_request,
            bridge_ready,
            bridge_claim,
            bridge_reply,
            crate::updates::updates_configured,
            crate::updates::check_update,
            crate::updates::install_update
        ])
        .register_asynchronous_uri_scheme_protocol("bluecafe-pack", |ctx, request, responder| {
            if ctx.webview_label() != "main" {
                responder.respond(
                    Response::builder()
                        .status(StatusCode::FORBIDDEN)
                        .body(Vec::<u8>::new())
                        .unwrap(),
                );
                return;
            }
            let app = ctx.app_handle().clone();
            spawn_blocking(move || responder.respond(serve(&app, request)));
        })
        .build(tauri::generate_context!())
        .expect("Failed to initialize BlueCafe.")
        .run(|app, event| {
            #[cfg(feature = "downloader")]
            if let tauri::RunEvent::Exit = event {
                crate::sync::cancel();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(bridge) = app.try_state::<Bridge>()
            {
                bridge.shutdown();
            }
        });
}
