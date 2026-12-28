#!/usr/bin/env python3
"""Stage a private Linux or Windows x64 downloader bundle offline.

Run with the project .cache/asset-venv Python (uv CPython on Linux).
On Linux, use --windows-venv and --windows-python for Windows cross builds.
Cross builds require an isolated Wine prefix to smoke test the staged runtime.
The script prints the temporary Tauri config override on success.
"""
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from importlib import metadata
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]
PROJECT = WEB.parent
UPSTREAM = PROJECT / ".cache/upstream/downloader"
REVISION = "ac4598977abb46cf11574446fe799aed59842b3a"
# Copy wheel RECORD files only. Never package a checkout, virtualenv, cache,
# shell entry point, editable installation, downloaded source or user profile.
WHEELS = """
UnityPy addressablestools archspec astc-encoder-py attrs brotli certifi cffi
charset-normalizer curl-cffi etcpak fmod-toolkit fsspec idna lz4 numpy Pillow
pycparser pyfmodex requests texture2ddecoder typing-extensions urllib3
anyio deprecated flatbuffers h11 httpcore httpx jaconv markdown-it-py mdurl
pycryptodome pyelftools pygments pykakasi rich tenacity wrapt xxhash
""".split()
TOOLS = [
    "bluecafe_sync.py", "addressables_closure.py", "asset_extract.py",
    "cafe_assets.py", "convert_assets.py", "jp_assets.py",
]
# The stock CLI locates writable storage relative to its own file. Redirect
# that one module before the CLI imports it. Its source and commands stay intact.
RESOURCE_SHA256 = "620c67ea0b2e25575e4dccfc1542819283f9698718b075f430e6c04eb1b04325"


