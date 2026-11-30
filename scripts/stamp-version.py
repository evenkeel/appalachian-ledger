"""Write a release tag's version into every place the app reports it.

    python scripts/stamp-version.py v0.1.0-beta.4

The backend gets the full version; Settings shows it and bug reports can quote it. The desktop
installers get only the numeric part (0.1.0), because macOS and Windows installer metadata accept
numbers only. Run by the Desktop app workflow on a version tag; a source
checkout keeps "0.1.0-dev".
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TAG = re.compile(r"^v(?P<number>\d+\.\d+\.\d+)(?P<pre>-(?:alpha|beta|rc)\.\d+)?$")


def stamp_json(path, version):
    data = json.loads(path.read_text(encoding="utf-8"))
    data["version"] = version
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main(tag):
    match = TAG.match(tag)
    if not match:
        sys.exit(f"Not a release tag: {tag!r} (expected v1.2.3 or v1.2.3-beta.4)")
    full, number = tag[1:], match["number"]
    version_py = ROOT / "backend/app/version.py"
    text = version_py.read_text(encoding="utf-8")
    stamped = re.sub(r'^VERSION = ".*"$', f'VERSION = "{full}"', text, count=1, flags=re.M)
    if stamped == text and f'VERSION = "{full}"' not in text:
        sys.exit("Could not find the VERSION line in backend/app/version.py")
    version_py.write_text(stamped, encoding="utf-8")
    stamp_json(ROOT / "desktop/src-tauri/tauri.conf.json", number)
    print(f"Stamped {full} (installers: {number})")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
