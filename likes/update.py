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


def clean_env():
    """The environment for starting a fresh copy of the program. The running one carries settings that point at its
    own unpacked files, which are deleted as it closes; a new build handed them would look for files that are
    gone and quietly fail to start (why Restart to update did nothing). This tells it to unpack its own."""
    env = {k: v for k, v in os.environ.items() if not (k.startswith("_PYI") or k == "_MEIPASS2")}
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return env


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

    def pending_build(self):
        try:
            return int(json.loads((self.dir / "build.json").read_text()).get("build") or 0)
        except (OSError, ValueError):
            return 0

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
            if self.pending() and self.pending_build() == self.latest:   # an older download waiting? get the newest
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
        """Swaps in the downloaded build and starts it. Returns False if there's nothing to swap.

        A small script does the swap once this program has fully closed: the built program runs as two
        processes (a starter and Python), and Windows won't let a program file be replaced while either
        holds it. The script waits for both to go, moves the new build into place, and starts it."""
        new = self.pending()
        if not new or not self.frozen:
            return False
        exe = Path(sys.executable)
        pids = sorted({os.getpid(), os.getppid()})
        log = self.dir / "swap.log"
        waits = "\r\n".join(
            f':wait{p}\r\ntasklist /FI "PID eq {p}" /NH | find "{p}" >nul && (ping -n 2 127.0.0.1 >nul & goto wait{p})'
            for p in pids)
        script = (
            "@echo off\r\n"
            f'echo %date% %time% waiting for X likes to close >>"{log}"\r\n'
            f"{waits}\r\n"
            "set n=0\r\n"
            ":move\r\n"
            f'move /y "{new}" "{exe}" >>"{log}" 2>&1\r\n'
            "if not errorlevel 1 goto moved\r\n"
            "set /a n+=1\r\n"
            "if %n% geq 20 goto moved\r\n"
            "ping -n 2 127.0.0.1 >nul\r\n"
            "goto move\r\n"
            ":moved\r\n"
            f'echo %date% %time% starting build {self.latest} >>"{log}"\r\n'
            f'start "" "{exe}" --after-update {" ".join(args)}\r\n'
            f'del "{self.dir / "build.json"}" >nul 2>&1\r\n'
            '(goto) 2>nul & del "%~f0"\r\n')
        bat = self.dir / "swap.cmd"
        bat.write_text(script, encoding="mbcs" if os.name == "nt" else "utf-8")
        DETACHED = 0x00000008
        subprocess.Popen(["cmd", "/c", str(bat)], creationflags=NO_WINDOW | DETACHED, close_fds=True,
                         cwd=str(self.dir), env=clean_env())
        self.log(f"update: closing so build {self.latest} can take over")
        return True

    def tidy(self):
        """After an update: leftovers of older ways of swapping can go."""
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


# ---------------------------------------------------------------------------- its own launchers
SHORTCUT = "X likes.lnk"


def _powershell(script):
    """Runs a PowerShell script hidden. True if it worked."""
    import base64
    import subprocess
    enc = base64.b64encode(script.encode("utf-16-le")).decode()
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc], capture_output=True,
                           timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return r.returncode == 0
    except Exception:  # noqa: BLE001
        return False


def make_shortcuts(data_dir, exe, run=_powershell):
    """A desktop shortcut and a Start menu one, made the first time the program runs from a given place (again if
    it moves). One you delete stays deleted. True if they were made now."""
    data_dir = Path(data_dir)
    rec = data_dir / "shortcuts.json"
    try:
        if json.loads(rec.read_text(encoding="utf-8")).get("exe") == exe:
            return False
    except (OSError, ValueError):
        pass
    q = lambda t: "'" + str(t).replace("'", "''") + "'"
    folder = str(Path(exe).parent) if "\\" not in exe else exe.rsplit("\\", 1)[0]
    script = "\n".join([
        "$s = New-Object -ComObject WScript.Shell",
        "$dirs = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))",
        "foreach ($d in $dirs) {",
        f"  $l = $s.CreateShortcut((Join-Path $d '{SHORTCUT}'))",
        f"  $l.TargetPath = {q(exe)}",
        f"  $l.WorkingDirectory = {q(folder)}",
        f"  $l.IconLocation = {q(exe + ',0')}",
        "  $l.Description = 'X likes: sort your X and Instagram likes for Quarry'",
        "  $l.Save()",
        "}",
    ])
    if not run(script):
        return False
    data_dir.mkdir(parents=True, exist_ok=True)
    rec.write_text(json.dumps({"exe": exe}), encoding="utf-8")
    return True

