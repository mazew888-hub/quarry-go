"""X likes: a small personal app that takes over X likes from Quarry.

- Sits in the tray. Looks for new likes once a day (8 am; on start if the PC was off then) and on Get latest.
- Its window is Quarry Go's own Sort screen (served from here, ?desk=1), so sorting at the desk feels the same.
- Swaps files with Quarry Go through Quarry Sync on Google Drive: writes "phone/X likes for phone.json",
  reads Keep / Skip / Undo from "phone/actions".
- Every keep goes into "ready/X likes.quarrylinks", which Quarry imports (skipping what it already has).

Run: X likes.exe (built by GitHub Actions), or `python app.py` with the quarry-go folder next to likes/.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

if len(sys.argv) > 1 and sys.argv[1] == "--gallery-dl":   # the fetch's child process (see xfetch.py)
    import xfetch
    sys.exit(xfetch.run_gallery_dl(sys.argv[2:]))

import core
import icon as art  # the red X (not `icon`: the tray has a local of that name)
import update
import xfetch

APP = "X likes"
PORT = 47321          # fixed: the window's saved state (which phone it is, unsent choices) belongs to this address
DATA = Path(os.environ.get("XLIKES_DATA") or Path(os.environ.get("APPDATA") or Path.home() / ".config") / APP)
WEB = Path(getattr(sys, "_MEIPASS", "")) / "web" if getattr(sys, "frozen", False) else Path(__file__).resolve().parent.parent
CHECK_ACTIONS_EVERY = 60  # seconds between looks at Quarry Sync for the phone's choices

DEFAULTS = {"x_user": "", "cookies_file": "", "cookies_browser": "", "sync_folder": "", "fetch_time": "08:00",
            "ig_collection": "", "ig_cookies_file": "",
            "start_with_windows": "on",
            "machine": socket.gethostname()}


def log(msg):
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        with open(DATA / "log.txt", "a", encoding="utf-8") as f:
            f.write(f"{datetime.now():%Y-%m-%d %H:%M:%S}  {msg}\n")
    except OSError:
        pass


def quarry_dirs():
    base = Path(os.environ.get("APPDATA") or Path.home() / ".config")
    return [d for d in (base / "Quarry" / "library", base / "Sketchbook" / "library") if d.is_dir()]


def quarry_settings():
    """What desktop Quarry already knows (X username, login, Quarry Sync), to start from."""
    base = Path(os.environ.get("APPDATA") or Path.home() / ".config")
    for d in quarry_dirs():
        s = core.read_json(d / "settings.json")
        if isinstance(s, dict):
            out = {"x_user": s.get("x_user") or ""}
            if s.get("cookies_browser") == "cookies.txt file":
                out["cookies_file"] = s.get("cookies_file") or ""
            elif s.get("cookies_browser") not in (None, "", "none"):
                out["cookies_browser"] = s["cookies_browser"]
            sf = (s.get("sync_folder") or "").strip()
            if sf:
                out["sync_folder"] = sf if Path(sf).name == "Quarry Sync" else str(Path(sf) / "Quarry Sync")
            return out
    return {}


class App:
    def __init__(self):
        DATA.mkdir(parents=True, exist_ok=True)
        self.cfg_path = DATA / "config.json"
        cfg = core.read_json(self.cfg_path)
        if not isinstance(cfg, dict):
            cfg = {**DEFAULTS, **quarry_settings()}
            core.write_text(self.cfg_path, json.dumps(cfg, indent=1))
        self.cfg = {**DEFAULTS, **cfg}
        self.store = core.Store(DATA)
        st = self.store
        n = {k: sum(1 for p in st.posts.values() if p["status"] == k) for k in ("kept", "skipped", "done", "new")}
        log(f"your sorting: {n['kept']} kept, {n['skipped']} skipped, {n['done']} already in Quarry, {n['new']} to sort")
        if st.restored_from:
            log(f"state.json couldn't be read: brought your sorting back from backups/{st.restored_from}")
        self.lock = threading.RLock()
        self.fetching = threading.Lock()
        self.last_auto = (core.read_json(DATA / "auto.json") or {}).get("day")
        self.status = ""
        self.updater = update.Updater(DATA, log=log)
        self.updater.tidy()
        self.notify = lambda msg: None      # the tray fills this in
        self.from_quarry()
        self.start_with_windows()

    def start_with_windows(self):
        try:
            update.set_start_with_windows(self.cfg.get("start_with_windows", "on") != "off")
        except OSError as e:
            log(f"start with Windows: {e}")

    def check_updates(self, quiet=True):
        was = self.updater.state
        state = self.updater.check()
        if state == "ready" and (was != "ready" or not quiet):
            self.notify(f"Update ready (build {self.updater.latest}): Restart to update, in the window or here.")
        elif not quiet:
            self.notify({"current": "You're on the newest build.", "failed": "Couldn't reach GitHub to check."}.get(state, state))
        return state

    def restart_to_update(self):
        if self.updater.apply():
            threading.Timer(0.8, lambda: os._exit(0)).start()   # let the answer get out first; then the swap runs
            return True
        return False

    def from_quarry(self):
        """Likes you sorted in Quarry before (and X posts already in its library) aren't offered again."""
        n = 0
        with self.lock:
            for d in quarry_dirs():
                n += core.import_quarry(self.store, d / "library.sqlite3")
            if n:
                self.publish()
                log(f"{n} likes already sorted in Quarry: taken off the pile")
        return n

    # ------------------------------------------------------------------ settings
    def save_cfg(self, new):
        with self.lock:
            for k in DEFAULTS:
                if k in new and isinstance(new[k], str):
                    self.cfg[k] = new[k].strip().strip('"')
            core.write_text(self.cfg_path, json.dumps(self.cfg, indent=1))

    def ready(self, optional=True):
        """What's still needed. optional: Instagram too (it never stops X from working)."""
        problems = []
        if not xfetch.x_user_name(self.cfg.get("x_user")):
            problems.append("your X username")
        if not xfetch.cookie_args(self.cfg):
            f = (self.cfg.get("cookies_file") or "").strip()
            problems.append(f"your X login: there's no file at {f}" if f else "your X login (cookies.txt)")
        if optional and (self.cfg.get("ig_collection") or "").strip():
            if not xfetch.ig_collection_url(self.cfg["ig_collection"]):
                problems.append("the Instagram collection link (open the collection on instagram.com and copy its address)")
            elif not xfetch.ig_cookie_args(self.cfg):
                problems.append("your Instagram login (cookies.txt)")
        if not self.sync_ok():
            f = (self.cfg.get("sync_folder") or "").strip()
            problems.append(f"the Quarry Sync folder: there's no folder at {f}" if f else "the Quarry Sync folder")
        return problems

    def sync_ok(self):
        sf = self.cfg.get("sync_folder") or ""
        return bool(sf) and Path(sf).is_dir()

    # ------------------------------------------------------------------ the work
    def publish(self):
        with self.lock:
            self.store.save()
            if self.sync_ok():
                return core.publish(self.store, self.cfg["sync_folder"], self.cfg.get("machine") or "")
            return self.store.phone_file(self.cfg.get("machine") or "")

    def take_phone(self):
        if not self.sync_ok():
            return 0
        with self.lock:
            n = core.take_phone_actions(self.store, self.cfg["sync_folder"])
            if n:
                self.publish()
                log(f"carried out {n} choices from the phone")
            return n

    def fetch(self):
        """Looks for new likes. One at a time: a second Get latest while one runs waits for it."""
        with self.fetching:
            self.status = "Looking for new likes…"
            try:
                with self.lock:
                    cfg = dict(self.cfg)
                self.from_quarry()
                # Until the whole list of likes has been walked once, don't stop at likes it already knows:
                # older ones, never fetched by Quarry or here, wait further down. After that, a look stops
                # once it has caught up.
                walked = self.store.meta.get("walked")
                cursor = None if walked else self.store.meta.get("cursor")
                self.status = "Looking for new likes…" if walked else "Going through all your likes…"
                last_pub = [time.time()]

                def progress(f):
                    if time.time() - last_pub[0] > 20:   # show what's found so far while it keeps looking
                        last_pub[0] = time.time()
                        self.publish()
                found = xfetch.fetch(self.store, cfg, known_stop=core.KNOWN_RUN_STOP if walked else None,
                                     cursor=cursor, on_post=progress, lock=self.lock)
                with self.lock:
                    self.store.x_checked = core.iso_now()
                    if not walked:
                        if found["complete"]:
                            self.store.meta["walked"] = core.iso_now()
                            self.store.meta.pop("cursor", None)
                            log("walked every like: from now on each look stops once it's caught up")
                        elif found["cursor"]:
                            self.store.meta["cursor"] = found["cursor"]
                            log("X cut the walk short: the next look carries on from there")
                found["walking"] = not self.store.meta.get("walked")
                if xfetch.ig_collection_url(cfg.get("ig_collection")):
                    self.status = "Looking at your Instagram collection…"
                    try:
                        ig = xfetch.fetch_instagram(self.store, cfg, lock=self.lock)
                        found["new"] += ig["new"]
                        found["instagram"] = ig["new"]
                        log(f"instagram: {ig['new']} new of {ig['posts']} in the collection"
                            + (f"; errors: {ig['errors'][:2]}" if ig["errors"] else ""))
                    except Exception as e:  # noqa: BLE001 - Instagram trouble never stops X
                        found["instagram_error"] = str(e)[:200]
                        log(f"instagram failed: {e}")
                self.publish()
                log(f"fetch: {found['new']} new of {found['posts']} looked at"
                    + (f"; errors: {found['errors'][:3]}" if found["errors"] else ""))
                if not found["posts"] and found["errors"]:
                    raise RuntimeError("X didn't answer: " + found["errors"][0][:200])
                return found
            finally:
                self.status = ""

    def daily(self):
        """Once a day at fetch_time; if the PC was off (or asleep) then, as soon as it's back."""
        now = datetime.now()
        try:
            hh, mm = (int(x) for x in (self.cfg.get("fetch_time") or "08:00").split(":"))
        except ValueError:
            hh, mm = 8, 0
        due = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        day = now.strftime("%Y-%m-%d")
        if now >= due and self.last_auto != day and not self.ready(optional=False):
            self.last_auto = day
            core.write_text(DATA / "auto.json", json.dumps({"day": day}))
            try:
                self.fetch()
            except Exception as e:  # noqa: BLE001
                log(f"daily fetch failed: {e}")

    def loop(self):
        last_take, last_update = 0, time.time() - update.CHECK_EVERY + 60   # first look a minute after start
        while True:
            try:
                if time.time() - last_update > update.CHECK_EVERY:
                    last_update = time.time()
                    threading.Thread(target=self.check_updates, daemon=True).start()
                if time.time() - last_take > CHECK_ACTIONS_EVERY:
                    last_take = time.time()
                    self.take_phone()
                self.daily()
            except Exception:  # noqa: BLE001 - keep going whatever happens
                log("loop: " + traceback.format_exc()[-800:])
            time.sleep(20)


