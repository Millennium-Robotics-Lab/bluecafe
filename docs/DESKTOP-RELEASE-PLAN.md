# BlueCafe desktop release plan

Proposed 2026-12-27 for the first public Tauri release. **Hold release.**
The workspace uses version `0.2.0`. Confirm the release tag before signing.

The first milestone is an installed Linux app that opens a real Unity cafe offline,
edits it, saves a separate copy and reopens it after restart. Run it outside the
checkout with no development server, Unity, Node or system Python.

## Implementation record

The [Linux rehearsal](../web/REHEARSAL.md) records the implemented behavior, tests and remaining gates.
The [desktop guide](../web/README.md#try-the-desktop-app) covers first run and migration.
The AppImage, RPM and Windows installer are unsigned local test packages. Public distribution remains on hold.

## What users should experience

| User | First successful session |
| --- | --- |
| Returning from Unity | Install BlueCafe once, review detected cafes and packs, migrate, then open the previous startup cafe. The old app and files still work. |
| Starting fresh | Choose a prepared pack or download one if the helper ships. See progress and missing items. Open an example, place a chair, save and reopen offline. |
| Updating BlueCafe | In **Settings → About**, check for an app update, review changes, update and restart. The same cafes, settings and pack selections remain available. |
| Updating furniture | In **Assets**, check the selected sources, preview additions and apply a verified pack. The installed app version stays the same. |

The Unity builds lack an app updater. Their users need a one-time manual install.
In-app upgrades start with the first Tauri build that includes the updater.

## Evidence we can reuse

The 27 December assessment is local to the test workstation at
`evidence/2026-12-27-release-check-pBFqtq/README.md`. These results cover the browser and CLI.
The assessment predates the desktop rehearsal above.

| Tested | Still open |
| --- | --- |
| Nine Unity saves imported and reopened as copies. Four examples rendered. 288 archived layouts round-tripped. | Automatic discovery, identity preservation, custom folders, recovery and interrupted migration. A duplicate `Empty room` needed renaming. |
| All 1,118 prepared items verified. A separate sync added 26 JP items and preserved the baseline. All 1,144 verified. | Cold install, interrupted downloads and revised assets under existing IDs. Six additions have partial animation and four have unsupported animation. |
| The web build, 161 web tests, 32 downloader tests and four Rust reader tests passed. | Full desktop build, native WebView, physical input, hardware performance and upgrade tests. Linux lacked development libraries. |
| Without a pack, **Check for updates** returned “Choose an online source.” Background `3` failed extraction without Unity resources and passed with them. | A first-run flow that works with an empty cache and no Unity installation. |

## Delivery order

Each row has an acceptance check. Record the tested build and evidence before checking it off.
Start the distribution review and signing setup in R0. They can take longer than implementation.

| ID | Work | Depends on | Exit check |
| --- | --- | --- | --- |
| R0 | Reproducible build and distribution decisions | None | A clean checkout builds a Linux test package. The platform and content decisions below have owners. |
| R1 | Standalone desktop services | R0 | The installed offline edit and restart workflow passes. |
| R2 | Migration and data safety | R1 | A second migration creates no duplicates. Cancellation, crashes and failed writes preserve the originals. |
| R3 | First run and asset management | R1 | A new user gets a usable catalog on a clean machine. Every advertised acquisition route passes. |
| R4 | App updates | R0 for signing, R1 for integration | Two signed builds demonstrate a real upgrade, restart and failure recovery. |
| R5 | Editor and agent acceptance | R1, then repeat with R2–R4 | The workflows below pass on the packaged candidate with real assets. |
| R6 | Cross-platform release rehearsal | R2–R5 | Every advertised installer passes the matrix. The release owner reviews the exact artifacts and evidence. |

After R1, run migration, asset setup and app updater work in parallel against the
same test build. Start the editor checks immediately. Repeat them after integration.
Estimate the remaining schedule after the first clean-machine run and the background
extraction test. Keep unrelated editor features outside this release.

### R0. Make the build reproducible

- [x] Review and track the intended source, manifests, lockfiles, tests and build scripts. At assessment time Git tracked no files under `web/`. Keep downloaded packs, private saves, credentials and evidence out of distribution.
- [ ] Establish native build jobs. Resolve Linux GLib, GTK 3, WebKitGTK 4.1 and librsvg prerequisites. Pin toolchains and build from a fresh checkout. Separate portable test fixtures from private real-pack tests.
- [ ] Confirm supported OS versions, CPU architectures, install locations and WebView requirements. Proposed order is Linux x64 alpha, Windows x64, then macOS. Retain all three for cross-platform beta. Record each supported Mac architecture separately.
- [ ] Confirm the canonical release repository and HTTPS update feed. Existing docs name different GitHub organizations. Assign the release owner, signing key custodian and recovery contact. Keep test and production keys separate.
- [ ] Resolve the distribution review for the helper, examples, icons, fonts, dependencies, screenshots, documentation and source license. Inspect tracked history and packaged contents. Record the decision before public distribution.

**Scope decision.** Keep user-supplied prepared packs available in every build.
Plan and test the downloader separately. The older standalone scope
excludes in-app acquisition. If the helper cannot ship, hold the download-enabled release.
A pack-only release requires an explicit scope decision, clear prerequisites and a tested
path for users to obtain a compatible authorized pack. Remove unavailable download actions.

### R1. Run without the development server

- [x] Inventory the [Node routes](../web/apps/server/src/server.ts) and bridge. Put desktop access behind an adapter. Keep one TypeScript Session for UI and agent edits. Keep Node available for web development and tests.
- [x] Connect the [native pack reader](../web/apps/desktop/src-tauri/README.md) to folder selection, verification, staging, adoption and rendering. Port missing validation and test the same fixtures against both readers. Cover unsafe paths, changed files, multi-pack conflicts and animation dependencies.
- [x] Implement native settings, library, recovery, file dialogs, reveal, layout import/export, PNG capture and the local agent bridge. Package reviewed example layouts and UI resources. Remove runtime dependencies on checkout paths and sibling projects.
- [x] Limit native commands to selected paths and required permissions. Keep the bridge on loopback with owner-only credentials, bounded requests and stale revision checks. Test rejected origins, unauthorized clients and access outside selected folders.
- [ ] Check WebGL 2 and stencil support in each native WebView. On failure, show the affected graphics capability and copyable diagnostics. Confirm the user can still locate saved files.
- [ ] Launch with development ports closed, network disabled and an empty profile. Show setup even if a pack is missing or corrupt. Link a pack, open a Unity layout, place and rotate a chair, save a copy, quit and reopen. Compare IDs and transforms.

### R2. Protect existing work

- [x] Detect Unity and web profiles before creating a starter cafe. Read v1/v2 settings, custom cafe folders, ordered pack roots, startup and empty-cafe IDs. Offer manual folder selection, a preview, **Migrate** and **Later**.
- [x] Copy records into separate app storage. Reference existing packs read-only. Preserve cafe and instance IDs, geometry, styles, attachments, transforms and recovery records. Map any confirmed identity changes back to startup and recovery references.
- [x] Skip identical records on repeat runs. Report conflicting IDs, names, inaccessible folders and malformed files individually. Never overwrite silently. Stage and validate changes, keep a backup and record completion only after a successful commit.
- [x] Preserve [desktop file behavior](STANDALONE.md#cafe-files-and-storage-folders-2026-10-11). **Open** retains the file destination. **Import** creates a new unsaved copy. **Export** leaves the current destination unchanged. Changing library folders keeps open documents bound to their original paths.
- [ ] Exercise Save, Discard and Cancel on replacement, close and update. Test recovery after forced exit, deferred restore, corrupt latest recovery, disk full, lost permissions and concurrent launches. Verify originals by hash and repeat migration after interruption.

### R3. Make assets usable from the first launch

- [x] Always offer **Choose prepared folder**, **Verify files** and **Relink**. Preserve source order, ownership, hashes and region/version details. Show unavailable items and reasons. Keep saved placements intact when a pack goes offline.
- [x] For the download-enabled build, package the [existing CLI](DOWNLOADER.md) and dependencies as a [per-platform helper](https://v2.tauri.app/develop/sidecar/). Invoke fixed operations with validated arguments. Store caches in writable user storage. Require no developer tools.
- [x] Convert background `3` and the other 27 affected items with the matching BlueCafe 0.1.1 Player resource. Preserve provenance and verify the resource hash.
- [ ] Review redistribution of the Player resource before publishing download-enabled installers.
- [x] Add **Download assets** for zero packs. For existing packs, use `discover`, `sync --dry-run`, `sync` and `verify`. Show region, destination, estimated space, progress, cancellation, retry and a final report. Account for every selected root and avoid duplicate downloads.
- [ ] Label the current operation **Check for new furniture**. It compares IDs. Test a revised model under an existing ID and a damaged local file. Offer a verified repair or relink path. Do not claim all files are current based on ID coverage.
- [ ] Write to a new pack directory, verify it, then validate the open cafe and undo history before switching roots. Keep the previous pack usable. Test interrupted transfers, corrupt payloads, low disk, unavailable regions, stale verification, concurrent writers and restart. Avoid relying on Linux-only in-place exchange.

### R4. Ship an independent app updater

- [x] Add **Settings → About → Check for updates** with installed version, available version, release notes, **Later** and **Update and restart**. Show progress, up-to-date, offline and retry states. Make startup checks optional. Never interrupt editing for a check.
- [ ] Configure the [Tauri v2 updater](https://v2.tauri.app/plugin/updater/) with the embedded public key, HTTPS feed and `createUpdaterArtifacts`. Generate signed per-target payloads in protected release jobs. Keep private keys out of the app, repository and logs. Document key loss and manual reinstall recovery.
- [ ] Protect unsaved changes and pending recovery before installation. Wait for pack writes and saves to finish. Cancel installation if saving fails. After restart, confirm the installed version, library, startup cafe, preferences, recovery and pack fingerprints.
- [ ] Rehearse build A → B on a private feed. Test no update, older version, wrong architecture, invalid signature, interrupted transfer, unwritable install location and failed restart. Reject untrusted packages. Retain an offline repair installer and a tested data restore procedure.
- [ ] Keep prereleases off the stable feed. Upload and verify every referenced artifact before publishing metadata. Exercise stopping a faulty rollout and shipping a higher-version repair. An app update must work without an asset check or download.

### R5. Prove real editing and recovery

Run these in the installed app. Reconcile the rewrite plan,
0.2.0 requirements and prior desktop tickets.
Record a pass, defect or explicit scope decision for each carried-forward requirement.

- [ ] **Furnish and browse.** Reach the last catalog entry and saved cafe. Test combined filters, sorting, browsing position, In this cafe counts, thumbnails, keyboard focus, themes, scaling, narrow windows and readable errors.
- [ ] **Edit.** Drag, click, rotate, stack, select overlapping items, box-select, move and copy groups, delete, undo, redo and reopen. Test cancellation, focus loss and pointer release outside the window. Check wall grids, mounting height and camera stability.
- [ ] **Rooms.** Exercise 2D, 3D and Split. Draw concave and diagonal areas, split and merge, resize from corners, move with and without furniture, change wall height and openings. Reject overlaps and blocked attachments without partial edits.
- [ ] **Presets and files.** Test startup choice, read-only examples, duplicate, rename, typed deletion, malformed imports, nonfinite transforms and exact v1/v2 round-trips. Include Unicode paths and missing resources.
- [ ] **Visuals.** Compare Momo, Abydos, Library and Ship against the Unity reference. Review walls, portals, floor edges, orientation, zoom, Studio, Original, Walkthrough and exported snapshots. Check `207307` and `26305` at fixed times. Disclose partial animation coverage. Obtain separate human visual approval.
- [ ] **Agent.** Use the same open document for a physical edit and an authenticated local command. Test stale revisions, rejected dirty imports, disconnects, undo, save, reopen and deterministic capture. Keep credentials local and redact diagnostics.
- [ ] **Performance and usability.** On recorded hardware at 1920×1080, target 60 fps normal and at least 30 fps dense. Require p95 preview ≤100 ms and warm filtering ≤200 ms. Report cold startup and memory separately. Time Momo from empty through save and reopen. Target ≤15 minutes for an experienced human and <30 minutes for an independent agent.

### R6. Rehearse the exact release

Use [Tauri distribution packages](https://v2.tauri.app/distribute/) and test each supported architecture.
The table lists proposed formats. Every cell starts open. Replace each open cell with a dated evidence link.

| Target | Clean install and first pack | Unity migration | Offline edit, export and recovery | Signed A → B and failure | GPU, native dialogs and physical input |
| --- | --- | --- | --- | --- | --- |
| Linux x64 AppImage | [28 Dec, isolated profile](../web/REHEARSAL.md) • clean machine open | [28 Dec, nine saves](../web/REHEARSAL.md) | [28 Dec, edit and reopen](../web/REHEARSAL.md) • recovery retest open | [28 Dec, private feed](../web/REHEARSAL.md) • repair open | [28 Dec, virtual input](../web/REHEARSAL.md) • hardware open |
| Windows x64 NSIS | Open | Open | Open | Open | Open |
| macOS DMG | Open | Open | Open | Open | Open |

- [ ] Run locked builds, type checks, unit tests, headless browser tests, native tests and packaged smoke tests. Run private real-asset checks separately. A missing fixture is an unverified check.
- [ ] Verify platform signing, macOS notarization, updater signatures, installer hashes, version consistency and dependency notices. Inspect installers and update payloads for game assets, local paths, secrets and development files.
- [ ] Test uninstall and reinstall with user data retained. Verify manual recovery with no update service. Update the README, migration guide, asset prerequisites, troubleshooting, privacy and network behavior, known limitations and release notes.
- [ ] Follow [verification requirements](VERIFICATION.md). Save source and package hashes, pack fingerprints, OS, GPU, WebView, logs, before/after layouts and captures under `evidence/<date>-desktop-<version>/`. Keep private data local. Recheck affected rows after changes.
- [ ] **Release decision.** Hold for missing required evidence, data loss, startup or update failures, unresolved distribution scope or a failed required workflow. Record remaining limitations and approval against the exact candidate. Publish the tested artifacts first and the stable update feed last. Verify a clean download and update afterward.

## Repeatable checks

Run the [web checks](../web/README.md#verify) with isolated test data and the
documented local fixtures. Keep browser automation headless. Run both reader-only
and desktop builds from the [Tauri project](../web/apps/desktop/src-tauri/README.md#verify-without-opening-a-window).
Use the [downloader suite](DOWNLOADER.md) before cold and incremental acquisition tests.
Record a separate result for each installed package in the matrix above.
