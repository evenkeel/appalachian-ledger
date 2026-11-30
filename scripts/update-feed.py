"""Write latest.json, the feed Settings → Updates reads, for one release.

    python scripts/update-feed.py v0.1.0-beta.4 <folder> > latest.json

<folder> holds the release's signed update files under the names the release publishes:
  Appalachian-Bitcoin-mac.app.tar.gz (+ .sig)       the Mac app, replaced in place
  Appalachian-Bitcoin-windows-setup.exe (+ .sig)    the Windows installer, run quietly

Each file is downloaded from this release's own assets. The app checks the signature against
the public key built into it before installing anything.
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

REPO = "https://github.com/evenkeel/appalachian-ledger"
PLATFORMS = {
    # Apple silicon Macs only, like the .dmg; Intel Macs use Docker.
    "darwin-aarch64": "Appalachian-Bitcoin-mac.app.tar.gz",
    "windows-x86_64": "Appalachian-Bitcoin-windows-setup.exe",
}


def feed(tag, folder, now=None):
    if not tag.startswith("v"):
        raise ValueError(f"Not a release tag: {tag!r}")
    platforms = {}
    for platform, name in PLATFORMS.items():
        signature = (folder / f"{name}.sig").read_text(encoding="utf-8").strip()
        if not (folder / name).is_file() or not signature:
            raise ValueError(f"{name} or its signature is missing")
        platforms[platform] = {"signature": signature, "url": f"{REPO}/releases/download/{tag}/{name}"}
    return {
        "version": tag[1:],
        "notes": f"See what changed: {REPO}/releases/tag/{tag}",
        "pub_date": (now or datetime.now(UTC)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    print(json.dumps(feed(sys.argv[1], Path(sys.argv[2])), indent=2))
