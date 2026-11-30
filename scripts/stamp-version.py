"""Prepare a release build: write the tag's version everywhere the app reports it.

    python scripts/stamp-version.py v0.1.0-beta.4 [--updater-artifacts]

The backend (Settings shows it, and bug reports can quote it) and the desktop app both get the
full version, beta number included. The in-app updater compares these versions, so beta.5 must
read as newer than beta.4. Tauri drops the "-beta.N" part only from the one Windows field that
must be numeric.

With --updater-artifacts the desktop build also writes the signed update files that Settings →
Updates installs. That needs the release signing key (TAURI_SIGNING_PRIVATE_KEY) and the
matching public key in tauri.conf.json; see desktop/README.md. The Desktop app workflow runs
this on version tags only. A source checkout keeps "0.1.0-dev".
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TAG = re.compile(r"^v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$")
PLACEHOLDER = "REPLACE_WITH"
TAURI_CONF = ROOT / "desktop/src-tauri/tauri.conf.json"


def main(args):
    if not args or args[0].startswith("-") or set(args[1:]) - {"--updater-artifacts"}:
        sys.exit(__doc__)
    tag = args[0]
    if not TAG.match(tag):
        sys.exit(f"Not a release tag: {tag!r} (expected v1.2.3 or v1.2.3-beta.4)")
    version = tag[1:]

    version_py = ROOT / "backend/app/version.py"
    text = version_py.read_text(encoding="utf-8")
    stamped, found = re.subn(r'^VERSION = ".*"$', f'VERSION = "{version}"', text, count=1, flags=re.M)
    if not found:
        sys.exit("Could not find the VERSION line in backend/app/version.py")
    version_py.write_text(stamped, encoding="utf-8")

    conf = json.loads(TAURI_CONF.read_text(encoding="utf-8"))
    conf["version"] = version
    if "--updater-artifacts" in args:
        if PLACEHOLDER in conf["plugins"]["updater"]["pubkey"]:
            sys.exit(
                "The updater's public key is still a placeholder in desktop/src-tauri/tauri.conf.json. "
                "See desktop/README.md, 'Signing updates'."
            )
        conf["bundle"]["createUpdaterArtifacts"] = True
    TAURI_CONF.write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Stamped {version}" + (" with signed update files" if "--updater-artifacts" in args else ""))


if __name__ == "__main__":
    main(sys.argv[1:])
