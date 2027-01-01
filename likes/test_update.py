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


# 2026-12-31: its own desktop launcher (and one in the Start menu), made the first time it runs from a place
def test_shortcuts_once_per_place(tmp_path):
    import update
    made = []
    run = lambda script: made.append(script) or True
    exe = r"C:\Users\me\Downloads\X likes.exe"
    assert update.make_shortcuts(tmp_path, exe, run=run) is True
    assert len(made) == 1
    s = made[0]
    assert "GetFolderPath('Desktop')" in s and "Start Menu\\Programs" in s and "X likes.lnk" in s
    assert "TargetPath = 'C:\\Users\\me\\Downloads\\X likes.exe'" in s
    assert update.make_shortcuts(tmp_path, exe, run=run) is False          # already made for this place
    assert len(made) == 1                                                  # (deleted by you? it stays deleted)
    assert update.make_shortcuts(tmp_path, r"D:\Apps\X likes.exe", run=run) is True   # moved: made again
    odd = r"C:\Users\o'brien\X likes.exe"
    update.make_shortcuts(tmp_path, odd, run=run)
    assert "TargetPath = 'C:\\Users\\o''brien\\X likes.exe'" in made[-1]   # quotes can't break the script
    assert update.make_shortcuts(tmp_path / "new", exe, run=lambda s: False) is False   # a failed try is tried again next time
    assert not (tmp_path / "new" / "shortcuts.json").exists()


def test_icon_file(tmp_path):
    import icon
    out = tmp_path / "x.ico"
    icon.write_ico(out)
    assert out.read_bytes()[:4] == b"\x00\x00\x01\x00"                    # a Windows icon
    assert icon.draw(64).size == (64, 64)


def test_window_is_named_and_iconed_x_likes(tmp_path, monkeypatch):
    """The window (and so the taskbar) shows X likes and its red X, not Quarry Go's name and icon."""
    import threading, urllib.request
    import app as A
    from http.server import ThreadingHTTPServer
    monkeypatch.setattr(A, "DATA", tmp_path)
    class Fake:   # only what the handler touches for these pages
        pass
    srv = ThreadingHTTPServer(("127.0.0.1", 0), A.make_handler(Fake()))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    page = urllib.request.urlopen(base + "/?desk=1").read().decode()
    assert "<title>X likes</title>" in page and 'href="/xlikes-icon.png"' in page and "icons/icon-180.png" not in page
    assert 'href="/xlikes.webmanifest"' in page and 'src="js/app.js"' in page or "js/app.js" in page
    png = urllib.request.urlopen(base + "/xlikes-icon.png").read()
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    man = json.loads(urllib.request.urlopen(base + "/xlikes.webmanifest").read())
    assert man["name"] == "X likes"
    srv.shutdown()


def test_no_function_hides_a_module_it_uses():
    """Build 13 crashed on start: tray() had a local `icon` hiding the icon module (UnboundLocalError)."""
    import ast
    for f in ("app.py", "core.py", "update.py", "xfetch.py", "icon.py"):
        tree = ast.parse((Path(__file__).parent / f).read_text(encoding="utf-8"))
        mods = {a.asname or a.name for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
        for fn in ast.walk(tree):
            if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            local = {t.id for n in ast.walk(fn) if isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign))
                     for t in (n.targets if isinstance(n, ast.Assign) else [n.target]) if isinstance(t, ast.Name)}
            local |= {a.arg for a in fn.args.args + fn.args.kwonlyargs}
            used = {n.value.id for n in ast.walk(fn) if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name)}
            clash = (local & mods & used) - {a.arg for a in fn.args.args}
            assert not clash, f"{f}: {fn.name}() has a local {clash} hiding the module"


def test_a_copy_that_does_not_answer_is_not_trusted(monkeypatch):
    """2026-12-31: build 14 found the port held by crashed build 13, opened its window there and quit: blank window."""
    import socket
    import app as A
    s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1)      # holds a port, never answers
    monkeypatch.setattr(A, "PORT", s.getsockname()[1])
    assert A.other_copy_answers() is False
    s.close()


# 2026-12-31: "the big red button hasn't worked in a while"
def test_a_stale_download_is_replaced_by_the_newest(tmp_path, monkeypatch):
    u = update.Updater(tmp_path, log=lambda *a: None); u.build = 12
    d = tmp_path / "update"; d.mkdir(parents=True, exist_ok=True)
    u.dir = d
    (d / "X likes.exe").write_bytes(b"MZ" + b"0" * 2_000_000); (d / "build.json").write_text('{"build": 13}')
    fetched = []
    def fetch(url, timeout=30):
        fetched.append(url)
        return b'{"build": 15, "sha": "abc"}' if "version" in url else b"MZ" + b"1" * 2_000_000
    monkeypatch.setattr(u, "_fetch", fetch)
    assert u.check() == "ready"
    assert json.loads((d / "build.json").read_text())["build"] == 15          # not the old 13
    assert any("version" not in f for f in fetched)


def test_the_restart_starts_the_new_build_with_a_clean_slate(tmp_path, monkeypatch):
    u = update.Updater(tmp_path, log=lambda *a: None); u.build = 14
    u.dir = tmp_path / "update"; u.dir.mkdir(parents=True, exist_ok=True)
    (u.dir / "X likes.exe").write_bytes(b"MZ"); (u.dir / "build.json").write_text('{"build": 15}')
    monkeypatch.setattr(u, "frozen", True)
    monkeypatch.setenv("_PYI_ARCHIVE_FILE", r"C:\Users\me\X likes.exe"); monkeypatch.setenv("_MEIPASS2", r"C:\Temp\_MEI1")
    monkeypatch.setenv("_PYI_PARENT_PROCESS_LEVEL", "1")
    seen = {}
    monkeypatch.setattr(update.subprocess, "Popen", lambda cmd, **k: seen.update(cmd=cmd, **k))
    assert u.apply() is True
    env = seen["env"]
    assert env.get("PYINSTALLER_RESET_ENVIRONMENT") == "1"       # the new build unpacks its own files
    assert not any(k.startswith("_PYI") or k == "_MEIPASS2" for k in env)
    assert "PATH" in env or "Path" in env or len(env) > 1
