"""Keeping the X likes app up to date, and starting it with Windows.

Every build (GitHub Actions) stamps its number into the program (build.json) and publishes, next to
X.likes.exe on the "x-likes" release, x-likes-version.json: {"build": N, "sha": "abc1234"}.

- check(): looks at that file (on start, every few hours, and from the Check for updates button).
- A newer build downloads quietly into the app's folder; nothing changes until you say so.
- apply(): Windows lets a running program be renamed but not overwritten, so the running one steps aside
  (X likes.old.exe), the new one takes its name, starts, and this one quits. The next start tidies up.
"""
import json
import os
import subprocess
import sys
import threading
import urllib.request
from pathlib import Path

REPO = "mazew888-hub/quarry-go"
BASE = f"https://github.com/{REPO}/releases/download/x-likes/"
VERSION_URL = BASE + "x-likes-version.json"
EXE_URL = BASE + "X.likes.exe"
CHECK_EVERY = 4 * 3600


def ssl_context():
    """Trust what Windows trusts. A work network that checks web traffic signs it with the company's own
    certificate, which Windows knows (IT puts it there) but Python's own list doesn't, so checks failed with
    CERTIFICATE_VERIFY_FAILED. truststore asks Windows to verify instead; checking is never switched off."""
    import ssl
    try:
        import truststore
        return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    except ImportError:
        return ssl.create_default_context()
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def this_build():
    """The build number stamped into this program (0 when run from source)."""
    here = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
    try:
        return int(json.loads((here / "build.json").read_text(encoding="utf-8")).get("build") or 0)
    except (OSError, ValueError):
        return 0


class Updater:
    def __init__(self, data_dir, log=print, fetch=None):
        self.dir = Path(data_dir) / "update"
        self.log = log
        self.build = this_build()
        self.latest = None          # newest build GitHub has, once looked
        self.state = "idle"         # idle | checking | downloading | ready | current | failed
        self.error = ""
        self.lock = threading.Lock()
        self._fetch = fetch or self._urlopen
        self.frozen = getattr(sys, "frozen", False)

    @staticmethod
    def _urlopen(url, timeout=30):
        req = urllib.request.Request(url, headers={"User-Agent": "X-likes-updater", "Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=timeout, context=ssl_context()) as r:
            return r.read()

    def info(self):
        return {"build": self.build, "latest": self.latest, "state": self.state, "error": self.error,
                "can_update": self.frozen}

    def pending(self):
        p = self.dir / "X likes.exe"
        meta = self.dir / "build.json"
        try:
            b = int(json.loads(meta.read_text()).get("build") or 0)
        except (OSError, ValueError):
            return None
        return p if p.is_file() and b > self.build else None

    def check(self):
        """Looks for a newer build and downloads it. Returns the state."""
        if not self.lock.acquire(blocking=False):
            return self.state
        try:
            self.state, self.error = "checking", ""
            v = json.loads(self._fetch(VERSION_URL + f"?t={os.getpid()}"))
            self.latest = int(v.get("build") or 0)
            if self.latest <= self.build:
                self.state = "current"
                return self.state
            if self.pending():
                self.state = "ready"
                return self.state
            self.state = "downloading"
            data = self._fetch(EXE_URL, timeout=300)
            if len(data) < 1_000_000 or data[:2] != b"MZ":
                raise RuntimeError("the download wasn't a Windows program")
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = self.dir / "X likes.exe.part"
            tmp.write_bytes(data)
            os.replace(tmp, self.dir / "X likes.exe")
            (self.dir / "build.json").write_text(json.dumps({"build": self.latest, "sha": v.get("sha", "")}))
            self.state = "ready"
            self.log(f"update: build {self.latest} downloaded (running {self.build})")
            return self.state
        except Exception as e:  # noqa: BLE001 - no network, GitHub down: try again later
            self.state, self.error = "failed", str(e)[:200]
            self.log(f"update check failed: {e}")
            return self.state
        finally:
            self.lock.release()

    def apply(self, args=("--no-window",)):
        """Swaps in the downloaded build and starts it. Returns False if there's nothing to swap."""
        new = self.pending()
        if not new or not self.frozen:
            return False
        exe = Path(sys.executable)
        old = exe.with_name(exe.stem + ".old.exe")
        try:
            if old.exists():
                old.unlink()
        except OSError:
            pass
        os.replace(exe, old)            # a running program can be renamed on Windows
        try:
            os.replace(new, exe)
        except OSError:
            os.replace(old, exe)        # put it back: nothing lost
            raise
        (self.dir / "build.json").unlink(missing_ok=True)
        subprocess.Popen([str(exe), "--after-update", *args], creationflags=NO_WINDOW, close_fds=True)
        self.log(f"update: restarting into build {self.latest}")
        return True

    def tidy(self):
        """After an update: the old program can go now."""
        if self.frozen:
            exe = Path(sys.executable)
            try:
                exe.with_name(exe.stem + ".old.exe").unlink(missing_ok=True)
            except OSError:
                pass


# --------------------------------------------------------------------------- start with Windows

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_NAME = "X likes"


def set_start_with_windows(on):
    """Your own sign-in's start-up list (no admin needed). Starts quietly in the tray, no window."""
    if os.name != "nt" or not getattr(sys, "frozen", False):
        return False
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
        if on:
            winreg.SetValueEx(k, RUN_NAME, 0, winreg.REG_SZ, f'"{sys.executable}" --no-window')
        else:
            try:
                winreg.DeleteValue(k, RUN_NAME)
            except FileNotFoundError:
                pass
    return True
