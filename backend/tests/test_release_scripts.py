"""The release helpers in scripts/: the version stamp and the in-app update feed."""

import importlib.util
import json
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FILES = ("scripts/stamp-version.py", "backend/app/version.py", "desktop/src-tauri/tauri.conf.json")


@pytest.fixture
def checkout(tmp_path):
    for name in FILES:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, tmp_path / name)
    return tmp_path


def stamp(checkout, *args):
    return subprocess.run(
        [sys.executable, str(checkout / "scripts/stamp-version.py"), *args], capture_output=True, text=True
    )


def conf(checkout):
    return json.loads((checkout / "desktop/src-tauri/tauri.conf.json").read_text())


def test_a_beta_tag_stamps_the_full_version_everywhere(checkout):
    done = stamp(checkout, "v0.1.0-beta.4")
    assert done.returncode == 0, done.stderr
    assert 'VERSION = "0.1.0-beta.4"' in (checkout / "backend/app/version.py").read_text()
    # The updater compares this version, so the beta number must be in it.
    assert conf(checkout)["version"] == "0.1.0-beta.4"
    assert conf(checkout)["bundle"]["createUpdaterArtifacts"] is False


def test_anything_but_a_release_tag_is_refused_and_changes_nothing(checkout):
    before = (checkout / "backend/app/version.py").read_text()
    for bad in ("0.1.0", "v0.1", "v0.1.0-beta", "v0.1.0; rm -rf /", "main"):
        assert stamp(checkout, bad).returncode != 0
    assert (checkout / "backend/app/version.py").read_text() == before


def test_signed_update_files_need_the_real_public_key(checkout):
    data = conf(checkout)
    data["plugins"]["updater"]["pubkey"] = "REPLACE_WITH_THE_PUBLIC_KEY_FROM_tauri_signer_generate"
    (checkout / "desktop/src-tauri/tauri.conf.json").write_text(json.dumps(data))
    refused = stamp(checkout, "v0.1.0-beta.4", "--updater-artifacts")
    assert refused.returncode != 0 and "placeholder" in refused.stderr
    assert conf(checkout)["bundle"]["createUpdaterArtifacts"] is False

    data = conf(checkout)
    data["plugins"]["updater"]["pubkey"] = "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3Q="
    (checkout / "desktop/src-tauri/tauri.conf.json").write_text(json.dumps(data))
    done = stamp(checkout, "v0.1.0-beta.4", "--updater-artifacts")
    assert done.returncode == 0, done.stderr
    assert conf(checkout)["bundle"]["createUpdaterArtifacts"] is True


def test_the_app_carries_the_real_update_key():
    pubkey = json.loads((ROOT / "desktop/src-tauri/tauri.conf.json").read_text())["plugins"]["updater"]["pubkey"]
    assert "REPLACE_WITH" not in pubkey and len(pubkey) > 40


def test_the_app_looks_for_updates_only_in_this_repos_feed():
    updater = json.loads((ROOT / "desktop/src-tauri/tauri.conf.json").read_text())["plugins"]["updater"]
    assert updater["endpoints"] == [
        "https://github.com/evenkeel/appalachian-ledger/releases/download/updates/latest.json"
    ]
    assert not any(key.startswith("dangerous") for key in updater)


def load_feed():
    spec = importlib.util.spec_from_file_location("update_feed", ROOT / "scripts/update-feed.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_feed_points_each_computer_at_its_own_signed_file(tmp_path):
    module = load_feed()
    for name in module.PLATFORMS.values():
        (tmp_path / name).write_bytes(b"app")
        (tmp_path / f"{name}.sig").write_text(f"signature of {name}\n")
    when = datetime(2026, 12, 1, 9, 30, tzinfo=UTC)
    feed = module.feed("v0.1.0-beta.4", tmp_path, now=when)
    assert feed["version"] == "0.1.0-beta.4" and feed["pub_date"] == "2026-12-01T09:30:00Z"
    base = "https://github.com/evenkeel/appalachian-ledger/releases/download/v0.1.0-beta.4/"
    assert feed["platforms"] == {
        "darwin-aarch64": {
            "signature": "signature of Appalachian-Bitcoin-mac.app.tar.gz",
            "url": base + "Appalachian-Bitcoin-mac.app.tar.gz",
        },
        "windows-x86_64": {
            "signature": "signature of Appalachian-Bitcoin-windows-setup.exe",
            "url": base + "Appalachian-Bitcoin-windows-setup.exe",
        },
    }


def test_no_feed_without_every_signature(tmp_path):
    module = load_feed()
    for name in module.PLATFORMS.values():
        (tmp_path / name).write_bytes(b"app")
    (tmp_path / "Appalachian-Bitcoin-mac.app.tar.gz.sig").write_text("sig")
    with pytest.raises(FileNotFoundError):
        module.feed("v0.1.0-beta.4", tmp_path)
