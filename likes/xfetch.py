"""Fetching X likes: gallery-dl lists them (nothing is downloaded), one line per picture or video.

The same way desktop Quarry did it (its engine/refcore.py and x_gallery.py), so the same X login works:
your X username plus a cookies.txt file (or cookies from a browser).

gallery-dl runs as a child process of this app: `<this app> --gallery-dl [options] -- URL`
(see run_gallery_dl), so the built .exe needs no Python of its own on the PC.
"""
import json
import os
import re
import subprocess
import sys

# One line per file: tab-separated, the post text JSON-encoded so it has no tabs or line breaks.
X_FORMAT = ("XQ\t{_url}\t{tweet_id}\t{retweet_id}\t{type}\t{width}\t{height}\t"
            "{author[name]}\t{author[nick]!j}\t{date:%Y-%m-%d}\t{content!j}\t{phone_url}")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
PHONE_MIN = 480          # a phone copy of a video: shortest side at least this
PHONE_FALLBACK = 800000  # bits per second, when a video's URLs don't give its size
_SIZE = re.compile(r"/(\d{2,5})x(\d{2,5})/")


def x_user_name(u):
    """The X username, without @ or a profile link around it ("" if it isn't one)."""
    u = (u or "").strip()
    m = re.search(r"(?:x|twitter)\.com/([A-Za-z0-9_]{1,15})", u)
    u = m.group(1) if m else u.lstrip("@")
    return u if re.fullmatch(r"[A-Za-z0-9_]{1,15}", u) else ""


def cookie_args(cfg):
    f = (cfg.get("cookies_file") or "").strip().strip('"')
    if f:
        return ["--cookies", f] if os.path.isfile(f) else []
    b = (cfg.get("cookies_browser") or "").strip()
    return ["--cookies-from-browser", b] if b and b != "none" else []


def self_cmd():
    """How to start this app again as a child (the built .exe, or python + this script)."""
    if getattr(sys, "frozen", False):
        return [sys.executable]
    return [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "app.py")]


def list_cmd(user, cfg, cursor=None):
    opts = ["-o", "metadata-url=_url", "-o", "url-metadata=_url", "-o", "previews=true"]
    if cursor:
        opts += ["-o", f"cursor={cursor}"]   # carry on an earlier walk from where it got to
    return [*self_cmd(), "--gallery-dl", *opts, "--print", X_FORMAT, *cookie_args(cfg), "--",
            f"https://x.com/{user}/likes"]


def parse_line(line):
    """One file of a post, or None for anything else (warnings, progress)."""
    if not line.startswith("XQ\t"):
        return None
    parts = line.rstrip("\r\n").split("\t")
    if len(parts) not in (11, 12):
        return None
    _, url, tid, _rtid, typ, w, h, author, nick, date, content = parts[:11]
    phone = parts[11] if len(parts) == 12 and parts[11].startswith("http") else ""

    def js(v):
        try:
            return json.loads(v)
        except ValueError:
            return v

    def num(v):
        try:
            return int(v)
        except ValueError:
            return 0
    if not url.startswith("http") or not tid.isdigit():
        return None
    return {"url": url, "tweet_id": tid, "type": "" if typ == "None" else typ, "w": num(w), "h": num(h),
            "author": author, "author_name": js(nick) or author, "date": "" if date == "None" else date,
            "text": js(content) or "", "phone_url": phone}


def add_file(media, f):
    """Adds one file to a post's media. A video's still ("preview") becomes its poster, not a picture of its own."""
    if f["type"] == "preview":
        for m in reversed(media):
            if m["type"] in ("video", "animated_gif") and not m.get("thumb"):
                m["thumb"] = f["url"]
                return media
        return media
    if any(m["url"] == f["url"] for m in media):
        return media
    m = {"url": f["url"], "type": f["type"] or "photo", "w": f["w"], "h": f["h"]}
    if f.get("phone_url"):
        m["url_phone"] = f["phone_url"]
    media.append(m)
    return media


def posts_from_lines(lines):
    """Lines from list_cmd → posts in X's order (newest like first). A post's files arrive one after another."""
    posts, order = {}, []
    for line in lines:
        f = parse_line(line)
        if f is None:
            continue
        p = posts.get(f["tweet_id"])
        if p is None:
            p = posts[f["tweet_id"]] = {"id": f["tweet_id"], "url": f"https://x.com/{f['author']}/status/{f['tweet_id']}",
                                        "author": f["author"], "author_name": f["author_name"], "date": f["date"],
                                        "text": f["text"], "media": []}
            order.append(f["tweet_id"])
        add_file(p["media"], f)
    return [posts[t] for t in order]


