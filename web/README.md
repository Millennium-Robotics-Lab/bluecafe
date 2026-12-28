# BlueCafe web and desktop editor

BlueCafe uses one editor for desktop and browser sessions. Both need WebGL 2 with stencil support and a compatible [prepared pack](../docs/PREPARED-PACK.md). The Tauri v2 desktop app runs offline without a development server, Unity, Node or Python.

See the [desktop release plan](../docs/DESKTOP-RELEASE-PLAN.md) for migration, application updates, asset setup and platform acceptance.

## Try the desktop app

The 0.2.0 rehearsal builds contain four layout examples. Download-enabled Windows and Linux builds can prepare a pack on first launch. Other builds require a prepared folder. Public distribution remains on hold.

1. Follow the [desktop build instructions](apps/desktop/src-tauri/README.md). On Linux, make the AppImage executable and launch it from a writable folder.
2. If BlueCafe finds a Unity or web profile, review the cafes, startup choice and pack folders. Choose **Migrate** to copy the records or **Later** to defer. **Settings → Migrate cafes** also accepts a profile folder containing `settings.json`.
3. If **Download assets** appears, choose your region and select **Preview download**. Confirm the download, then select **Use downloaded assets** and go to step 5. To use an existing pack, select **Choose prepared folder**. Choose the folder containing `catalog.json`. Use **Relink** if a previous location moved.
4. Select **Verify files**, review unavailable items, then select **Apply folders**. BlueCafe checks the files again before switching.
5. In **Presets**, open an example. Edit it and use **Save a copy** to create a separate library record.

The desktop app stores data under `app.bluecafe.editor` in the OS application data directory. On Linux the default is `~/.local/share/app.bluecafe.editor`. **Settings → Show library folder** opens the current library. A custom library can be outside that directory.

**Open** keeps the selected file as the save destination. **Import** starts an unsaved copy. **Export** writes portable JSON without changing the destination. Changing libraries keeps the current file linked. If another program changes that file, save a copy or reopen it.

Migration preserves the original profile and references its existing packs. Repeat migration skips identical records. Resolve reported conflicts before retrying. After a crash, restore the offered document, discard it, or defer with **Later**. To resume an external file, select its original path again or restore a separate copy. Keep backups of the application data directory, custom library and external files.

