"""X likes app: looking for, downloading and swapping in a newer build."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import update  # noqa: E402

EXE = b"MZ" + b"\0" * 1_200_000


def fake(version, exe=EXE, calls=None):
    def f(url, timeout=30):
        if calls is not None:
            calls.append(url)
        if "version" in url:
            if isinstance(version, Exception):
                raise version
            return json.dumps(version).encode()
        return exe
    return f


def test_newer_build_downloads_and_waits(tmp_path):
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake({"build": 7, "sha": "abc"}))
    u.build = 5
    assert u.check() == "ready" and u.latest == 7
    assert (tmp_path / "update" / "X likes.exe").read_bytes()[:2] == b"MZ" and u.pending()
    calls = []
    u._fetch = fake({"build": 7}, calls=calls)
    assert u.check() == "ready" and not any("X.likes.exe" in c for c in calls)   # already downloaded: not again


def test_same_build_is_current(tmp_path):
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake({"build": 5}))
    u.build = 5
    assert u.check() == "current" and u.pending() is None


def test_no_network_and_bad_download(tmp_path):
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake(OSError("offline")))
    assert u.check() == "failed" and "offline" in u.error
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake({"build": 9}, exe=b"<html>nope</html>"))
    assert u.check() == "failed" and u.pending() is None


def test_apply_from_source_does_nothing(tmp_path):
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake({"build": 7}))
    u.check()
    assert u.apply() is False   # run from source (not the built program): nothing to swap


def test_apply_writes_the_swap_script(tmp_path, monkeypatch):
    u = update.Updater(tmp_path, log=lambda m: None, fetch=fake({"build": 7}))
    u.build = 5
    u.check()
    u.frozen = True
    exe = tmp_path / "Downloads" / "X likes.exe"
    monkeypatch.setattr(update.sys, "executable", str(exe))
    started = []
    monkeypatch.setattr(update.subprocess, "Popen", lambda cmd, **k: started.append(cmd))
    assert u.apply() is True
    bat = (tmp_path / "update" / "swap.cmd").read_text()
    assert started and started[0][:2] == ["cmd", "/c"]
    assert f'move /y "{tmp_path / "update" / "X likes.exe"}" "{exe}"' in bat
    assert f'start "" "{exe}" --after-update --no-window' in bat
    assert bat.index("tasklist") < bat.index("move /y") < bat.index("start ")   # waits, swaps, then starts
