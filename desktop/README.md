# Desktop app

A normal Mac and Windows program that people download, double-click and use.
It does not need Docker, Python or a terminal.

## How it works

- `engine.py` starts the same Python engine the Docker install runs, on one local
  port (47821, or a free one if that is taken). It serves the API and the built interface.
- PyInstaller freezes the engine, its migrations and `frontend/dist` into
  `engine-dist/ledger-engine` (`engine.spec`, run by `build-engine.sh`).
- A small Tauri program (`src-tauri/`) shows a loading screen, starts the engine, waits
  until it answers and then opens the ledger in the app's own window. Quitting the app
  closes the engine's input, and it stops cleanly.
- The ledger lives in the computer's app-data folder:
  `~/Library/Application Support/com.appalachianbitcoin.desktop/` on a Mac and
  `%APPDATA%\com.appalachianbitcoin.desktop\` on Windows (`ledger.db`, `people.db` and `ledgers/` for other people, `backups/` for the copies saved before each upgrade, plus `engine.log` for problems; see `docs/backup-and-restore.md`). Only one copy can run at a time.

## Updates

Settings → Updates (desktop app only) has a **Check for updates** button. Nothing checks on its
own. When pressed, the app reads `latest.json` from the repository's `updates` release. If a newer
version is listed, **Update now** downloads it and verifies its signature against the public key
built into the app. Then the app stops the engine the same way Quit does (so the ledger finishes
writing), installs the new version and opens again. On a Mac the app is replaced in place. On
Windows the installer runs on its own with a progress bar. If the signature doesn't match,
nothing is installed and the engine keeps running. If installing fails after the engine stopped,
the app opens again on the old version. Every step is noted in `engine.log`. When the new
version first starts, it saves a safety copy of every ledger before any upgrade (see
`docs/backup-and-restore.md`).

How it's wired: the ledger page is served by the engine at `http://127.0.0.1:<port>`, which
Tauri treats as a remote site. `src-tauri/capabilities/updates.json` lets that page, and only
that page, call the app's two commands, `check_update` and `install_update`. The updater
plugin's own commands are not exposed to it.

Testers on beta.3 or older have to install one more time by hand. Their copy doesn't have the
button yet.

### Signing updates (one-time setup)

Updates are signed with a key pair that belongs to the project, separate from Apple or Windows
code signing. Only the owner should hold the private key.

1. On your own computer, in `desktop/`: `npx tauri signer generate -w ~/.tauri/appalachian-bitcoin.key`.
   Choose a password and keep both the key file and the password somewhere safe (a password
   manager). If they're lost, installed copies can't update anymore and everyone has to
   reinstall by hand.
2. In the GitHub repository, go to Settings → Secrets and variables → Actions and add
   `TAURI_SIGNING_PRIVATE_KEY` (the contents of the key file) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Paste the contents of `~/.tauri/appalachian-bitcoin.key.pub` into `plugins.updater.pubkey`
   in `src-tauri/tauri.conf.json`, replacing the placeholder, and commit it. The public key is
   meant to be public.

Until then, a version tag fails at "Stamp the release version" with a message pointing here,
so no release ships with an updater that can't verify anything.

## Build (Windows)

GitHub's Windows machines build the installer (`.github/workflows/desktop.yml`): from Git
Bash, `sh build-engine.sh`, then `npx tauri build --bundles nsis` in `desktop/`.

## Build (Mac)

Needs Node, Rust (`brew install rustup && rustup-init`) and a standard Python 3.12
(`brew install python@3.12`). Some standalone Python builds freeze without working
OpenSSL, which breaks live prices.

```sh
cd desktop
npm install
npm run build
```

The app and the `.dmg` land in `src-tauri/target/release/bundle/`. It is not signed
yet, so the first open needs System Settings → Privacy & Security → Open Anyway.

`npm run icons` remakes the app icons from `icon.svg`.
