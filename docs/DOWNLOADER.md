# BlueCafe local asset sync

Run these commands from the project root. Keep downloaded bytes and prepared
packs local. The CLI never starts Unity.

## Asset environment

Use Python 3.13. On Windows, use the virtual environment's `Scripts/python.exe`
in place of `bin/python`. Install the downloader from the pinned revision.

```sh
uv venv --python 3.13 .cache/asset-venv
uv pip install --python .cache/asset-venv/bin/python -r tools/requirements-assets.txt -r tools/requirements-convert.txt
uv pip install --python .cache/asset-venv/bin/python 'ba-downloader @ git+https://github.com/ZM-Kimu/Blue-Archive-Asset-Downloader@ac4598977abb46cf11574446fe799aed59842b3a'
```

For desktop packaging, see the [helper instructions](../web/apps/desktop/src-tauri/README.md#local-builds-with-in-app-downloads).
The Player resource and interpreter stay outside source control.

## Check and prepare a pack

```sh
PY=.cache/asset-venv/bin/python
BASE=Assets/BlueCafe/Content
OUT=.cache/sync-test-out

"$PY" tools/bluecafe_sync.py discover --pack "$BASE" --json .cache/sync-cache/discovery.json
"$PY" tools/bluecafe_sync.py sync --base-pack "$BASE" --out "$OUT" --limit 3 --dry-run
"$PY" tools/bluecafe_sync.py sync --base-pack "$BASE" --out "$OUT" --limit 3
"$PY" tools/bluecafe_sync.py verify --pack "$OUT"
```

For a new pack, omit `--base-pack`. Use a fresh output directory.
For an existing local pack on Linux, use `sync --out "$OUT" --in-place`.
Close other writers first. This mode requires filesystem support for
`renameat2(RENAME_EXCHANGE)` and space for a complete second copy.

- `discover` and `sync` accept `--regions global,jp` (default), `global` or `jp`.
  Discovery compares SchaleDB IDs with available catalog records and live prefab
  keys. Global takes precedence when both regions match. The four disjoint
  groups contain IDs and counts. A match indicates a source candidate.
- `sync` selects missing IDs in numeric order. Restrict the selection with
  `--ids 26101,26104` or `--limit 3`. Omit both to sync all missing items.
  A dry run refreshes metadata and source catalogs in the cache. It skips
  bundle extraction, thumbnails, staging and publication.
- `sync` extracts native idle tracks for new items by default (`--with-animations`).
  Use `--no-animations` to skip the sidecars. Existing available items stay unchanged.
- `--unity-data /path/to/Editor/Data` selects installed Unity built-in resources
  for native meshes such as background quads. Otherwise the extractor searches
  the local Unity Hub installations.
- JSON goes to stdout. Progress and failures go to stderr. A failure exits nonzero.

## How sync works

1. Join the English and Japanese SchaleDB furniture tables by game ID. Prefer
   the English record, which can still contain Japanese names. Read English set
   labels from localization. Resolve the current Nexon release and JP client
   bootstrap. Reuse the JP bootstrap per client version and refresh server info.
2. Read the Global CCDB and JP binary Addressables catalogs with AddressablesToolsPy.
   Follow dependency keys and direct location links recursively. Match bundle
   names against Global resources or Yostar ZIP members. UnityPy checks external
   CAB references between serialized files. Missing JP references trigger
   additional UnityFS directory reads across the packing index. Provenance lists
   unresolved serialized files under `unresolvedCabs`. A failed download, checksum
   mismatch or incomplete static extraction stops publication. A missing particle
   material or clip can leave the static item usable.
3. Keep source snapshots and bundle receipts in `.cache/sync-cache/`. Browser
   transport retries requests. ZIP reads require HTTP 206 and the exact
   case-insensitive Content-Range, total and byte count. Validate Global MD5
   and size, JP member size and ZIP CRC32, and cached SHA-256 values.
   Retain original WebP thumbnails and convert separate PNG copies.
4. Build a sibling directory. Preserve existing records and every file except
   the top-level catalog. Replace an unavailable entry only after extraction.
   A fresh pack records unmatched metadata as unavailable. Incremental sync
   reports unmatched IDs in `unresolved`. Static files and provenance live under
   `Updates/<region>-<release>-<generation>/`. Each supplement points to its
   report. Check baseline bytes again before the atomic rename.
5. `verify` checks the v1 schema, paths, symlinks, geometry, transforms, PNG
   checksums and decoding. It computes the runtime source fingerprint and checks
   the file set and SHA-256 manifest on synced packs. Legacy packs without
   a manifest receive a fingerprint with `manifestVerified: false`.
   A local manifest can detect changes but cannot authenticate the publisher.

## Add animations to an existing pack offline

Pass the original prefab and its dependency bundles from the same release.
The following example uses the Global Field Day Game Machine cache.

```sh
ANIM=.cache/sync-anim-test/machine
"$PY" tools/bluecafe_sync.py extract-animations --pack "$BASE" --out "$ANIM" \
  --ids 207307 --bundles .cache/bundles/*3086774169.bundle \
  .cache/bundles/*3269402123.bundle .cache/bundles/*100351431.bundle \
  .cache/bundles/*1624859214.bundle .cache/bundles/*4275402778.bundle
"$PY" tools/bluecafe_sync.py verify --pack "$ANIM"
```

Use a fresh output folder outside the input pack and source cache. The command
copies the whole prepared pack, checks the previous manifest if present and
publishes the verified copy atomically. It never downloads missing files.
Omit `--ids` to process all matching prefab paths. An explicit ID must match
a supplied prefab. Start with the original pack to repeat extraction.
The command refuses to overwrite an existing animation. The report at
`ConversionReport/animations-<generation>.json` records input sizes and SHA-256
hashes, prefab, clip, material and texture identities.

### Sidecars and verification

The top-level catalog points to `Animations/<id>.anim.json` through
`animationPath`. PNG files live in `Animations/Textures/` and use the PNG
SHA-256 as the file name. Original bundle bytes stay in the source cache.
Items with no detected idle mechanism can omit the sidecar.

| Status | Runtime behavior |
| --- | --- |
| `available` | At least one playable track, no reported omissions |
| `partial` | Playable tracks with omissions or missing dependencies |
| `missing_dependency` | No playable tracks. See `missingDependencies` for missing references |
| `unsupported` | No playable tracks. See `unsupportedReasons` for the limitation |

Static availability is independent. A valid diagnostic sidecar passes
`verify` even when `Pack.TryLoadAnimation` reports the animation unavailable.
The CLI reports `animationStatuses` and the number of distinct referenced
PNG paths in `animationTextures`. It checks declared paths and implicit
default sidecars, including the 8 MiB limit, strict field names and types,
finite single-precision numbers, key order and ranges, unit quaternions,
unique catalog part indices and PNG data. It rejects symlinks and paths
outside the pack. Its `fingerprint` corresponds to `PackSource.Fingerprint`.
The composite pack fingerprint also includes the source location.

### Playback limits

- Active play-on-awake systems supply deterministic bursts, delay, lifetime,
  sheet dimensions, normalized frame keys, size, color and sorting. The exporter
  folds constant start frames into the curve. It stores a single texture per layer.
  It reads mask, distortion and main UV speeds plus `_Step_Scroll_Use`.
  A scrolling mask can use its own texture. Shader composition, distortion,
  velocity, color-over-lifetime and custom particle data are incomplete.
  Mesh particles use local quads. Overlapping bursts share one layer.
- Random frames, unsupported initial curves, multi-particle bursts and continuous
  emission are omitted. A particle-only sidecar uses the sheet frame rate when
  supplied and defaults to 30 Hz otherwise. Multiple tracks share one clock.
- Automatic legacy clips and a unique Animator clip named with `idle` supply
  sampled position, quaternion rotation and scale. The exporter follows the
  prefab hierarchy and binds by catalog renderer order. It reads streamed,
  dense and constant Animator channels. It omits Timeline sequences, state
  transitions, Euler curves and unsupported bindings. Zero-length clips and
  clips over 18,000 sample intervals are unsupported.
- Skinned meshes use rigid root-bone motion relative to the prefab pose. The
  format cannot store per-vertex skinning. For example, the four jellyfish in
  `26305` supply eight head and body tracks. Their tentacles cannot deform
  independently. A successful load does not establish visual fidelity.

## Native reports

Each update has a `ConversionReport/` directory. The first import also writes
root audit sidecars when absent. Later imports preserve them. Verification
reads reports across all updates.

- `provenance.json` identifies source versions, URLs, metadata snapshots, ZIP
  members, byte counts, checksums and the bundle graph for each item.
- `native-audit.json` records material queues, shader references, texture
  pointers and native floats, including stencil properties.
- `animation-audit.json` records Animation and Animator components, linked
  clips, named material or UV curves and numeric renderer bindings. Numeric
  binding names can remain unknown.

Review flags indicate possible rendering work. Legacy stencil matches require
local original evidence with matching prefab, bundle and material identities.
Legacy items without animation sidecars have unknown animation coverage.
Static geometry retains its original pose. Verify Unity rendering and playback separately.

Run the offline tests with the following command.

```sh
.cache/asset-venv/bin/python -B -m unittest discover -s tools/tests -p test_bluecafe_sync.py
```