# --------------------------------------------------------------------------- the local web server

def make_handler(app):
    class H(SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=str(WEB), **k)

        def log_message(self, *a):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def _json(self, obj, code=200):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            try:
                return json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return {}

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/api/xlikes":
                app.take_phone()
                return self._json(app.publish())
            if u.path == "/api/update":
                return self._json(app.updater.info())
            if u.path == "/api/config":
                return self._json({"config": app.cfg, "missing": app.ready(), "status": app.status,
                                   "x_checked": app.store.x_checked, "left": len(app.store.queue()),
                                   "kept": len(app.store.kept())})
            if u.path in ("/settings", "/settings.html"):
                return self._page(SETTINGS_HTML)
            # its own name and icon for the window and the taskbar (not Quarry Go's)
            if u.path in ("/", "/index.html"):
                try:
                    return self._page(window_page())
                except OSError:
                    return super().do_GET()
            if u.path == "/xlikes-icon.png":
                return self._bytes(art.png(180), "image/png")
            if u.path == "/xlikes.webmanifest":
                return self._bytes(json.dumps(MANIFEST).encode(), "application/manifest+json")
            return super().do_GET()

        def do_POST(self):
            u = urlparse(self.path)
            try:
                if u.path == "/api/actions":
                    b = self._body()
                    with app.lock:
                        acts = [a for a in b.get("actions") or [] if isinstance(a, dict)]
                        done = app.store.apply(str(b.get("phone") or ""), acts)
                        pf = app.publish()
                    if done:
                        ops = [a.get("op") for a in acts]
                        log(f"sorted at the desk: {ops.count('keep')} kept, {ops.count('skip')} skipped, {ops.count('undo')} undone ({pf.get('left', '?')} left)")
                    elif acts:
                        log(f"desk sent {len(acts)} choices already carried out (numbers up to {max(int(a.get('n') or 0) for a in acts)})")
                    return self._json(pf)
                if u.path == "/api/fetch":
                    missing = app.ready(optional=False)
                    if missing:
                        return self._json({"error": "First set up " + " and ".join(missing) + ": tray icon › Settings."}, 400)
                    return self._json(app.fetch())
                if u.path == "/api/update/check":
                    app.check_updates(quiet=True)
                    return self._json(app.updater.info())
                if u.path == "/api/update/apply":
                    ok = app.restart_to_update()
                    return self._json({**app.updater.info(), "restarting": ok}, 200 if ok else 409)
                if u.path == "/api/config":
                    app.save_cfg(self._body())
                    app.start_with_windows()
                    app.publish()
                    return self._json({"config": app.cfg, "missing": app.ready()})
            except Exception as e:  # noqa: BLE001
                log("api: " + traceback.format_exc()[-800:])
                return self._json({"error": str(e)}, 500)
            self.send_error(404)

        def _bytes(self, body, kind):
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)

        def _page(self, html):
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    return H


