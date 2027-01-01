"""X likes app: the sorting state, the phone file, the phone's choices and the ready list.

Everything here is plain files, so it can be tested without X, Drive or a window.

State (state.json in the app's data folder):
  posts:   {tweet_id: post}. A post is what Quarry Go shows (id, url, author, author_name, text,
           date, media), plus status (new | kept | skipped), seen (newer first) and decided (when).
  applied: {phone: {last, failed, time}}, how far each phone's Keep / Skip / Undo is carried out.
  x_checked: when likes were last fetched.

In the Quarry Sync folder (on Google Drive):
  phone/X likes for phone.json    written here: the likes to sort, and `applied`
  phone/actions/*.json            written by Quarry Go: read here for keep / skip / undo only
  ready/X likes.quarrylinks       written here: every keep, for Quarry to import (skips what it has)
"""

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

VERSION = 1
X_BUNDLE = "X likes for phone.json"
READY_NAME = "X likes.quarrylinks"
QUEUE_CAP = 500          # likes in the phone file at once (newest first); more come as these are sorted
FAILED_WINDOW = 200
X_OPS = ("keep", "skip", "undo")
KNOWN_RUN_STOP = 40      # a fetch stops after this many posts in a row it had already seen


def iso_now():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


_last_stamp = [""]


def stamp_now():
    """When a choice was made, finer than a second and always later than the one before."""
    t = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    if t <= _last_stamp[0]:
        t = _last_stamp[0][:-1] + "1Z"
    _last_stamp[0] = t
    return t