**Settings → About** handles app updates. Unsigned test builds have no feed. Configured builds check only on request unless you enable **Check at startup**. An update never initiates a furniture download. A failed check leaves the editor available. See [update recovery](apps/desktop/src-tauri/README.md#updates-and-recovery).

## Run locally in a browser

Use Node 22.23 or later and pnpm 11.25.0. Run these commands from this directory.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [BlueCafe](http://127.0.0.1:4873) in a browser. The editor proxies API and WebSocket requests to the local Node server on port 4874. Pack verification can take several seconds.

The browser defaults to the project's prepared `Assets/BlueCafe/Content` folder. Keep downloaded packs outside the application build. See the [downloader guide](../docs/DOWNLOADER.md) for the canonical `tools/bluecafe_sync.py` workflow. **Check for new furniture** uses its read-only `discover` command. This network check compares IDs across folders. Use **Verify files** to detect damaged or changed content under an existing ID.

| Setting | Effect |
| --- | --- |
| `BLUECAFE_PACKS` | Override saved pack roots at startup. Use absolute paths separated by the operating system's path delimiter. |
| `BLUECAFE_SCHOOL_ICONS` | Optional local BlueIcons schools directory with files such as `school-icon-abydos.webp`. Defaults to `../../libs/blueicons/icons/schools` relative to the BlueCafe project root. Browsers with customizable select support show available logos in the Theme menu. |
| `BLUECAFE_DATA_DIR` | Override the local data directory. The default is `bluecafe-web` under XDG data home or the user's local share folder. |
| `BLUECAFE_EDITOR_PORT`, `BLUECAFE_PORT` | Override the editor and Node server ports. Keep both services on loopback. |

Use **Assets** to stage and verify pack folders. Apply the verified set to change the active catalog. More complete equivalent entries take priority. Folder order resolves ties. Conflicting definitions block adoption. Unavailable items retain their identities and diagnostics. The editor does not generate substitute furniture.

## Edit a cafe

- In **Furnish**, search by name or ID. Drag a thumbnail onto the floor or click the item, then click the room. Select flooring, wallpaper or a background to apply it directly.
- Use **In this cafe** to show placed items and their counts. Combine it with the filters and sort order.
- Use **R** to rotate and **Shift** to place several copies. Hold **Alt** over a floor item to preview stacking. For an existing item, choose **Stack above** in the inspector.
- Drag an item to move it. Click overlapping objects repeatedly to cycle selection. Shift-click adds to the selection. **B** starts box selection. Drag horizontally with Rotate to turn in 90° steps.
- Right-drag to pan, middle-drag to orbit and scroll to zoom. **F** fits the room. **G** toggles the grid.
- In **Rooms**, drag the enclosure corners or draw a closed polygon. Edit a vertex, apply an area style or add a wall opening. Enable **Move furniture with area** before dragging to include the original floor members.
- Split an area along a straight line between boundary points. Merge adjacent areas and choose the style to keep. Disconnected regions and holes are unsupported.
- In **Walkthrough**, use **WASD** to move, **Q/E** for height and **Shift** to accelerate. Drag to look around. Scroll to change speed.
- **Display** switches between Original and Studio. **Snapshot** exports the camera view without editor controls. Use the default sRGB output for viewing. Linear PNG supports comparisons with the Unity export fixtures.
- **Ctrl/Cmd+K** opens commands. **Ctrl/Cmd+S** saves. **Ctrl/Cmd+Z** undoes. Add **Shift** to redo. **Escape** cancels the active tool or closes an overlay.

**Presets** opens saved cafes and bundled examples. Editing an example creates an unsaved document. Examples remain read-only. Set a saved cafe as the startup document through its actions menu. Deleting a saved cafe requires its exact name and keeps open work as an unsaved copy.

The server stores saved cafes, settings, catalog snapshots and recovery data separately from packs. Automatic recovery runs after 500 ms of inactivity. Choosing **Later** pauses it until you revisit **Settings**. Use layout export for portable v1/v2 JSON. Keep the referenced source packs available on the destination machine.

## Drive an open editor

For desktop, run `pnpm --silent agent --desktop status`. Insert `--desktop` before each command below. Use `open '{"cafeId":"…"}'` with an existing library ID. The CLI needs Node. The installed editor runs independently.

For the browser, use the same data directory as the running server. The first attached editor tab receives commands. Close other tabs when switching projects. Both adapters use an authenticated loopback connection. Keep the owner-only `agent.json` discovery file private. Any client with the token can read and edit the open document.

```sh
pnpm agent status
pnpm agent catalog '{"query":"chair"}'
pnpm agent place '{"furnitureId":"7","x":0,"z":0}'
pnpm agent inspect
pnpm agent save
pnpm agent export '{}' chair.layout.json
pnpm agent capture '{"width":1600,"height":1000,"captureTime":0}' chair.png
```

Use new output filenames. The CLI refuses to overwrite files. Import a layout with `pnpm agent import '{"path":"chair.layout.json"}'`. Save unsaved work before import or opening an example. Pass `expectedRevision` from status to reject stale edits.

The [command dispatcher](apps/editor/src/agent.ts) also covers move, rotate, duplicate, deletion, stacking, elevations, wall attachments, room geometry, undo and redo. Captures default to a fitted view. Set `fit` to false to retain the current camera. Timed capture restores the previous animation time. Partial sidecars report their limitations in diagnostics.

## Verify

Playwright uses SwiftShader by default. To test a Vulkan GPU on Linux, run
`BLUECAFE_TEST_VULKAN=1 pnpm e2e e2e/performance.spec.ts`. Set `VK_DRIVER_FILES`
to select a specific Vulkan driver if needed. The test rejects software fallback.
The report records the browser renderer. Measure the desktop WebView separately.

For a checkout without private assets, run `BLUECAFE_PORTABLE=1 pnpm test` and `pnpm build`. Check the skipped test count separately. Run `node scripts/check-release.mjs` after building.

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium --only-shell
pnpm e2e
```

The production-build browser tests run headless with SwiftShader. They use separate local ports 4893 and 4894 and a new data directory under `.data`. The full tests need the 1,118-item Global pack, the four bundled examples, the local animation fixture, and the December 2026 Unity layouts in the project evidence directory. Capture output stays under the project's ignored `evidence/web-rewrite-phase*` directories. Timings describe that software-rendered browser run. Hardware and human workflow acceptance require separate measurements.

## Implementation

- [Core](packages/core/src) validates documents and owns edits, previews and undo history. The UI and agent share one Session.
- [Pack](packages/pack/src) validates original assets, animation sidecars and document storage. The [server](apps/server/src) exposes verified resources and local persistence.
- [Renderer](packages/renderer/src) reflects Z, reverses winding and converts rotations at projection time. It applies the baked material, ordered stencil passes, clipped floor blocks and cutaway walls. Studio adds half-resolution ambient occlusion, hemisphere lighting and selective bloom.
- [Editor](apps/editor/src) uses React 19, Zustand, Tailwind, Radix components and cmdk. Zundo tracks filter history. The viewport uses an imperative Three.js renderer to control stencil ordering and timed capture.
- [Desktop](apps/desktop/src-tauri/README.md) provides native persistence, migration, pack verification, dialogs, the agent bridge and signed application updates. The desktop transport uses Rust services during development and in the installed app.