MANIFEST = {"name": "X likes", "short_name": "X likes", "display": "standalone", "background_color": "#1c1e23",
            "icons": [{"src": "/xlikes-icon.png", "sizes": "180x180", "type": "image/png"}]}


def window_page():
    """Quarry Go's page, named and iconed as X likes."""
    h = (WEB / "index.html").read_text(encoding="utf-8")
    h = h.replace("<title>Quarry Go</title>", "<title>X likes</title>")
    h = re.sub(r'<link rel="manifest"[^>]*>', '<link rel="manifest" href="/xlikes.webmanifest">', h)
    h = re.sub(r'<link rel="(apple-touch-icon|icon)"[^>]*>', '', h)
    return h.replace("</title>", '</title>\n<link rel="icon" type="image/png" sizes="180x180" href="/xlikes-icon.png">', 1)


SETTINGS_HTML = """<!doctype html><meta charset="utf-8"><title>X likes · Settings</title><link rel="icon" type="image/png" href="/xlikes-icon.png">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;background:#1e2024;color:#e8e6e3;font:15px/1.45 system-ui,Segoe UI,sans-serif;display:grid;place-items:center;min-height:100vh}
main{width:min(520px,92vw);padding:28px;border-radius:22px;background:#1e2024;box-shadow:8px 8px 18px #131417,-6px -6px 16px #2a2d33}
h1{margin:0 0 4px;font-size:22px} p{margin:0 0 18px;color:#9a9ca3;font-size:13px}
label{display:block;margin:14px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9a9ca3}
input{width:100%;box-sizing:border-box;height:42px;border:0;border-radius:12px;padding:0 14px;background:#191b1f;color:#e8e6e3;font:15px system-ui;box-shadow:inset 3px 3px 7px #121316,inset -3px -3px 7px #26292e}
small{display:block;margin-top:5px;color:#7c7f86;font-size:12px}
button{margin-top:22px;width:100%;height:46px;border:0;border-radius:14px;background:#e5484d;color:#fff;font:600 15px system-ui;cursor:pointer}
#msg{margin-top:12px;font-size:13px;color:#f5d153;min-height:1em}
</style>
<main><h1>X likes</h1><p>Filled in from desktop Quarry where it could be.</p>
<label>X username</label><input id="x_user" placeholder="asher_harman">
<label>X login: cookies.txt file</label><input id="cookies_file" placeholder="C:\\Users\\you\\Documents\\x cookies.txt"><small>The same file Quarry used (Settings › Logins). Paste its path; Explorer's "Copy as path" is fine.</small>
<label>Quarry Sync folder</label><input id="sync_folder" placeholder="G:\\My Drive\\Quarry Sync"><small>The folder on Google Drive that Quarry Go saves into.</small>
<label>Instagram: saved collection link (optional)</label><input id="ig_collection" placeholder="https://www.instagram.com/you/saved/reference/17890000000000000/"><small>On instagram.com, open Saved › your collection, and copy the address. Posts you save into it are sorted here too.</small>
<label>Instagram login: cookies.txt file</label><input id="ig_cookies_file" placeholder="C:\\Users\\you\\Documents\\instagram cookies.txt"><small>Export it from instagram.com the same way as X's.</small>
<label>Look for new likes every day at</label><input id="fetch_time" placeholder="08:00">
<label style="display:flex;gap:10px;align-items:center;text-transform:none;letter-spacing:0;font-size:14px;color:#e8e6e3"><input type="checkbox" id="sww" style="width:20px;height:20px;box-shadow:none"> Start with Windows (in the tray, so 8 am is never missed)</label>
<div style="display:flex;gap:10px;align-items:center;margin-top:18px"><span id="ver" style="flex:1;color:#9a9ca3;font-size:13px"></span><button id="upd" type="button" style="margin:0;width:auto;padding:0 16px;height:38px;background:#2a2d33">Check for updates</button></div>
<button id="save">Save</button><div id="msg"></div></main>
<script>
const F=['x_user','cookies_file','ig_collection','ig_cookies_file','sync_folder','fetch_time'];
const ver=u=>{document.getElementById('ver').textContent=(u.build?'Build '+u.build:'Build: dev')+(u.state==='ready'?' · update ready':u.state==='current'?' · newest':u.state==='failed'?' · couldn’t check':'');
 const b=document.getElementById('upd');b.textContent=u.state==='ready'?'Restart to update':u.state==='checking'||u.state==='downloading'?'Checking…':'Check for updates';};
fetch('/api/update').then(r=>r.json()).then(ver);
document.getElementById('upd').onclick=async()=>{const u=await (await fetch('/api/update')).json();
 if(u.state==='ready'){await fetch('/api/update/apply',{method:'POST'});document.getElementById('ver').textContent='Restarting…';setTimeout(()=>location.reload(),6000);return;}
 ver({...u,state:'checking'});ver(await (await fetch('/api/update/check',{method:'POST'})).json());};
const show=j=>{document.getElementById('sww').checked=(j.config.start_with_windows||'on')!=='off';for(const k of F)document.getElementById(k).value=j.config[k]||'';
 document.getElementById('msg').textContent=j.missing.length?'Still needed: '+j.missing.join(', '):'All set. Sorting opens from the tray icon.';};
fetch('/api/config').then(r=>r.json()).then(show);
document.getElementById('save').onclick=async()=>{const b={start_with_windows:document.getElementById('sww').checked?'on':'off'};for(const k of F)b[k]=document.getElementById(k).value;
 show(await (await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)})).json());};
</script>"""