def _dumps(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def write_text(path, text):
    """Written whole or not at all (a half-written file on Drive would break the phone's read)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".tmp-", suffix=path.suffix)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


# --------------------------------------------------------------------------- media, as Quarry Go wants it

def phone_media(entries):
    """{type photo|video|gif, url, poster} (+ url_phone, a smaller copy, on videos), from the fetch's media."""
    out = []
    for m in entries or []:
        if not isinstance(m, dict) or not m.get("url"):
            continue
        t = (m.get("type") or "photo").lower()
        t = "gif" if t in ("animated_gif", "gif") else "video" if t == "video" else "photo"
        e = {"type": t, "url": m["url"], "poster": None if t == "photo" else (m.get("thumb") or None)}
        if t != "photo" and m.get("url_phone") and m["url_phone"] != m["url"]:
            e["url_phone"] = m["url_phone"]
        out.append(e)
    return out


BACKUP_DAYS = 14      # one copy of your sorting a day, the last two weeks (backups/)
READ_WAIT = 0.5       # seconds between tries when Windows is holding the file (a virus scan, say)


class StateUnreadable(Exception):
    """Your sorting file is there but can't be read, and there's no backup: stop rather than start over it."""


def today():
    return datetime.now().strftime("%Y-%m-%d")


def _read_state(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


class Store:
    def __init__(self, data_dir):
        self.dir = Path(data_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "state.json"
        self.restored_from = None
        s = self._load()
        self.posts = s.get("posts") or {}
        self.applied = s.get("applied") or {}
        self.x_checked = s.get("x_checked")
        self._seq = s.get("seq") or 0
        self.meta = s.get("meta") or {}       # walked: when every like was first gone through; cursor: where a cut-short walk got to
        self._loaded = {k: self._stamp(p) for k, p in self.posts.items()}
        self.begin_look()
        if self.posts:
            self._backup()

    # ------------------------------------------------------------------ your sorting, kept safe
    def _load(self):
        """Never starts empty over a sorting file that's there: waits while Windows holds it, then falls back
        to the newest backup, and if there's none, stops (StateUnreadable) and leaves the file alone."""
        if not self.path.exists():
            return {}
        for _ in range(20):
            try:
                s = _read_state(self.path)
                if isinstance(s, dict):
                    return s
                break
            except PermissionError:
                time.sleep(READ_WAIT)
            except (OSError, ValueError):
                break
        for b in sorted((self.dir / "backups").glob("state-*.json"), reverse=True):
            try:
                s = _read_state(b)
                if isinstance(s, dict) and s.get("posts"):
                    shutil.copyfile(self.path, self.dir / f"state-unreadable-{int(time.time())}.json")
                    self.restored_from = b.name
                    return s
            except (OSError, ValueError):
                continue
        raise StateUnreadable(f"Couldn't read {self.path} and there's no backup to use")

    def _backup(self):
        """Today's copy (the first start each day), keeping the last BACKUP_DAYS."""
        d = self.dir / "backups"
        d.mkdir(exist_ok=True)
        f = d / f"state-{today()}.json"
        if not f.exists():
            try:
                shutil.copyfile(self.path, f)
            except OSError:
                pass
        for old in sorted(d.glob("state-*.json"))[:-BACKUP_DAYS]:
            try:
                old.unlink()
            except OSError:
                pass

    @staticmethod
    def _stamp(p):
        return p.get("touched") or p.get("decided") or ""

    def save(self):
        """Merged with what's on disk first: choices another copy of the app made since this one loaded win
        over this copy's older view, so two copies can never undo each other's sorting."""
        disk = None
        try:
            disk = _read_state(self.path) if self.path.exists() else None
        except (OSError, ValueError):
            disk = None
        if isinstance(disk, dict):
            for k, dp in (disk.get("posts") or {}).items():
                mine = self.posts.get(k)
                if mine is None or (self._stamp(dp) > self._stamp(mine) and self._stamp(dp) != self._loaded.get(k)):
                    self.posts[k] = dp
            for ph, a in (disk.get("applied") or {}).items():
                if int((a or {}).get("last") or 0) > int((self.applied.get(ph) or {}).get("last") or 0):
                    self.applied[ph] = a
            self._seq = max(self._seq, int(disk.get("seq") or 0))
            for k in ("walked", "cursor"):
                if (disk.get("meta") or {}).get(k) and not self.meta.get(k):
                    self.meta[k] = disk["meta"][k]
        self._loaded = {k: self._stamp(p) for k, p in self.posts.items()}
        write_text(self.path, _dumps({"version": VERSION, "posts": self.posts, "applied": self.applied,
                                      "x_checked": self.x_checked, "seq": self._seq, "meta": self.meta}))

    # ------------------------------------------------------------------ fetching

    def begin_look(self):
        """A new look at X: what it finds sorts before everything found earlier; within it, X's own order."""
        top = max((p.get("seen") or 0 for p in self.posts.values()), default=0)
        self._base, self._k = max(time.time() * 1000.0, top + 100000.0), 0

    def add_post(self, p):
        """One post from a fetch. Returns "new", or "known" when it was fetched before (whatever became of it)."""
        tid = str(p["id"])
        if tid in self.posts:
            return "known"
        self._seq += 1
        self.posts[tid] = {"id": tid, "url": p.get("url") or f"https://x.com/{p.get('author') or 'i'}/status/{tid}",
                           "author": p.get("author") or "", "author_name": p.get("author_name") or "",
                           "text": p.get("text") or "", "date": p.get("date") or "",
                           "media": phone_media(p.get("media")), "status": "new",
                           "seen": self._base - self._k, "decided": None}
        self._k += 1
        return "new"

    def refresh_media(self, pid, media):
        """Fresh picture links for a post still to sort (Instagram's stop working after some days)."""
        p = self.posts.get(pid)
        if p and p["status"] == "new" and media:
            p["media"] = phone_media(media)

    def queue(self):
        """The likes still to sort, newest first."""
        q = [p for p in self.posts.values() if p["status"] == "new"]
        return sorted(q, key=lambda p: p["seen"], reverse=True)

    def kept(self):
        k = [p for p in self.posts.values() if p["status"] == "kept"]
        return sorted(k, key=lambda p: p.get("decided") or "", reverse=True)

    # ------------------------------------------------------------------ choices (phone or desk)

    def apply(self, phone, actions):
        """Carries out one phone's new Keep / Skip / Undo, in order (n above what's done). Anything else in
        the file (tagging, moving) is Quarry's business and is left alone. Returns how many were done."""
        if not re.fullmatch(r"[A-Za-z0-9_.\-]{1,64}", phone or ""):
            return 0
        a = self.applied.get(phone) or {"last": 0, "failed": [], "time": None}
        last = int(a.get("last") or 0)
        todo = {}
        for x in actions:
            try:
                n = int(x.get("n"))
            except (TypeError, ValueError, AttributeError):
                continue
            if n > last and n not in todo:
                todo[n] = x
        if not todo:
            return 0
        failed = [f for f in a.get("failed") or [] if isinstance(f, dict)]
        done = 0
        for n in sorted(todo):
            x = todo[n]
            op = x.get("op")
            if op not in X_OPS:
                continue
            reason = self._do(x)
            done += 1
            if reason:
                failed.append({"n": n, "op": op, "reason": reason})
        last = max(last, max(todo))
        failed = [f for f in failed if int(f.get("n") or 0) > last - FAILED_WINDOW]
        self.applied[phone] = {"last": last, "failed": failed, "time": iso_now()}
        return done

    def _do(self, x):
        tid = str(x.get("id") or "")
        p = self.posts.get(tid)
        if p is None and isinstance(x.get("post"), dict):  # sorted before this PC saw it (or after a reset)
            self.add_post({**x["post"], "media": []})
            p = self.posts[tid]
            p["media"] = x["post"].get("media") or []
        if p is None:
            return "That post isn't in the list any more"
        op = x.get("op")
        if op == "keep":
            p["status"], p["decided"] = "kept", iso_now()
        elif op == "skip":
            p["status"], p["decided"] = "skipped", iso_now()
        elif op == "undo":
            p["status"], p["decided"] = "new", None
        p["touched"] = stamp_now()
        return None

    # ------------------------------------------------------------------ files out

    def phone_file(self, machine=""):
        """The phone's file: what's left to sort and how far each phone's choices are carried out. `sig`
        comes first, so Quarry Go can tell from the first bytes that nothing changed."""
        posts = [{k: p[k] for k in ("id", "url", "author", "author_name", "text", "date", "media")}
                 for p in self.queue()[:QUEUE_CAP]]
        # left: every like still to sort. Only the newest QUEUE_CAP travel in the file; the phone counts from this.
        body = {"xqueue": {"version": VERSION, "posts": posts}, "left": len(self.queue()), "applied": self.applied,
                "x_checked": self.x_checked}
        sig = hashlib.sha1(_dumps(body).encode("utf-8")).hexdigest()
        return {"sig": sig, "kind": "x-likes", "version": VERSION, "written": iso_now(), "machine": machine, **body}

    def ready_list(self):
        """Every keep as one ready list (.quarrylinks). Quarry skips what its library already has, so the
        same file, grown, can be imported again and again."""
        items = []
        for p in self.kept():
            title = re.sub(r"\s+", " ", p.get("text") or "").strip()
            item = {"url": p["url"], "saved": p.get("decided") or "",
                    "source": "Instagram" if str(p["id"]).startswith("ig:") else "X",
                    "author": p.get("author") or "", "title": title[:120]}
            t = thumb_of(p.get("media"))
            if t:
                item["thumb"] = t
            items.append(item)
        return {"quarrylinks": 1, "made": iso_now(), "from": "X likes app", "items": items}


_PBS = re.compile(r"^https://pbs\.twimg\.com/(.+?)(?:\.(jpg|jpeg|png|webp))?(?:\?(.*))?$")


def thumb_of(media):
    """The post's first picture, or a video's still, as a small https copy (X's "small" size); None if no picture.
    Instagram's addresses are signed, so they stay exactly as they came."""
    for m in media or []:
        if not isinstance(m, dict):
            continue
        u = m.get("url") if m.get("type", "photo") == "photo" else m.get("poster")
        if not u or not str(u).startswith("https://"):
            return None
        g = _PBS.match(u)
        if not g:
            return u
        path, ext, q = g.group(1), g.group(2), g.group(3) or ""
        fmt = ext or dict(x.split("=", 1) for x in q.split("&") if "=" in x).get("format") or "jpg"
        return f"https://pbs.twimg.com/{path}?format={'jpg' if fmt == 'jpeg' else fmt}&name=small"
    return None


_TID = re.compile(r"/status(?:es)?/(\d+)")
_IGID = re.compile(r"instagram\.com/(?:[^/]+/)?(?:p|reel|reels|tv)/([A-Za-z0-9_\-]{5,40})")


def import_quarry(store, db_path):
    """What you already sorted in Quarry before this app took over, so it isn't offered again: every like
    Quarry kept or skipped, and every X post already in its library, becomes "done" here (kept ones don't
    go to the ready list: Quarry has them). Read only; Quarry's library is never written. Returns how
    many likes changed or became known."""
    import sqlite3
    p = Path(db_path)
    if not p.is_file():
        return 0
    try:
        db = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True, timeout=5)
    except sqlite3.Error:
        return 0
    done = {}
    try:
        try:
            for tid, status, url in db.execute("SELECT tweet_id, status, post_url FROM x_inbox WHERE status IN ('kept','skipped')"):
                done[str(tid)] = url or ""
        except sqlite3.Error:
            pass
        try:
            for (url,) in db.execute("SELECT post_url FROM items WHERE post_url LIKE '%/status/%' OR post_url LIKE '%instagram.com/%'"):
                m = _TID.search(url or "")
                if m:
                    done.setdefault(m.group(1), url)
                m = _IGID.search(url or "")
                if m:
                    done.setdefault("ig:" + m.group(1), url)
        except sqlite3.Error:
            pass
    finally:
        db.close()
    n = 0
    for tid, url in done.items():
        self_post = store.posts.get(tid)
        if self_post is None:
            store.posts[tid] = {"id": tid, "url": url or f"https://x.com/i/status/{tid}", "author": "", "author_name": "",
                                "text": "", "date": "", "media": [], "status": "done", "seen": 0, "decided": None}
            n += 1
        elif self_post["status"] == "new":
            self_post["status"] = "done"
            n += 1
    return n


def publish(store, sync_folder, machine=""):
    """Writes the phone file and the ready list into Quarry Sync, only when they changed (Drive uploads
    every write). Returns the phone file as written (or as it stands)."""
    sync = Path(sync_folder)
    pf = store.phone_file(machine)
    path = sync / "phone" / X_BUNDLE
    old = read_json(path)
    if not old or old.get("sig") != pf["sig"]:
        write_text(path, _dumps(pf))
    else:
        pf = old
    rl = store.ready_list()
    rpath = sync / "ready" / READY_NAME
    old = read_json(rpath)
    if not old or old.get("items") != rl["items"]:
        write_text(rpath, json.dumps(rl, ensure_ascii=False, indent=1))
    return pf


def read_actions(sync_folder):
    """{phone: [actions]} from Quarry Sync › phone › actions (the same files Quarry reads; only Keep / Skip /
    Undo matter here). The phone comes from inside the file: a copy saved twice can be named "… 2.json"."""
    out = {}
    d = Path(sync_folder) / "phone" / "actions"
    if not d.is_dir():
        return out
    for f in sorted(d.glob("*.json")):
        data = read_json(f)
        if not isinstance(data, dict) or not isinstance(data.get("actions"), list):
            continue
        phone = data.get("phone")
        if not isinstance(phone, str) or not phone:
            m = re.match(r"^(.+)-\d+(?:[ _(]+\d+\)?)?$", f.stem)
            phone = m.group(1) if m else None
        if phone:
            out.setdefault(phone, []).extend(a for a in data["actions"] if isinstance(a, dict))
    return out


def take_phone_actions(store, sync_folder):
    """Reads every phone's new choices. Returns how many were carried out."""
    n = 0
    for phone, actions in read_actions(sync_folder).items():
        n += store.apply(phone, actions)
    return n
