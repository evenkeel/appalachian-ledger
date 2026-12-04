"""The desktop engine's stop: straight away once the window closes, but never in the middle of a save."""

import importlib.util
import io
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from app.db import write_lock

ROOT = Path(__file__).resolve().parents[2]


def load_engine():
    spec = importlib.util.spec_from_file_location("desktop_engine", ROOT / "desktop" / "engine.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def watch(monkeypatch, engine):
    """Run the window watch with the window already closed. Returns the server and an event set on exit."""
    left = threading.Event()
    monkeypatch.setattr(engine.sys, "stdin", io.StringIO(""))
    monkeypatch.setattr(engine.os, "_exit", lambda code: left.set())
    server = SimpleNamespace(should_exit=False)
    engine.stop_when_window_closes(server)
    return server, left


def test_engine_leaves_at_once_when_the_window_closes(monkeypatch):
    server, left = watch(monkeypatch, load_engine())
    try:
        assert left.wait(1)
        assert server.should_exit is True
    finally:
        write_lock.release()  # the real engine exits holding it


def test_engine_waits_for_a_save_in_progress(monkeypatch):
    with write_lock:
        server, left = watch(monkeypatch, load_engine())
        time.sleep(0.2)
        assert not left.is_set()
    try:
        assert left.wait(1)
    finally:
        write_lock.release()