# --------------------------------------------------------------------------- window and tray

def edge():
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
        if base:
            p = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if p.is_file():
                return str(p)
    return shutil.which("msedge") or shutil.which("chrome") or shutil.which("google-chrome")


def open_window(path="/?desk=1#/sort"):
    url = f"http://127.0.0.1:{PORT}{path}"
    b = edge()
    if b:
        # its own profile: Quarry Go's saved state stays put, and it never touches your normal browsing
        subprocess.Popen([b, f"--app={url}", f"--user-data-dir={DATA / 'window'}", "--window-size=520,940",
                          "--autoplay-policy=no-user-gesture-required", "--no-first-run"],
                         creationflags=xfetch.NO_WINDOW)
    else:
        webbrowser.open(url)


def tray(app):
    try:
        import pystray
        from PIL import Image, ImageDraw  # noqa: F401 (icon.draw needs it)
    except ImportError:
        log("no tray (pystray missing): running without an icon")
        while True:
            time.sleep(3600)
    img = art.draw(64)

    def latest(icon, _item):
        def run():
            try:
                f = app.fetch()
                icon.notify(f"{f['new']} new to sort" if f["new"] else "Nothing new on X", APP)
            except Exception as e:  # noqa: BLE001
                icon.notify(str(e)[:200], APP)
        threading.Thread(target=run, daemon=True).start()

    app.notify = lambda msg: icon_ref[0] and icon_ref[0].notify(msg[:240], APP)
    icon_ref = [None]

    def check(icon, _item):
        threading.Thread(target=lambda: app.check_updates(quiet=False), daemon=True).start()

    menu = pystray.Menu(
        pystray.MenuItem("Sort likes", lambda i, _: open_window(), default=True),
        pystray.MenuItem("Get latest", latest),
        pystray.MenuItem("Settings", lambda i, _: open_window("/settings")),
        pystray.MenuItem("Open the ready list folder", lambda i, _: os.startfile(str(Path(app.cfg["sync_folder"]) / "ready"))
                         if app.sync_ok() and hasattr(os, "startfile") else None),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(lambda _i: f"Restart to update (build {app.updater.latest})" if app.updater.state == "ready"
                         else "Check for updates", lambda i, it: app.restart_to_update() if app.updater.state == "ready" else check(i, it)),
        pystray.MenuItem(lambda _i: f"Build {app.updater.build or 'dev'}", None, enabled=False),
        pystray.MenuItem("Quit", lambda i, _: (i.stop(), os._exit(0))))
    icon = pystray.Icon("xlikes", img, APP, menu)
    icon_ref[0] = icon
    icon.run()


