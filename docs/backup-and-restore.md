# Backup and restore

## What is in the data folder

Each person on the computer has their own ledger file, and everyone shares one small file:

| File | What it holds |
|---|---|
| `ledger.db` | The first person's ledger: accounts, entries, bills, budgets, goals, settings, audit history and the bitcoin prices their entries used. |
| `ledgers/<random>.db` | One ledger for each other person, laid out the same way. |
| `people.db` | Names, password hashes, sign-ins and a cache of downloaded bitcoin prices. No money records. |
| `backups/before-upgrade-<date>/` | Safety copies the app saved automatically before an upgrade (see below). |

The data folder is `~/Library/Application Support/com.appalachianbitcoin.desktop/` on a Mac and `%APPDATA%\com.appalachianbitcoin.desktop\` on Windows for the desktop app. It is the `/data` volume in Compose, and `data/` in a source checkout.

## Encrypted backup (recommended)

Each person backs up their own ledger:

1. Sign in, open **Settings → Your data → Backup** and enter a passphrase twice.
2. Select **Make encrypted backup**. A `ledger-<date>.albackup` file goes to your downloads. Keep a copy somewhere other than this computer.
3. Store the passphrase separately. Nobody can open the backup without it; there is no recovery key or cloud recovery service.

The backup holds your whole ledger: accounts, entries, postings, categories, prices, budgets, bills, goals, holdings, import history, wallet names and audit history. It does not hold your password, other people's ledgers, live sign-ins or node (RPC) credentials. A Compose install should also keep its deployment settings safe separately.

## Restore

First make a backup of the ledger as it is now. Then open **Settings → Your data → Restore**, choose the `.albackup` file, enter its passphrase and confirm. Before anything is replaced, the app checks the passphrase, the file, its structure and that every journal entry balances. A wrong passphrase, a damaged file or a backup from a newer version of the app is refused, and the current ledger stays as it was.

A restore replaces only the ledger of the person who is signed in. It never touches anyone else's ledger. **You keep signing in with your current name and password**, not the ones in use when the backup was made.

A backup from an earlier version of the app is brought up to date during the restore, inside a temporary copy, so it can be restored directly.

To move a ledger to a new computer: install the app, create a person with the name and password you want, then restore the backup into that person's ledger.

The in-app size limit is 256 MB, which is several hundred years of an ordinary ledger. Keep more than one backup, and now and then test a restore into a separate installation.

## Automatic copies before an upgrade

When a new version of the app needs to change how ledgers are stored, it first copies every ledger it is about to change, plus `people.db`, into `backups/before-upgrade-<date>/` in the data folder. Each copy is checked after it is made. If any copy can't be saved (for example, because the disk is full), the app stops without changing anything and says so. The newest five of these folders are kept, and older ones are removed. Anything else you put in `backups/` is left alone.

Each folder has a `README.txt` that lists which ledgers it holds and the version each was on. To go back after an upgrade:

1. Quit the app.
2. Copy the files from the folder over the ones in the data folder, keeping the same names and subfolders.
3. Open the version of the app you had before. A newer ledger can't be opened by an older app, so use the earlier installer.

These copies are **not encrypted**. They have the same file permissions as the ledgers themselves.

## Offline filesystem backup

To copy the files yourself, stop the app first and copy **the whole data folder**: `ledger.db`, `people.db` and the `ledgers/` folder together. If you copy only `ledger.db`, you lose every other person's ledger.

In a local development checkout:

```sh
# Stop the backend process first.
cp -R data "backup-$(date +%F)"
```

For Compose, copy `/data` from the stopped backend container:

```sh
docker compose stop backend
mkdir -p backup
docker compose cp backend:/data/. backup/
docker compose start backend
```

On the desktop app, quit the app and copy the data folder listed above.

These raw files are **not encrypted**. Keep them on an encrypted disk or encrypt them with your own backup system. Never add database files, exports or secrets to Git. If a future version switches SQLite to WAL mode, copy the `-wal` and `-shm` files too, or use the SQLite backup API.

For raw recovery, keep a copy of the current folder, stop the backend, put the files back (with UID/GID 10001 ownership in Compose) and start the matching application version. Raw recovery skips the checks the in-app restore makes, so run `PRAGMA integrity_check` and `PRAGMA foreign_key_check` on each ledger file before trusting it.

## Upgrading to separate USD and bitcoin budgets

Revision `0003_currency_budgets` keeps existing allowances as combined bitcoin-equivalent budgets. No balances, postings, prices or original amounts are converted, and new budgets for each currency can sit alongside the old ones. The upgrade runs automatically at startup, after the safety copy described above.

This change can't be undone in place: a dollar plan can't be safely turned back into a bitcoin amount without picking a price, which would change its meaning. To go back, use the automatic copy or your own backup from before the upgrade.