_CURSOR = re.compile(r"cursor=([A-Za-z0-9_\-=+/%]+)")


def fetch(store, cfg, known_stop=40, on_line=None, run=None, cursor=None, on_post=None, lock=None):
    """Lists your likes, newest first, adding posts not seen before.
    known_stop: stop after that many posts in a row it already had (caught up with the last look);
    None walks the whole list (until X ends it). cursor carries on a walk X cut short.
    Returns {"new", "posts", "errors", "stopped" (caught up), "complete" (walked to the end), "cursor"}."""
    user = x_user_name(cfg.get("x_user"))
    if not user:
        raise RuntimeError("Add your X username first (Settings).")
    if not cookie_args(cfg):
        raise RuntimeError("X needs your login: pick your cookies.txt file in Settings.")
    found = {"new": 0, "posts": 0, "errors": [], "stopped": False, "complete": False, "cursor": None}
    store.begin_look()
    pending = {"id": None, "post": None}
    known_run = [0]

    def finish():
        p = pending["post"]
        if p is None:
            return False
        if lock:
            with lock:
                got = store.add_post(p)
        else:
            got = store.add_post(p)
        found["posts"] += 1
        found["new"] += got == "new"
        known_run[0] = known_run[0] + 1 if got == "known" else 0
        pending["post"] = None
        if on_post:
            on_post(found)
        return known_stop is not None and known_run[0] >= known_stop

    def on(line):
        if on_line:
            on_line(line)
        f = parse_line(line)
        if f is None:
            m = _CURSOR.search(line)
            if m:
                found["cursor"] = m.group(1)   # gallery-dl says where to carry on when X cuts it short
            if "ERROR" in line or "[error]" in line:
                found["errors"].append(line.strip())
            return False
        if pending["id"] != f["tweet_id"]:
            if finish():
                found["stopped"] = True
                return True  # caught up: stop
            pending["id"] = f["tweet_id"]
            pending["post"] = {"id": f["tweet_id"], "url": f"https://x.com/{f['author']}/status/{f['tweet_id']}",
                               "author": f["author"], "author_name": f["author_name"], "date": f["date"],
                               "text": f["text"], "media": []}
        add_file(pending["post"]["media"], f)
        return False

    code = (run or stream)(list_cmd(user, cfg, cursor), on)
    finish()
    found["complete"] = not found["stopped"] and not found["errors"] and not found["cursor"] and code in (0, None)
    return found


def stream(cmd, on_line):
    """Runs cmd, feeding each output line to on_line; on_line returning True stops it."""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                         creationflags=NO_WINDOW)
    buf = b""
    try:
        while True:
            chunk = p.stdout.read1(4096) if hasattr(p.stdout, "read1") else p.stdout.read(1)
            if not chunk:
                break
            buf += chunk
            while True:
                m = re.search(rb"[\r\n]", buf)
                if not m:
                    break
                line, buf = buf[:m.start()], buf[m.end():]
                if line and on_line(line.decode("utf-8", "replace")):
                    p.kill()
                    p.wait()
                    return 0
        if buf:
            on_line(buf.decode("utf-8", "replace"))
        return p.wait()
    finally:
        if p.poll() is None:
            p.kill()


# --------------------------------------------------------------------------- gallery-dl, run as the child

def phone_variant(variants, best_url):
    """The phone copy of an X video: the lowest-bitrate mp4 whose short side is at least 480."""
    mp4 = [v for v in variants or [] if isinstance(v, dict) and v.get("url")
           and (v.get("content_type") or "video/mp4") == "video/mp4"]
    if len(mp4) < 2:
        return ""
    rate = lambda v: v.get("bitrate") or v.get("bit_rate") or 0  # noqa: E731
    side = lambda u: (lambda m: min(int(m.group(1)), int(m.group(2))) if m else None)(_SIZE.search(u or ""))  # noqa: E731
    sized = [(v, side(v["url"])) for v in mp4]
    ok = [v for v, s in sized if s >= PHONE_MIN] if all(s is not None for _, s in sized) else \
        [v for v in mp4 if rate(v) >= PHONE_FALLBACK]
    if not ok:
        return ""
    pick = min(ok, key=rate)
    return "" if pick["url"] == best_url else pick["url"]


