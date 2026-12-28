#!/usr/bin/env python3
"""Discover, sync and verify local BlueCafe prepared packs."""

import argparse
import json
import sys
from pathlib import Path

from sync_lib.discovery import discover
from sync_lib.install import extract_animations, sync
from sync_lib.sources import dump
from sync_lib.verify import read_catalog, safe_root, verify


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    subs = cli.add_subparsers(dest="command", required=True)
    scan = subs.add_parser("discover")
    scan.add_argument("--pack", type=Path)
    scan.add_argument("--json", type=Path)
    update = subs.add_parser("sync")
    update.add_argument("--out", type=Path, required=True)
    update.add_argument("--base-pack", type=Path)
    update.add_argument("--in-place", action="store_true")
    update.add_argument("--dry-run", action="store_true")
    update.add_argument("--unity-data", type=Path)
    update.add_argument("--allow-missing-builtins", action="store_true", help="Keep missing Unity built-ins as unavailable entries in a new pack")
    update.add_argument("--ids", type=lambda s: s.split(","))
    update.add_argument("--limit", type=int)
    mode = update.add_mutually_exclusive_group()
    mode.add_argument(
        "--with-animations",
        action="store_true",
        default=True,
        help="Extract native idle tracks (default)",
    )
    mode.add_argument(
        "--no-animations",
        action="store_false",
        dest="with_animations",
        help="Skip animation sidecars",
    )
    animate = subs.add_parser(
        "extract-animations", help="Add animation to a detached pack from local bundles"
    )
    animate.add_argument("--pack", type=Path, required=True)
    animate.add_argument("--out", type=Path, required=True)
    animate.add_argument("--bundles", type=Path, nargs="+", required=True)
    animate.add_argument("--ids", type=lambda s: s.split(","))
    for cmd in (scan, update):
        cmd.add_argument("--regions", default="global,jp", type=lambda s: s.split(","))
    subs.add_parser("verify").add_argument("--pack", type=Path, required=True)
    return cli


def main(argv=None):
    cli = parser()
    args = cli.parse_args(argv)
    if hasattr(args, "regions") and (
        set(args.regions) - {"global", "jp"} or len(set(args.regions)) != len(args.regions)
    ):
        cli.error("Use --regions global,jp, global or jp")
    if getattr(args, "limit", None) is not None and args.limit < 1:
        cli.error("--limit must be positive")
    if args.command == "discover":
        baseline = read_catalog(args.pack)["items"] if args.pack else []
        result = discover(args.regions, baseline).report
        if args.json:
            if args.pack and args.json.resolve().is_relative_to(safe_root(args.pack)):
                cli.error("--json must be outside the compared pack")
            dump(args.json, result)
    elif args.command == "sync":
        result = sync(args, discover)
    elif args.command == "extract-animations":
        result = extract_animations(args)
    else:
        result = verify(args.pack)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