def stage_resources(dest, source):
    target = dest / "Resources" / "unity default resources"
    target.parent.mkdir(exist_ok=True)
    shutil.copyfile(source, target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != RESOURCE_SHA256:
        raise ValueError("Expected BlueCafe 0.1.1 Player unity default resources")


BOOTSTRAP = """\
import hashlib, runpy, sys
from pathlib import Path
here = Path(__file__).resolve().parent
sys.path[:0] = [str(here / "tools"), str(here / "wheels")]
from sync_lib import sources
sources.ROOT = Path.cwd()
sources.CACHE = sources.ROOT / ".cache/sync-cache"
resource = here / "Resources" / "unity default resources"
if hashlib.sha256(resource.read_bytes()).hexdigest() != "@RESOURCE_SHA256@":
    sys.exit("Invalid bundled Unity resources")
if sys.argv[1:2] == ["sync"]:
    sys.argv.extend(["--unity-data", str(here)])
if sys.argv[1:] == ["--check-runtime"]:
    import UnityPy, numpy, addressablestools, ssl, certifi, texture2ddecoder
    from PIL import Image
    ssl.create_default_context(cafile=certifi.where())
    import bluecafe_sync
    from ba_downloader.infrastructure.packages.apkpure import ApkPureReleaseClient
    from ba_downloader.infrastructure.packages.jp_server_info import JPServerInfoDecoder
    assert Path(sys.base_prefix) == here
else:
    runpy.run_path(str(here / "tools/bluecafe_sync.py"), run_name="__main__")
""".replace("@RESOURCE_SHA256@", RESOURCE_SHA256)


def copy(src, dst):
    if src.is_symlink() or not src.is_file():
        raise ValueError(f"Expected regular file: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def stage_linux(base, dest):
    version = f"python{sys.version_info.major}.{sys.version_info.minor}"
    if not (base / "BUILD").is_file() or not base.name.startswith("cpython-"):
        raise SystemExit("Use a uv-managed relocatable CPython runtime.")
    copy(base / "bin" / version, dest / "bin/python")
    shutil.copytree(
        base / "lib" / version, dest / "lib" / version,
        ignore=shutil.ignore_patterns("site-packages", "__pycache__", "*.pyc", "test", "tests", "idlelib", "ensurepip", "tkinter", "_tkinter*"),
    )
    # uv annotates its CPython build config with the workstation install path.
    # Restore those fields relative to the bundled interpreter at runtime.
    for config in (dest / "lib" / version).glob("_sysconfigdata*.py"):
        source = config.read_text().replace(str(base), "@BLUECAFE_PREFIX@")
        config.write_text(source + """
import sys
for key, value in build_time_vars.items():
    if isinstance(value, str):
        build_time_vars[key] = value.replace("@BLUECAFE_PREFIX@", sys.base_prefix)
""")
    for lib in (base / "lib").glob("libpython*.so.*"):
        if not lib.is_symlink():
            copy(lib, dest / "lib" / lib.name)


def stage_windows(base, dest):
    # Only copy the interpreter and standard library. No user site-packages,
    # editor tools or environment-specific launcher shims.
    for name in ["python.exe", "python3.dll", "LICENSE.txt"]:
        copy(base / name, dest / name)
    (python_dll,) = base.glob("python3[0-9][0-9].dll")
    copy(python_dll, dest / python_dll.name)
    for lib in base.glob("vcruntime*.dll"):
        copy(lib, dest / lib.name)
    for file in (base / "DLLs").iterdir():
        if file.suffix.lower() in {".dll", ".pyd"} and not file.name.startswith(("_test", "_ctypes_test")):
            copy(file, dest / "DLLs" / file.name)
    shutil.copytree(
        base / "Lib", dest / "Lib",
        ignore=shutil.ignore_patterns("site-packages", "__pycache__", "*.pyc", "test", "tests", "ensurepip", "idlelib"),
    )
    # Restrict module search to the packaged standard library, including when
    # another Python version is installed and registered on the same computer.
    (dest / python_dll.with_suffix("._pth").name).write_text("Lib\nDLLs\n", encoding="ascii")


def stage(dest, resources, windows_base=None, windows_venv=None):
    cross = windows_base is not None
    windows = sys.platform == "win32" or cross
    if sys.platform not in ("linux", "win32") or platform.machine().lower() not in ("x86_64", "amd64"):
        raise SystemExit("The downloader targets Linux and Windows x64.")
    base = windows_base or Path(sys.base_prefix)
    installed = (windows_venv / "Lib/site-packages" if cross else Path(sysconfig.get_path("purelib"))).resolve()
    wheels = {d.name.lower().replace("_", "-"): d for d in metadata.distributions(path=[str(installed)])}
    # A fresh venv can use a non-editable install from the pinned Git revision.
    # Existing Linux builders may have a local editable checkout instead.
    dist = wheels.get("ba-downloader")
    origin = json.loads(dist.read_text("direct_url.json") or "{}") if dist else {}
    from_wheel = bool(origin.get("vcs_info"))
    if from_wheel or windows:
        if (origin.get("vcs_info", {}).get("commit_id") != REVISION
                or origin.get("url", "").removesuffix(".git") != "https://github.com/ZM-Kimu/Blue-Archive-Asset-Downloader"):
            raise SystemExit(f"Install ba-downloader from the audited Git revision {REVISION}.")
    else:
        if subprocess.check_output(["git", "-C", UPSTREAM, "rev-parse", "HEAD"], text=True).strip() != REVISION:
            raise SystemExit("The local downloader checkout does not match the audited pin.")
        subprocess.run(["git", "-C", UPSTREAM, "diff", "--exit-code", "HEAD", "--", "src"], check=True)
    if windows:
        stage_windows(base, dest)
    else:
        stage_linux(base, dest)
    versions = {}
    for name in WHEELS + (["ba-downloader"] if from_wheel else []):
        distribution = wheels[name.lower().replace("_", "-")]
        versions[name] = distribution.version
        for file in distribution.files or []:
            # The helper uses Python modules only from the upstream package.
            if name == "ba-downloader" and file.parts[0] == "ba_downloader" and file.suffix != ".py":
                continue
            if (file.is_absolute() or ".." in file.parts or file.suffix in {".pyc", ".pth"}
                    or file.name in {"direct_url.json", "uv_cache.json", "uv_build.json", "RECORD"}
                    or {"tests", "__pycache__"}.intersection(file.parts)):
                continue
            src = Path(file.locate())
            if not src.resolve().is_relative_to(installed):
                raise ValueError(f"Unexpected wheel location: {file}")
            copy(src, dest / "wheels" / file)
    if not from_wheel:
        tracked = subprocess.check_output(["git", "-C", UPSTREAM, "ls-files", "-z", "src/ba_downloader"], text=True)
        for name in tracked.split("\0"):
            if name.endswith(".py"):
                copy(UPSTREAM / name, dest / "wheels" / Path(name).relative_to("src"))
        for path in UPSTREAM.glob("LICENSE*"):
            copy(path, dest / "licenses" / path.name)
        copy(UPSTREAM / "licenses/AssetRipper-GPL-3.0.txt", dest / "licenses/AssetRipper-GPL-3.0.txt")
    for name in TOOLS:
        copy(PROJECT / "tools" / name, dest / "tools" / name)
    for path in (PROJECT / "tools/sync_lib").glob("*.py"):
        copy(path, dest / "tools/sync_lib" / path.name)
    stage_resources(dest, resources)
    (dest / "run.py").write_text(BOOTSTRAP)
    with tempfile.TemporaryDirectory() as scratch:
        python = dest / ("python.exe" if windows else "bin/python")
        env = {"PATH": "", "HOME": scratch}
        command = [str(python)]
        script = str(dest / "run.py")
        if cross:
            if not os.environ.get("WINEPREFIX"):
                raise SystemExit("Set WINEPREFIX to an isolated prefix for the Windows runtime check.")
            command.insert(0, "wine64")
            script = subprocess.check_output(["winepath", "-w", script], text=True).strip()
            env = os.environ.copy()
        elif windows:
            env.update(SystemRoot=os.environ["SystemRoot"], TEMP=scratch, TMP=scratch)

        def check(*args):
            return subprocess.check_output(
                [*command, "-I", "-B", "-S", "-X", "utf8", *args],
                cwd=scratch, env=env, text=True, timeout=120,
            )

        version = check("-c", "import sys, struct; assert struct.calcsize('P') == 8; print(sys.version.split()[0])").strip()
        for arg in ("--check-runtime", "--help"):
            check(script, arg)
    (dest / "private-test.json").write_text(json.dumps({
        "python": version, "downloader": REVISION, "wheels": versions,
    }, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows-venv", type=Path)
    parser.add_argument("--windows-python", type=Path, help="Windows base directory containing python.exe")
    parser.add_argument("--unity-resources", type=Path, help="BlueCafe 0.1.1 Player unity default resources file")
    args = parser.parse_args()
    platform_name = "windows" if sys.platform == "win32" or args.windows_python else "linux"
    resources = args.unity_resources or (
        PROJECT / "Builds" / f"BlueCafe-0.1.1-{platform_name}-x86_64"
        / "BlueCafe_Data" / "Resources" / "unity default resources"
    )
    if bool(args.windows_venv) != bool(args.windows_python) or (args.windows_python and sys.platform != "linux"):
        parser.error("Provide both Windows paths only when cross-building from Linux.")
    ignored = WEB / ".data"
    ignored.mkdir(exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="private-helper-", dir=ignored))
    try:
        helper = output / "bluecafe-helper"
        stage(helper, resources, args.windows_python, args.windows_venv)
        config = output / "test.conf.json"
        config.write_text(json.dumps({
            "bundle": {"resources": {"Inter-OFL.txt": "Inter-OFL.txt", str(helper): "bluecafe-helper/"}}
        }, indent=2))
    except BaseException:
        shutil.rmtree(output)
        raise
    print(config)


if __name__ == "__main__":
    main()