def run_gallery_dl(args):
    """`--gallery-dl …`: gallery-dl itself, with each video given a phone_url (a smaller copy for the phone)."""
    from gallery_dl.extractor import twitter
    original = twitter.TwitterExtractor._extract_media_source

    def _extract_media_source(self, file, media):
        original(self, file, media)
        try:
            info = media.get("video_info") if isinstance(media, dict) else None
            if info and "bitrate" in file:
                file["phone_url"] = phone_variant(info.get("variants"), file.get("url"))
        except Exception:  # noqa: BLE001 - the phone copy is a nicety; never stop the list for it
            pass
    twitter.TwitterExtractor._extract_media_source = _extract_media_source
    from gallery_dl import main
    sys.argv = ["gallery-dl", *args]
    return main()


# --------------------------------------------------------------------------- Instagram: one saved collection
# Instagram's website has no list of your likes, so reference from Instagram comes from a collection of your
# Saved posts (the bookmark). gallery-dl lists it with your Instagram login (its own cookies.txt).
IG_FORMAT = ("IG\t{post_shortcode}\t{post_url}\t{username}\t{fullname!j}\t{date:%Y-%m-%d}\t"
             "{description!j}\t{display_url}\t{video_url}\t{width}\t{height}")
_IG_COLL = re.compile(r"instagram\.com/[^/?#]+/saved/[^/?#]+/\d+")


def ig_collection_url(u):
    """The collection's own link (instagram.com/YOU/saved/NAME/ID), or "" if that isn't one."""
    u = (u or "").strip()
    m = _IG_COLL.search(u)
    return "https://www." + m.group(0) + "/" if m else ""


def ig_cookie_args(cfg):
    f = (cfg.get("ig_cookies_file") or "").strip().strip('"')
    return ["--cookies", f] if f and os.path.isfile(f) else []


def ig_list_cmd(url, cfg):
    # one look a day, gently: a pause between Instagram's pages
    opts = ["-o", "videos=true", "-o", "previews=false", "--sleep-request", "2-4"]
    return [*self_cmd(), "--gallery-dl", *opts, "--print", IG_FORMAT, *ig_cookie_args(cfg), "--", url]


def parse_ig_line(line):
    if not line.startswith("IG\t"):
        return None
    parts = line.rstrip("\r\n").split("\t")
    if len(parts) != 11:
        return None
    _, code, url, user, nick, date, text, still, video, w, h = parts

    def js(v):
        try:
            return json.loads(v)
        except ValueError:
            return v
    if not re.fullmatch(r"[A-Za-z0-9_\-]{5,40}", code or ""):
        return None
    none = lambda v: "" if v in ("None", "") else v  # noqa: E731
    return {"id": "ig:" + code, "url": none(url) or f"https://www.instagram.com/p/{code}/", "author": none(user),
            "author_name": js(nick) or none(user), "date": none(date), "text": js(text) or "",
            "still": none(still), "video": none(video)}


def ig_media(f):
    if f["video"]:
        return {"url": f["video"], "type": "video", "thumb": f["still"] or None}
    return {"url": f["still"], "type": "photo"}


def fetch_instagram(store, cfg, run=None, lock=None):
    """Lists the Instagram collection. Every post in it is looked at each time (a collection is small, and
    Instagram's picture links stop working after some days, so posts still to sort get fresh ones).
    Returns {"new", "posts", "errors"}."""
    url = ig_collection_url(cfg.get("ig_collection"))
    if not url:
        return {"new": 0, "posts": 0, "errors": []}
    if not ig_cookie_args(cfg):
        raise RuntimeError("Instagram needs your login: pick your Instagram cookies.txt file in Settings.")
    found = {"new": 0, "posts": 0, "errors": []}
    posts, order = {}, []

    def on(line):
        f = parse_ig_line(line)
        if f is None:
            if "ERROR" in line or "[error]" in line:
                found["errors"].append(line.strip())
            return False
        p = posts.get(f["id"])
        if p is None:
            p = posts[f["id"]] = {k: f[k] for k in ("id", "url", "author", "author_name", "date", "text")}
            p["media"] = []
            order.append(f["id"])
        if f["still"] or f["video"]:
            p["media"].append(ig_media(f))
        return False

    (run or stream)(ig_list_cmd(url, cfg), on)
    import contextlib
    with lock or contextlib.nullcontext():
        store.begin_look()
        for pid in order:
            p = posts[pid]
            got = store.add_post(p)
            found["posts"] += 1
            if got == "new":
                found["new"] += 1
            else:
                store.refresh_media(pid, p["media"])
    return found
