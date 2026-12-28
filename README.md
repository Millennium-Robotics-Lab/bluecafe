# BlueCafe

BlueCafe is a desktop cafe layout editor. This branch contains the [web and Tauri rewrite](web/README.md).
The published Unity builds remain available below.

## Try the rewrite

Start with the [desktop setup guide](web/README.md#try-the-desktop-app) or [build instructions](web/apps/desktop/src-tauri/README.md).
The regular build accepts prepared packs. The optional Windows and Linux downloader builds can prepare a pack on first launch.
Keep game content, runtime files and user data outside Git. See the [release checklist](docs/DESKTOP-RELEASE-PLAN.md) for outstanding tests.

## Unity version

<img width="3199" height="1917" alt="Screenshot_20261011_153549" src="https://github.com/user-attachments/assets/837ab0da-ba21-43cf-97f2-1630d80c817d" />

### Run

Download a build from [Releases](https://github.com/Millennium-Robotics-Lab/bluecafe/releases) and extract the archive.

- Linux: run `launch.sh`.
- Windows: run `BlueCafe.exe`.

Select a compatible prepared asset folder in Settings. Game assets are supplied separately; see [asset pack requirements](docs/PREPARED-PACK.md). Unity Editor is not needed to run the app.

### Get and prepare assets

[Blue Archive Asset Downloader](https://github.com/ZM-Kimu/Blue-Archive-Asset-Downloader) can download original game bundles. [Schale Archive's extraction guide](https://github.com/kiraio-moe/Schale-Archive#how-to-get-the-game-assets-by-yourself) describes another acquisition workflow; its Spine files are not a BlueCafe furniture pack.

Keep the original `.bundle` files. Use the included [converter and setup guide](docs/ASSET-CONVERSION.md) to prepare a folder containing `catalog.json`, meshes and textures, then select that folder in BlueCafe's Settings. The converter reads local files; it does not download game content.

These are third-party resources, not official BlueCafe asset packs. Links and conversion code do not grant permission to acquire, use or redistribute game content. Use content only under the permissions applicable to it.

### Development

Open the project with Unity **6000.2.6f2** and the build support module for your platform.

See [development instructions](docs/DEVELOPMENT.md) and [Windows builds](docs/WINDOWS-BUILD.md). Before changing the implementation, read the [integration contracts](docs/CONTRACTS.md) and [verification requirements](docs/VERIFICATION.md).

## Notices

BlueCafe is unofficial. Game content is excluded from the repository and downloads. See [NOTICE.md](NOTICE.md) for content rights and third-party licenses. No project-wide source license has been selected.
