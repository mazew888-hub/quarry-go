"""X likes app: sorting state, phone file, phone choices, ready list, fetch parsing. Run: python -m pytest likes -q"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import core  # noqa: E402
import xfetch  # noqa: E402


def post(i, **k):
    return {"id": str(i), "author": "artist", "author_name": "An Artist", "text": f"post {i}", "date": "2026-12-01",
            "media": [{"url": f"https://pbs.twimg.com/media/{i}.jpg", "type": "photo", "w": 10, "h": 10}], **k}


def line(tid, url, typ="photo", author="artist", phone=""):
    return "\t".join(["XQ", url, str(tid), "0", typ, "100", "200", author, json.dumps("An Artist"), "2026-12-01",
                      json.dumps(f"text {tid}"), phone])


def test_queue_newest_first_and_known(tmp_path):
    s = core.Store(tmp_path)
    assert s.add_post(post(1)) == "new" and s.add_post(post(2)) == "new" and s.add_post(post(1)) == "known"
    assert [p["id"] for p in s.queue()] == ["1", "2"]   # fetched in X's order: newest like first


def test_apply_keep_skip_undo_and_leaves_quarrys_ops(tmp_path):
    s = core.Store(tmp_path)
    for i in (1, 2, 3):
        s.add_post(post(i))
    acts = [{"n": 1, "op": "keep", "id": "1"}, {"n": 2, "op": "tag", "key": "a.jpg", "add": ["x"]},
            {"n": 3, "op": "skip", "id": "2"}, {"n": 4, "op": "keep", "id": "3"}, {"n": 5, "op": "undo", "id": "3"}]
    assert s.apply("p-1", acts) == 4
    assert [p["status"] for p in (s.posts["1"], s.posts["2"], s.posts["3"])] == ["kept", "skipped", "new"]
    assert s.applied["p-1"]["last"] == 5
    assert s.apply("p-1", acts) == 0                       # the same file again: nothing twice
    assert s.apply("../evil", acts) == 0                   # a phone name that isn't one


def test_unknown_post_comes_from_the_action(tmp_path):
    s = core.Store(tmp_path)
    s.apply("p-1", [{"n": 1, "op": "keep", "id": "9", "post": post(9, url="https://x.com/artist/status/9")}])
    assert s.posts["9"]["status"] == "kept" and s.posts["9"]["url"].endswith("/9")


def test_publish_writes_only_on_change_and_survives_restart(tmp_path):
    sync = tmp_path / "Quarry Sync"
    s = core.Store(tmp_path / "data")
    s.add_post(post(1)); s.add_post(post(2))
    pf = core.publish(s, sync)
    f = sync / "phone" / core.X_BUNDLE
    assert pf["kind"] == "x-likes" and [p["id"] for p in pf["xqueue"]["posts"]] == ["1", "2"] and pf["left"] == 2
    assert f.read_text(encoding="utf-8").startswith('{"sig":')   # Quarry Go checks the first bytes
    mtime = f.stat().st_mtime_ns
    core.publish(s, sync)
    assert f.stat().st_mtime_ns == mtime                         # unchanged: not written again
    s.apply("p-1", [{"n": 1, "op": "keep", "id": "2"}]); s.save()
    pf = core.publish(s, sync)
    assert [p["id"] for p in pf["xqueue"]["posts"]] == ["1"] and pf["applied"]["p-1"]["last"] == 1
    rl = json.loads((sync / "ready" / core.READY_NAME).read_text(encoding="utf-8"))
    assert rl["quarrylinks"] == 1 and [i["url"] for i in rl["items"]] == ["https://x.com/artist/status/2"]
    again = core.Store(tmp_path / "data")
    assert again.posts["2"]["status"] == "kept"


def test_read_actions_from_quarry_sync(tmp_path):
    d = tmp_path / "phone" / "actions"; d.mkdir(parents=True)
    (d / "p-a-00000001.json").write_text(json.dumps({"phone": "p-a", "actions": [{"n": 1, "op": "keep", "id": "1"}]}))
    (d / "p-a-00000001 2.json").write_text(json.dumps({"actions": [{"n": 2, "op": "skip", "id": "2"}]}))
    (d / "junk.json").write_text("not json")
    got = core.read_actions(tmp_path)
    assert sorted(a["n"] for a in got["p-a"]) == [1, 2]
    s = core.Store(tmp_path / "data"); s.add_post(post(1)); s.add_post(post(2))
    assert core.take_phone_actions(s, tmp_path) == 2 and s.posts["2"]["status"] == "skipped"


def test_parse_and_group_lines():
    lines = [line(5, "https://video.twimg.com/a.mp4", "video", phone="https://video.twimg.com/a_480.mp4"),
             line(5, "https://pbs.twimg.com/a.jpg", "preview"), "some warning", line(4, "https://pbs.twimg.com/b.jpg")]
    ps = xfetch.posts_from_lines(lines)
    assert [p["id"] for p in ps] == ["5", "4"]
    v = ps[0]["media"][0]
    assert v["thumb"] == "https://pbs.twimg.com/a.jpg" and v["url_phone"].endswith("_480.mp4")
    m = core.phone_media(ps[0]["media"])
    assert m == [{"type": "video", "url": "https://video.twimg.com/a.mp4", "poster": "https://pbs.twimg.com/a.jpg",
                  "url_phone": "https://video.twimg.com/a_480.mp4"}]


def test_fetch_stops_once_caught_up(tmp_path):
    s = core.Store(tmp_path)
    for i in range(10, 0, -1):
        s.add_post(post(i))
    seen = []

    def run(cmd, on):
        assert "--gallery-dl" in cmd and cmd[-1] == "https://x.com/asher_harman/likes"
        for tid in [12, 11] + list(range(10, 0, -1)):
            seen.append(tid)
            if on(line(tid, f"https://pbs.twimg.com/{tid}.jpg")):
                return
    cookie = tmp_path / "c.txt"; cookie.write_text("x")
    got = xfetch.fetch(s, {"x_user": "@asher_harman", "cookies_file": str(cookie)}, known_stop=3, run=run)
    assert got["new"] == 2 and len(seen) == 6       # 2 new, then 3 known in a row and the next one stops it
    assert [p["id"] for p in s.queue()][:2] == ["12", "11"]


def test_fetch_needs_setup(tmp_path):
    s = core.Store(tmp_path)
    for cfg, msg in (({}, "username"), ({"x_user": "a"}, "login")):
        try:
            xfetch.fetch(s, cfg)
        except RuntimeError as e:
            assert msg in str(e)
        else:
            raise AssertionError("should need setup")


def test_left_counts_beyond_the_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(core, "QUEUE_CAP", 3)
    s = core.Store(tmp_path)
    for i in range(10):
        s.add_post(post(i))
    pf = s.phone_file()
    assert len(pf["xqueue"]["posts"]) == 3 and pf["left"] == 10
    s.apply("p", [{"n": 1, "op": "keep", "id": "0"}])
    assert s.phone_file()["left"] == 9


def test_already_sorted_in_quarry_is_not_offered_again(tmp_path):
    import sqlite3
    db = sqlite3.connect(str(tmp_path / "library.sqlite3"))
    db.executescript("""CREATE TABLE x_inbox(tweet_id TEXT PRIMARY KEY, kinds TEXT, post_url TEXT, author TEXT, author_name TEXT,
        text TEXT, date TEXT, media TEXT, status TEXT, seen REAL, decided TEXT);
        CREATE TABLE items(id INTEGER PRIMARY KEY, path TEXT, post_url TEXT);""")
    db.executemany("INSERT INTO x_inbox(tweet_id, post_url, status) VALUES (?,?,?)",
                   [("1", "https://x.com/a/status/1", "kept"), ("2", "https://x.com/a/status/2", "skipped"), ("3", "", "new"), ("8", "", "skipped")])
    db.execute("INSERT INTO items(path, post_url) VALUES ('p', 'https://twitter.com/b/status/4?s=20')")
    db.commit(); db.close()
    s = core.Store(tmp_path / "data")
    for i in (1, 2, 3, 4, 5):
        s.add_post(post(i))
    assert core.import_quarry(s, tmp_path / "library.sqlite3") == 4      # 1, 2, 4 taken off; 8 now known
    assert [p["id"] for p in s.queue()] == ["3", "5"]
    assert s.ready_list()["items"] == []                                  # Quarry has its keeps already
    assert s.add_post(post(8)) == "known"                                 # a later fetch won't offer it either
    assert core.import_quarry(s, tmp_path / "library.sqlite3") == 0
    assert core.import_quarry(s, tmp_path / "nope.sqlite3") == 0


def test_first_walk_goes_all_the_way_then_looks_stop_early(tmp_path):
    s = core.Store(tmp_path)
    for i in range(20, 0, -1):
        s.add_post(post(i))                # all known (as after taking Quarry's history)
    s.add_post(post(0)); s.posts["0"]["status"] = "new"
    cookie = tmp_path / "c.txt"; cookie.write_text("x")
    cfg = {"x_user": "me", "cookies_file": str(cookie)}
    seen = []

    def run(cmd, on):
        seen.append(cmd)
        for tid in list(range(20, 0, -1)) + [-1, -2]:         # older likes nobody fetched yet, down at the bottom
            if on(line(1000 + tid if tid < 0 else tid, f"https://pbs.twimg.com/{tid}.jpg")):
                return 0
        return 0
    got = xfetch.fetch(s, cfg, known_stop=None, run=run)    # the first walk: no stopping on known likes
    assert got["new"] == 2 and got["complete"] and not got["stopped"]
    got = xfetch.fetch(s, cfg, known_stop=3, run=run)       # after that: stops once caught up
    assert got["stopped"] and got["new"] == 0


def test_cut_short_walk_carries_on(tmp_path):
    s = core.Store(tmp_path)
    cookie = tmp_path / "c.txt"; cookie.write_text("x")
    cfg = {"x_user": "me", "cookies_file": str(cookie)}

    def run(cmd, on):
        on(line(5, "https://pbs.twimg.com/5.jpg"))
        on("[twitter][error] HttpError: 429 Too Many Requests")
        on("[twitter][info] Use '-o cursor=1/DAABCgABGabc_123' to continue downloading from the current position")
        return 4
    got = xfetch.fetch(s, cfg, known_stop=None, run=run)
    assert not got["complete"] and got["cursor"] == "1/DAABCgABGabc_123"
    cmds = []
    xfetch.fetch(s, cfg, known_stop=None, run=lambda c, on: cmds.append(c) or 0, cursor=got["cursor"])
    assert "cursor=1/DAABCgABGabc_123" in cmds[0]


def ig_line(code, still, video="None", user="artist"):
    return "\t".join(["IG", code, f"https://www.instagram.com/p/{code}/", user, json.dumps("An Artist"), "2026-12-01",
                      json.dumps("a caption"), still, video, "1080", "1350"])


def test_instagram_collection(tmp_path):
    s = core.Store(tmp_path)
    cookie = tmp_path / "ig.txt"; cookie.write_text("x")
    cfg = {"ig_collection": "https://www.instagram.com/me/saved/reference/17890001/", "ig_cookies_file": str(cookie)}
    cmds = []

    def run(cmd, on):
        cmds.append(cmd)
        on(ig_line("Cabc12345", "https://scontent/a.jpg"))
        on(ig_line("Cabc12345", "https://scontent/b.jpg"))                        # a second picture of the same post
        on(ig_line("Cvid67890", "https://scontent/v.jpg", "https://scontent/v.mp4"))
        return 0
    got = xfetch.fetch_instagram(s, cfg, run=run)
    assert got["new"] == 2 and "https://www.instagram.com/me/saved/reference/17890001/" in cmds[0]
    p = s.posts["ig:Cabc12345"]
    assert [m["url"] for m in p["media"]] == ["https://scontent/a.jpg", "https://scontent/b.jpg"]
    v = s.posts["ig:Cvid67890"]["media"][0]
    assert v == {"type": "video", "url": "https://scontent/v.mp4", "poster": "https://scontent/v.jpg"}
    # next day: Instagram's links have changed; posts still to sort get the fresh ones, nothing new is added
    got = xfetch.fetch_instagram(s, cfg, run=lambda c, on: on(ig_line("Cabc12345", "https://scontent/a2.jpg")) and 0)
    assert got["new"] == 0 and s.posts["ig:Cabc12345"]["media"][0]["url"] == "https://scontent/a2.jpg"
    s.apply("p", [{"n": 1, "op": "keep", "id": "ig:Cvid67890"}])
    item = s.ready_list()["items"][0]
    assert item["url"] == "https://www.instagram.com/p/Cvid67890/" and item["source"] == "Instagram"


def test_instagram_link_and_setup():
    assert xfetch.ig_collection_url("https://www.instagram.com/asher/saved/refs/17912345678/?hl=en") == \
        "https://www.instagram.com/asher/saved/refs/17912345678/"
    assert xfetch.ig_collection_url("https://www.instagram.com/asher/") == ""
    assert xfetch.fetch_instagram(None, {}) == {"new": 0, "posts": 0, "errors": []}   # not set up: nothing to do


def test_instagram_already_in_quarry(tmp_path):
    import sqlite3
    db = sqlite3.connect(str(tmp_path / "library.sqlite3"))
    db.executescript("CREATE TABLE items(id INTEGER PRIMARY KEY, path TEXT, post_url TEXT);")
    db.execute("INSERT INTO items(path, post_url) VALUES ('p', 'https://www.instagram.com/reel/Cvid67890/?igsh=x')")
    db.commit(); db.close()
    s = core.Store(tmp_path / "data")
    s.add_post({"id": "ig:Cvid67890", "url": "https://www.instagram.com/p/Cvid67890/", "media": []})
    assert core.import_quarry(s, tmp_path / "library.sqlite3") == 1 and s.queue() == []


# 2026-12-31, from desktop Quarry: each ready-list item carries "thumb", the small picture, so Quarry
# needn't look every post up on X. Left out when there's no picture; the rest of the file unchanged.
def test_ready_list_thumb(tmp_path):
    s = core.Store(tmp_path)
    s.add_post({**post(1), "url": "https://x.com/artist/status/1"})
    s.add_post({**post(2), "url": "https://x.com/artist/status/2",
                "media": [{"url": "https://video.twimg.com/ext_tw_video/2/pu/vid/720x720/a.mp4", "type": "video",
                           "thumb": "https://pbs.twimg.com/ext_tw_video_thumb/2/pu/img/b.jpg"}]})
    s.add_post({**post(3), "url": "https://x.com/artist/status/3", "media": []})
    s.add_post({**post(4), "url": "https://x.com/artist/status/4",
                "media": [{"url": "https://pbs.twimg.com/media/Gabc?format=png&name=orig", "type": "photo"},
                          {"url": "https://pbs.twimg.com/media/Gdef.jpg", "type": "photo"}]})
    s.add_post({"id": "ig:ABC", "url": "https://www.instagram.com/p/ABC/", "author": "", "author_name": "", "text": "",
                "date": "", "media": [{"url": "https://scontent.cdninstagram.com/v/t51/x.jpg?stp=dst&_nc_sig=1", "type": "photo"}]})
    s.apply("p", [{"n": i + 1, "op": "keep", "id": pid} for i, pid in enumerate(["1", "2", "3", "4", "ig:ABC"])])
    rl = s.ready_list()
    items = {i["url"]: i for i in rl["items"]}
    assert rl["quarrylinks"] == 1
    assert items["https://x.com/artist/status/1"]["thumb"] == "https://pbs.twimg.com/media/1?format=jpg&name=small"
    assert items["https://x.com/artist/status/2"]["thumb"] == "https://pbs.twimg.com/ext_tw_video_thumb/2/pu/img/b?format=jpg&name=small"
    assert "thumb" not in items["https://x.com/artist/status/3"]
    assert items["https://x.com/artist/status/4"]["thumb"] == "https://pbs.twimg.com/media/Gabc?format=png&name=small"   # the first picture
    assert items["https://www.instagram.com/p/ABC/"]["thumb"] == "https://scontent.cdninstagram.com/v/t51/x.jpg?stp=dst&_nc_sig=1"   # signed: as it is
    for i in rl["items"]:
        assert set(i) <= {"url", "saved", "source", "author", "title", "thumb"}
        assert i.get("thumb", "https://").startswith("https://")


# 2026-12-31: sorting came back unsorted after restarts. Nothing may ever start empty over your sorting.
def _sorted_store(tmp_path):
    s = core.Store(tmp_path)
    for i in (1, 2, 3):
        s.add_post(post(i))
    s.apply("p", [{"n": 1, "op": "keep", "id": "1"}, {"n": 2, "op": "skip", "id": "2"}])
    s.save()
    return s


def test_an_unreadable_sorting_file_is_never_started_over(tmp_path, monkeypatch):
    _sorted_store(tmp_path)
    good = (tmp_path / "state.json").read_text(encoding="utf-8")
    real = core.read_json
    tries = {"n": 0}
    def locked(p):   # Windows: a virus scan holding the file for a moment after the download
        if str(p).endswith("state.json") and tries["n"] < 3:
            tries["n"] += 1
            raise PermissionError("in use")
        return real(p)
    monkeypatch.setattr(core, "_read_state", locked)
    monkeypatch.setattr(core, "READ_WAIT", 0.01)
    s = core.Store(tmp_path)
    assert s.posts["1"]["status"] == "kept" and s.posts["2"]["status"] == "skipped"   # waited, then read it


def test_a_broken_sorting_file_comes_back_from_the_backup(tmp_path):
    _sorted_store(tmp_path)
    core.Store(tmp_path)                                       # a start: makes today's backup
    assert list((tmp_path / "backups").glob("state-*.json"))
    (tmp_path / "state.json").write_text('{"posts": {"1": ', encoding="utf-8")   # broken
    s = core.Store(tmp_path)
    assert s.posts["1"]["status"] == "kept" and s.restored_from


def test_with_no_backup_it_stops_rather_than_wipes(tmp_path):
    (tmp_path / "state.json").write_text('{"posts": {"1": ', encoding="utf-8")
    try:
        core.Store(tmp_path)
        assert False, "should have stopped"
    except core.StateUnreadable:
        pass
    assert (tmp_path / "state.json").read_text(encoding="utf-8") == '{"posts": {"1": '   # left as it was


def test_backups_one_a_day_for_two_weeks(tmp_path):
    _sorted_store(tmp_path)
    b = tmp_path / "backups"; b.mkdir(exist_ok=True)
    for d in range(1, 20):
        (b / f"state-2026-11-{d:02d}.json").write_text("{}", encoding="utf-8")
    core.Store(tmp_path)
    names = sorted(x.name for x in b.glob("state-*.json"))
    assert len(names) == core.BACKUP_DAYS and names[-1] == f"state-{core.today()}.json"


def test_a_second_copy_can_never_undo_sorting(tmp_path):
    a = _sorted_store(tmp_path)
    b = core.Store(tmp_path)                                   # a second copy, loaded now
    a.apply("p", [{"n": 3, "op": "keep", "id": "3"}]); a.save()
    b.save()                                                    # its older copy doesn't win
    assert core.Store(tmp_path).posts["3"]["status"] == "kept"
    a.apply("p", [{"n": 4, "op": "undo", "id": "1"}]); a.save()   # an Undo is a change too
    b.save()
    s = core.Store(tmp_path)
    assert s.posts["1"]["status"] == "new" and s.posts["3"]["status"] == "kept"
    assert s.applied["p"]["last"] == 4
