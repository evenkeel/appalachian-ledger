"""Keep every ledger and the shared file on the schema required by the running code."""

import contextlib
import logging
import os
import shutil
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, select, text

from .db import DATA_DIR, FIRST_LEDGER, PEOPLE_FILE, People, SharedBase, engine, ledger_engine, people_engine
from .paths import ALEMBIC_INI
from .version import VERSION
from . import people as _tables  # noqa: F401  (registers the shared tables)
from .people import Person

log = logging.getLogger(__name__)

# Safety copies made before an upgrade changes any file. The newest few are kept.
BACKUPS = DATA_DIR / "backups"
UPGRADE_PREFIX = "before-upgrade-"
KEEP_UPGRADE_BACKUPS = 5


def heads():
    return set(ScriptDirectory.from_config(Config(str(ALEMBIC_INI))).get_heads())


def waiting_revision(target):
    """The revision a ledger is on if an upgrade is about to change it; None if nothing will.

    A brand-new file holds nothing yet, so it needs no copy.
    """
    with target.connect() as connection:
        if not inspect(connection).get_table_names():
            return None
        current = set(MigrationContext.configure(connection).get_current_heads())
    if current == heads():
        return None
    return ", ".join(sorted(current)) or "unversioned"


def copy_sqlite(source, dest):
    """A consistent copy through SQLite's backup API, checked before it is trusted."""
    dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with contextlib.closing(sqlite3.connect(source)) as src, contextlib.closing(sqlite3.connect(dest)) as dst:
        src.backup(dst)
        if dst.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise sqlite3.DatabaseError(f"The copy of {source.name} did not check out")
    os.chmod(dest, 0o600)


def save_before_upgrade(waiting):
    """Copy every ledger about to change, and the shared file, into one dated folder.

    `waiting` maps each ledger's path to the revision it is on. If any copy fails, nothing is
    upgraded: the app stops and says so, and every file stays exactly as it was.
    """
    stamp = datetime.now(UTC).strftime("%Y-%m-%d-%H%M%S")
    folder = BACKUPS / f"{UPGRADE_PREFIX}{stamp}"
    n = 1
    while folder.exists():
        n += 1
        folder = BACKUPS / f"{UPGRADE_PREFIX}{stamp}-{n}"
    try:
        folder.mkdir(parents=True, mode=0o700)
        files = list(waiting)
        if PEOPLE_FILE.exists():
            files.append(PEOPLE_FILE.resolve())
        for path in files:
            copy_sqlite(path, folder / path.relative_to(DATA_DIR.resolve()))
        lines = [
            f"Saved automatically on {stamp} UTC, before Appalachian Bitcoin {VERSION} upgraded these files.",
            "",
            "To go back: quit the app, copy these files over the ones in the data folder (keeping the",
            "same names and folders), then open the version of the app you had before.",
            "",
            "Ledgers and the revision each was on:",
            *(f"  {path.relative_to(DATA_DIR.resolve())}: {revision}" for path, revision in waiting.items()),
        ]
        (folder / "README.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception as exc:
        shutil.rmtree(folder, ignore_errors=True)
        raise RuntimeError(
            f"Could not save a safety copy in {BACKUPS} before upgrading, so nothing was upgraded "
            f"and your ledger is unchanged. Free some disk space and start the app again. ({exc})"
        ) from exc
    log.warning("Saved a safety copy of %d file(s) in %s before upgrading", len(files), folder)
    prune_upgrade_backups()
    return folder


def prune_upgrade_backups():
    """Keep the newest few upgrade copies. Nothing else in the backups folder is touched."""
    made = sorted(
        (p for p in BACKUPS.glob(f"{UPGRADE_PREFIX}*") if p.is_dir()), key=lambda p: (p.stat().st_mtime_ns, p.name)
    )
    for old in made[:-KEEP_UPGRADE_BACKUPS]:
        shutil.rmtree(old, ignore_errors=True)


def migrate(target):
    """Bring one ledger file up to date. Fail loudly; never serve a half-upgraded ledger."""
    config = Config(str(ALEMBIC_INI))
    heads = set(ScriptDirectory.from_config(config).get_heads())
    with target.connect() as connection:
        if set(MigrationContext.configure(connection).get_current_heads()) == heads:
            return
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        connection.commit()


def adopt_first_ledger():
    """The ledger from before people had their own becomes the first person's, where it is.

    Only the name and password are copied out, into the shared file. A safety copy of the
    ledger is saved beside it first. Every money record stays in the same file, unread.
    """
    with People() as people:
        if people.scalar(select(Person.id).limit(1)) is not None:
            return
        with engine.connect() as connection:
            if "users" not in inspect(connection).get_table_names():
                return
            owner = connection.execute(
                text("SELECT username, password_hash, created_at FROM users ORDER BY id LIMIT 1")
            ).first()
        if owner is None or not owner.password_hash:
            return
        keep = FIRST_LEDGER.with_name(FIRST_LEDGER.stem + ".before-people.db")
        if not keep.exists():
            with sqlite3.connect(FIRST_LEDGER) as source, sqlite3.connect(keep) as copy:
                source.backup(copy)
            os.chmod(keep, 0o600)
        people.add(
            Person(
                username=owner.username,
                password_hash=owner.password_hash,
                ledger=FIRST_LEDGER.name,
                created_at=owner.created_at,
            )
        )
        people.commit()


def everyone():
    with People() as people:
        return list(people.scalars(select(Person).order_by(Person.id)))


def ensure_schema():
    SharedBase.metadata.create_all(people_engine)
    # Before any file changes, copy every ledger an upgrade is about to touch.
    targets = [engine] + [ledger_engine(p.ledger) for p in everyone() if p.ledger != FIRST_LEDGER.name]
    waiting = {}
    for target in targets:
        revision = waiting_revision(target)
        if revision is not None:
            waiting[Path(target.url.database).resolve()] = revision
    if waiting:
        save_before_upgrade(waiting)
    adopt_first_ledger()
    migrate(engine)
    for person in everyone():
        migrate(ledger_engine(person.ledger))
