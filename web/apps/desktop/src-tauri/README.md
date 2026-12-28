# BlueCafe desktop

BlueCafe 0.2.0 uses the shared web editor inside Tauri v2. Rust handles files, prepared packs, recovery, migration, local agent access and updates. The installed app needs a WebView with WebGL 2 and a stencil buffer. It does not start an HTTP development server.

Public distribution is on hold. See the [release plan](../../../../docs/DESKTOP-RELEASE-PLAN.md) and [first-run guide](../../../README.md#try-the-desktop-app).

## Build a local test package

Use Node 22.23.4, pnpm 11.25.0 and Rust 1.99.1. Linux needs GLib, GTK 3, WebKitGTK 4.1, librsvg, OpenSSL, AppImage packaging tools and the distribution's development headers. The [manual rehearsal workflow](../../../../.github/workflows/desktop.yml) lists the Ubuntu packages. Windows uses WebView2 and MSVC. macOS uses WKWebView and Xcode command line tools. Support for those platforms still needs validation.

From `web/`, run the following commands on Linux x64.

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/package.mjs appimage
```

Use `rpm,appimage` for both Linux formats. Use `nsis` on Windows or `dmg` on macOS. Find outputs under `apps/desktop/src-tauri/target/release/bundle/`. Start with a clean bundle directory when switching versions or signing modes. The package script expects a fresh frontend build. It checks versions, the resource list, bundled examples, Inter's license and frontend file types. It remaps local build paths and checks the compiled binary.

For development, `pnpm desktop dev` starts Vite on loopback port 4873. Native services run in this mode too. Use an isolated test profile to protect real work. The development app shares the desktop identifier.

## Verify without opening a window

Run the following commands from `web/apps/desktop/src-tauri/`. The first group needs no native UI libraries.

```sh
cargo fmt --all --check
cargo test --locked --no-default-features
cargo clippy --locked --no-default-features --all-targets -- -D warnings
```

Build the frontend before testing the full desktop target. On Linux check the native library versions first.

```sh
pkg-config --modversion glib-2.0 gtk+-3.0 webkit2gtk-4.1 librsvg-2.0
cargo clippy --locked --all-features --all-targets -- -D warnings
cargo test --locked
cargo test --locked --features downloader,custom-protocol --lib
```

Two tests use private fixtures. The pack test requires the original Global 1.93.454564 pack and the local animation fixture. The profile test takes a read-only Unity profile. Run these separately from portable CI.

```sh
BLUECAFE_MIGRATION_FIXTURE="$HOME/.config/unity3d/BlueCafe/BlueCafe" \
  cargo test --release --locked --no-default-features --lib -- --include-ignored --nocapture
```

## Offline smoke test

1. Copy the AppImage outside the checkout. Use a disposable OS user or fresh HOME and XDG directories. Copy a test Unity profile to `$XDG_CONFIG_HOME/unity3d/BlueCafe/BlueCafe` and record hashes. Check that its custom library points to test files.
2. Start a private Xvfb display for automated tests. Disable external networking and leave loopback available to the agent. Stop development servers. If FUSE is unavailable, set `APPIMAGE_EXTRACT_AND_RUN=1` for this test.
3. Launch BlueCafe, review migration and compare the startup cafe. Verify the selected packs. Repeat with an empty profile and the native folder picker.
4. Place item 7 and press R. Use the [agent](../../../README.md#drive-an-open-editor) in the same network namespace and data directory. Test stale revisions, undo and redo. Use **Save a copy**.
5. Export the layout and capture a fixed view. Restart, open the new ID and compare both outputs byte for byte. Compare all source hashes. Test forced exit separately on disposable data.
6. Record the OS, WebView, renderer, package hashes and failures. Repeat with a real mouse and GPU before accepting a platform.

## Black 3D view on Linux

On Fedora 44 with Intel Arc and WebKitGTK 2.54.3, a fresh cache can produce black models even when all pack files verify. A restart with a warm cache can hide the problem. Linux builds now default to `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` before GTK starts. This changes Skia rasterization and leaves WebGL enabled. An existing environment setting takes precedence.

For RPM 0.2.0-1, close BlueCafe and run `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1 bluecafe`. Keep the same cafe and pack.

For regression tests, use a disposable profile with a populated cafe. Start each run with a fresh `XDG_CACHE_HOME` on hardware. Capture the same view with and without the setting. Compare visible textures and colors against a known good capture. A successful capture command alone can still return a black room.

## Native boundaries

The editor calls `editor_request` through [transport.ts](../../editor/src/transport.ts). Native dialogs select paths. An external document receives a process-local token. The writer rechecks the file digest before replacement. A profile lock prevents two sessions from owning the same desktop data. Migration previews are checked again before commit. BlueCafe uses a journal and stores backups in `migration-backups/`.

Pack staging validates files, merges equivalent items and rejects incompatible definitions. Adoption verifies the files again and checks the live document and undo history. The resource protocol accepts GET from the main WebView. It checks source membership and SHA-256 on each read. The Unix reader uses `O_NOFOLLOW`. Windows rejects reparse points. Offline metadata preserves item identities and diagnostics.

The bridge binds to a random loopback port. Keep `agent.json` private. A client with this token can control the active editor. The bridge bounds request size, concurrency and time. It rejects browser origins and routes accepted commands through the shared editor Session. The desktop app needs no Node runtime. The optional development CLI uses Node.

## Assets and privacy

Standard packages contain the editor, application icons, Inter, its license and four layout examples. Users supply prepared packs. BlueCafe reads those files locally. It keeps catalog metadata, paths, backups, preferences, saves and recovery on this device. Never share the profile directory or private evidence.

### Local builds with in-app downloads

The Windows x64 and Linux x64 downloader builds include a private Python runtime and the BlueCafe 0.1.1 Player file `unity default resources`. The downloader uses this file to convert items that reference built-in Unity meshes, including background 3. Users can download assets without installing Python or Unity. Keep the generated packages local pending distribution review. The regular rehearsal builds omit this helper.

Use a full checkout with the [asset environment](../../../../docs/DOWNLOADER.md#asset-environment) and the pinned downloader revision. Use a relocatable uv CPython 3.13 build on Linux. On Windows, use the x64 Python.org 3.13 installation and a virtual environment with the pinned downloader installed directly from Git. The staging script checks the dependencies and runs the copied interpreter before packaging.

The staging script looks for the Player file in the following locations by default.

- Linux uses `Builds/BlueCafe-0.1.1-linux-x86_64/BlueCafe_Data/Resources/unity default resources`.
- Windows uses `Builds/BlueCafe-0.1.1-windows-x86_64/BlueCafe_Data/Resources/unity default resources`.

If you keep the Player elsewhere, append `--unity-resources "/path/to/BlueCafe_Data/Resources/unity default resources"` to the helper command. Supply the file itself.

From the project root on Linux, run these commands.

```sh
config=$(.cache/asset-venv/bin/python web/scripts/build-helper.py) || exit 1
cd web
pnpm build && node scripts/package.mjs rpm,appimage --downloader "$config"
```

From the project root on Windows, use PowerShell.

```powershell
$config = & .\.cache\asset-venv\Scripts\python.exe web\scripts\build-helper.py
if ($LASTEXITCODE) { throw "Helper staging failed" }
Set-Location web
pnpm build
if ($LASTEXITCODE) { throw "Frontend build failed" }
node scripts/package.mjs nsis --downloader "$config"
```

On a fresh profile, choose a region and select **Preview download**. This contacts the selected sources and caches catalog data. Confirm the item count and estimated space. After verification, select **Use downloaded assets**. BlueCafe checks the pack again before opening the editor. If the download summary lists unavailable items, review their IDs before you use the pack. Existing profiles can add furniture through **Assets → Check for new furniture**. Keep the downloads folder in the application data directory.

## Updates and recovery

Unsigned builds have no update endpoint. In signed builds the app reads an HTTPS feed on request or at startup when enabled. It accepts newer stable versions with a signed version and a valid Tauri updater signature. The feed never receives cafe contents. Downloads use the platform entry for the running app. Interrupted or untrusted transfers leave the running version and recovery intact.

For isolated rehearsals, run `node scripts/package.mjs appimage --signed` after `pnpm build`. Supply `BLUECAFE_UPDATE_FEED` and `BLUECAFE_UPDATE_PUBLIC_KEY`. Provide `TAURI_SIGNING_PRIVATE_KEY` and its password through the protected signing environment. Keep test keys separate. Protect the workflow environment and restrict its allowed branches before adding secrets. The workflow uploads private test artifacts. It has no release publishing step. Updater signing does not provide platform code signing.

Serve the signed payload and signature before metadata. Use a private HTTPS feed for rehearsal. Test an older version, wrong architecture, altered payload and successful upgrade. Stop a faulty rollout by withdrawing its metadata. Distribute a higher signed repair version to affected users. Preserve a known-good offline installer.

If the signing key is lost, stop publication. Verify and manually distribute a replacement installer with a new embedded public key through a trusted channel. Existing installations cannot trust a new key automatically.

If the app cannot start, close all instances. Back up the application data directory, any custom library and external files. Reinstall from a verified offline installer without deleting user data. Restore backups into a separate profile first. Reopen a saved cafe, check recovery, relink the packs and compare exports before replacing live data. If graphics initialization fails, use **Copy diagnostics** and **Show library folder**.