def other_copy_answers():
    """True if the X likes already on the port answers (so a new start just shows its window)."""
    import urllib.request
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/api/update", timeout=3) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001
        return False


def main():
    server = None
    for _ in range(40 if "--after-update" in sys.argv else 1):   # after an update the old one is still letting go
        try:
            server = ThreadingHTTPServer(("127.0.0.1", PORT), None)
            break
        except OSError:
            time.sleep(0.5)
    if server is None and not other_copy_answers():
        # the port is held by a copy that doesn't answer (closing, or stuck): wait for it to let go and take over
        for _ in range(30):
            try:
                server = ThreadingHTTPServer(("127.0.0.1", PORT), None)
                break
            except OSError:
                time.sleep(0.5)
    if server is None:
        open_window()   # already running and answering: just show it
        return
    try:
        app = App()
    except core.StateUnreadable as e:
        log(f"stopped: {e}")
        msg = ("X likes couldn't read your sorting file, and there's no backup to use, so it stopped instead of "
               "starting over it.\n\nYour file is untouched:\n" + str(DATA / "state.json") + "\n\nSend this to Claude.")
        if os.name == "nt":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, msg, "X likes", 0x10)
        else:
            print(msg)
        return
    server.RequestHandlerClass = make_handler(app)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    threading.Thread(target=app.loop, daemon=True).start()
    log("started")
    if os.name == "nt" and getattr(sys, "frozen", False):   # its own desktop and Start menu launchers
        threading.Thread(target=lambda: update.make_shortcuts(DATA, sys.executable) and log("made the desktop and Start menu shortcuts"), daemon=True).start()
    if "--no-window" not in sys.argv:
        open_window("/settings" if app.ready() else "/?desk=1#/sort")
    if "--headless" in sys.argv:
        while True:
            time.sleep(3600)
    tray(app)


if __name__ == "__main__":
    main()
