import sqlite3

import pytest
from pathlib import Path
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app import db as app_db, startup
from app.db import People, SessionLocal, engine, ledger_engine
from app.people import Person
from app.version import VERSION
from app.main import app
from app.startup import ensure_schema
from conftest import new_account, transaction


def test_direct_api_start_initializes_a_new_database():
    engine.dispose()
    Path(engine.url.database).unlink()
    with TestClient(app) as started:
        assert started.get("/api/health").json() == {"status": "ok"}
        assert started.get("/api/auth/status").json()["initialized"] is False
        result = started.post("/api/auth/setup", json={"username": "owner", "password": "correct-horse-battery-staple"})
        assert result.status_code == 200, result.text
        assert all(row["spending_type"] == "unclassified" for row in started.get("/api/categories").json())


def test_direct_api_start_upgrades_an_existing_ledger(owner):
    account = new_account(owner)
    expense = transaction(owner, account, amount="25")
    # Reproduce a pre-classification ledger without deleting any user records.
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE accounts DROP COLUMN exclude_from_liquid_usd"))
        connection.execute(text("DROP TABLE planning_scenarios"))
        connection.execute(text("DROP TABLE savings_goals"))
        connection.execute(text("DROP TABLE entry_reviews"))
        connection.execute(text("DROP TABLE loan_payments"))
        connection.execute(text("DROP TABLE loan_terms"))
        connection.execute(text("DROP TABLE income_entry_sources"))
        connection.execute(text("DROP TABLE income_source_names"))
        connection.execute(text("DROP TABLE income_sources"))
        connection.execute(text("DROP TABLE income_schedules"))
        connection.execute(text("DROP TABLE card_terms"))
        connection.execute(text("DROP TABLE alert_acknowledgements"))
        connection.execute(text("DROP TABLE alert_settings"))
        connection.execute(text("ALTER TABLE recurring_bills DROP COLUMN pays_account_id"))
        connection.execute(text("ALTER TABLE recurring_bills DROP COLUMN destroyed_on"))
        connection.execute(text("ALTER TABLE categories DROP COLUMN spending_type"))
        connection.execute(text("UPDATE alembic_version SET version_num='0009_expense_costs'"))
    with TestClient(app) as restarted:
        restarted.cookies.update(owner.cookies)
        restarted.headers["X-CSRF-Token"] = owner.headers["X-CSRF-Token"]
        categories = restarted.get("/api/categories").json()
        assert all(row["spending_type"] == "unclassified" for row in categories)
        assert (
            restarted.put(
                f"/api/categories/{expense['category_id']}/spending-type", json={"spending_type": "fixed"}
            ).status_code
            == 200
        )
        report = restarted.get("/api/reports?month=2026-01").json()
        assert all(row["exclude_from_liquid_usd"] is False for row in report["accounts"])
        flow = report["dual"]["USD"]
        assert flow["expenses"] == "25.00" and flow["spending"]["fixed"] == "25.00"
    ensure_schema()  # An already upgraded ledger is safe to start again.
    with SessionLocal() as db:
        assert db.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0019_loans"


def test_api_does_not_start_workers_if_migration_fails(monkeypatch):
    def fail():
        raise RuntimeError("Migration failed")

    monkeypatch.setattr("app.main.ensure_schema", fail)
    monkeypatch.setattr("app.main.PriceWorker.start", lambda self: pytest.fail("Worker started before migration"))
    with pytest.raises(RuntimeError, match="Migration failed"), TestClient(app):
        pass


def _rows(path):
    with sqlite3.connect(path) as conn:
        tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        return {t: sorted(conn.execute(f'SELECT * FROM "{t}"').fetchall(), key=repr) for t in tables}


def _set_back_to_0016(path):
    """Put a current ledger back the way 0016 left it: no income-source tables or statement day yet."""
    for made in app_db._ledgers.values():
        made.dispose()
    with sqlite3.connect(path) as conn:
        for table in ("loan_payments", "loan_terms", "income_entry_sources", "income_source_names", "income_sources"):
            conn.execute(f"DROP TABLE {table}")
        conn.execute("ALTER TABLE income_schedules DROP COLUMN source_id")
        conn.execute("ALTER TABLE card_terms DROP COLUMN statement_day")
        conn.execute("UPDATE alembic_version SET version_num='0016_people'")


def _upgrade_copies():
    return sorted(p for p in startup.BACKUPS.glob(f"{startup.UPGRADE_PREFIX}*") if p.is_dir())


def test_an_upgrade_saves_a_copy_of_every_ledger_first(owner):
    account = new_account(owner)
    transaction(owner, account, amount="25")
    second = TestClient(app)
    made = second.post("/api/auth/setup", json={"username": "second", "password": "another-long-password"})
    assert made.status_code == 200, made.text
    with People() as people:
        other = Path(
            ledger_engine(people.scalar(select(Person.ledger).where(Person.username == "second"))).url.database
        )
    first = Path(engine.url.database)
    _set_back_to_0016(first)
    _set_back_to_0016(other)
    before_first, before_other = _rows(first), _rows(other)
    assert not _upgrade_copies()

    ensure_schema()

    (folder,) = _upgrade_copies()
    data = app_db.DATA_DIR.resolve()
    assert _rows(folder / first.resolve().relative_to(data)) == before_first
    assert _rows(folder / other.resolve().relative_to(data)) == before_other
    assert (folder / "people.db").exists()
    note = (folder / "README.txt").read_text()
    assert "0016_people" in note and "To go back" in note
    # The live ledgers did upgrade, with the money untouched.
    with sqlite3.connect(first) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchone()[0] == "0019_loans"
    assert _rows(first)["journal_entries"] == before_first["journal_entries"]


def test_no_copy_when_nothing_needs_upgrading(owner):
    new_account(owner)
    ensure_schema()
    ensure_schema()
    assert not _upgrade_copies()


def test_only_the_newest_upgrade_copies_are_kept(owner, monkeypatch):
    monkeypatch.setattr(startup, "KEEP_UPGRADE_BACKUPS", 2)
    path = Path(engine.url.database)
    for _ in range(4):
        _set_back_to_0016(path)
        ensure_schema()
    assert len(_upgrade_copies()) == 2
    keepsake = startup.BACKUPS / "my-own-copy.db"
    keepsake.write_bytes(b"")
    _set_back_to_0016(path)
    ensure_schema()
    assert keepsake.exists()  # only the app's own upgrade copies are ever removed


def test_if_the_copy_fails_nothing_is_upgraded(owner, monkeypatch):
    path = Path(engine.url.database)
    _set_back_to_0016(path)
    before = _rows(path)

    def broken(source, dest):
        raise OSError("No space left on device")

    monkeypatch.setattr(startup, "copy_sqlite", broken)
    with pytest.raises(RuntimeError, match="nothing was upgraded"):
        ensure_schema()
    assert _rows(path) == before
    assert not _upgrade_copies()


def test_the_running_version_is_public():
    with TestClient(app) as started:
        assert started.get("/api/version").json() == {"version": VERSION}
