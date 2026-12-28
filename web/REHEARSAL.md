# Desktop 0.2.0 Linux rehearsal

## Linux revision 5, 28 December 2026

Unsigned 0.2.0 revision 5 downloader builds on Fedora 44 x64. The release checks below concern the rewrite. Earlier results describe different builds.

- RPM transactions in an isolated root passed installation of revision 4, upgrade to 5, uninstall, reinstall and RPM file verification. The isolated RPM database omitted dependency resolution and plugins. The host provides GTK 3 and WebKitGTK 2.54.3. The host installation stayed on revision 3.
- The AppImage ran with extract-and-run in Xvfb. It migrated nine cafes from a copied Unity profile. The original settings and nine copied source files kept their checksums. A chair placement and save survived restart. The exported layout and fixed-time PNG matched byte for byte. Another launch with loopback only showed the edited cafe.
- The reinstalled RPM opened the migrated cafe on a private KWin Wayland display with a cold cache. Its WebKit process used the Intel i915 render engine. Walls, floor and furniture showed color.
- The local suite passed 183 web tests, 15 headless workflows, 33 downloader tests, 36 native tests and Clippy. Three native fixture tests were ignored. The public checkout passed the frontend build and manifest checks, 167 portable web tests, 33 downloader tests and 36 native tests. It skipped 16 private web cases and three native cases.
- Headless Chromium on Intel Arc Vulkan at 1920 × 1080 measured 60 fps for normal, Abydos and Momo. Warm filter p95 was 33.5 ms and preview p95 was 33.6 ms. SwiftShader measured about 60, 12 and 11 fps respectively. Neither run measures native WebKit frame rates.
- Remaining checks include native Windows, physical input, desktop GPU timing, system integration on a clean host, production signing, the update feed and distribution review. Keep installers and local evidence out of Git.
- The extracted RPM completed one uninterrupted Global and JP download from an empty profile and cache. Preview and verification both reported 1,144 items. All 1,096 Global items (1.96.484093) and 48 JP additions (1.76.490871) were usable. The download took about 13 minutes. Files including cache occupied 2,451 MiB against a 2,416 MiB estimate. Allow extra space.
- After **Use downloaded assets**, the editor opened the verified pack. Momo Friends Cafe opened with five partial animation notices. The notices cover effects on IDs 1301, 1201 and 1303. Placing a chair, saving and reopening the 55-item cafe in a separate network namespace with only loopback succeeded.

## Earlier pack-only builds

27–28 December 2026. Public release remains on hold. The AppImage and RPM are unsigned local test packages. They require a separately supplied prepared pack. No public update service, download-enabled edition or operating system support commitment is part of these builds.

## Changes for testers

- The installed app uses a local WebView and native services. Open a Unity or browser profile through the migration preview. BlueCafe copies saved documents, preserves identities and references existing assets.
- The editor can bind a file, import an unsaved copy, export a layout or PNG, switch libraries and recover unsaved work.
- Verify or relink ordered asset folders. Missing assets remain unavailable. A changed pack requires another verification before adoption.
- Filter the catalog by placed furniture, sort it and return to the previous browsing position. Split and merge room areas with undo support.
- The local CLI and the UI edit the same open document. Signed rehearsal builds support manual app updates and optional startup checks.

See the [user guide](README.md) and [build and recovery instructions](apps/desktop/src-tauri/README.md). The [release plan](../docs/DESKTOP-RELEASE-PLAN.md) remains the acceptance checklist.

## What ran

The local evidence directory is `evidence/2026-12-27-desktop-0.2.0/`. It contains private profiles, images and machine paths. Keep it local. Use its `README.md`, `source.sha256`, `SHA256SUMS` and `candidate-*` records to identify the exact inputs and outputs.

| Gate | Observed | Remaining |
| --- | --- | --- |
| R0 | An isolated copy of the indexed workspace built on Fedora 44 x64 using frozen pnpm and locked Cargo dependencies. Inspected the AppImage contents and RPM file list. | Confirm repository, release tag, owners, supported platforms, notices, content rights and production key custody. Run the workflow on hosted runners. |
| R1 | The AppImage ran outside the checkout on an isolated network with loopback only. The WebView rendered original assets. A UI edit, agent edit, save, close, restart and reopen preserved the layout and fixed-time PNG byte for byte. | Repeat on a clean machine with normal AppImage mounting and hardware acceleration. Exercise graphics fallback and all OS dialogs. |
| R2 | Migrated nine Unity saves. The first startup cafe matched. A repeat migration skipped nine. Tested stale previews, interrupted migration, rollback, file binding, a second profile lock and recovery. | Repeat low disk, revoked access, deferred recovery and failure during close on installed packages. |
| R3 | Verified all 1,118 prepared Global 1.93.454564 items. Native tests cover changed bytes, inaccessible packs, conflicting definitions, stale adoption, offline metadata and partial animation. The isolated helper verified local files. | Public acquisition requires an authorized source for the missing mesh for background 3. Test cold and interrupted acquisition, repair and low disk. Resolve the distribution scope. |
| R4 | Separate signed AppImages upgraded 0.2.0 to a local 0.2.1 using private HTTPS. A shortened payload preserved the current app and recovery. Retry installed the signed build, honored Discard and kept the settings and cafe hashes. | Test an unwritable location, restart failure, staged rollout repair, manual restore and production infrastructure. |
| R5 | Web tests, native tests and headless browser workflows passed. The packaged app rejected stale revisions and dirty imports. The agent capture matched after reopen. | Software rendering missed the frame rate goals. Measure on target GPUs. Obtain physical input, human timing, independent agent timing and visual approval. |
| R6 | Linux x64 AppImage tested with extract-and-run. Linux x64 RPM built and inspected. | RPM installation, uninstall and reinstall, Windows x64 NSIS and macOS Intel and Arm DMGs remain unverified. Platform signing and notarization remain open. |

## Prior acceptance items

These checks separate automated behavior from installed-app approval. The older Unity ticket statuses remain unchanged.

| Requirement | Evidence and disposition |
| --- | --- |
| V020-01, V020-02, V020-03 | Browser tests cover camera retention, moving area members and typed deletion. Repeat with physical input in the installed editor. |
| V020-04 | Both readers verified the same Global and animation fixtures. Browser tests adopted a second pack. Repeat with relocated folders on each target. |
| V020-05, V020-06 | Captured zoom and material fixtures and timed animation frames. Items 207307 and 26305 have partial support. Human comparison remains open. |
| V020-07, V020-08 | Room edits and geometry validation have automated coverage. Confirm the reference wall height and repeat corner and enclosure regression cases in each installed app. |
| LB-01, LB-14 | Preset and document tests cover save and reopen. Review preview accuracy and last-record access on a large library. |
| LB-02 through LB-05 | Catalog scrolling, combined filters, return position and drag cancellation have browser coverage. Inspect clipping and alignment at native display scales. |
| LB-06 through LB-11 | Core tests cover geometry, attachments and area operations. Repeat whole-room movement, corner fitting, mounting height and wall-grid manipulation in the installed app. |
| LB-12, LB-13, LB-15 | Panel adjustment, movable selection controls and full theme coverage still need a product decision or implementation and acceptance. |
| LB-16 through LB-19 | Keyboard, command and recovery flows have partial coverage. Review context actions, localization, error readability and diagnostic copying. |
| LB-20 | The private Linux rehearsal is recorded above. Keep the release gate open. |
