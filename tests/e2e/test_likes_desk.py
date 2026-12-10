"""The X likes app's own window: its helper (likes/app.py) running for real, Quarry Go's Sort at the desk."""
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path
import pytest

ROOT = Path(__file__).resolve().parents[2]
URL = 'http://127.0.0.1:47321'

@pytest.fixture
def helper(tmp_path, request):
    n = getattr(request, 'param', 3)
    data, sync = tmp_path / 'data', tmp_path / 'Quarry Sync'
    data.mkdir(); (sync / 'phone' / 'actions').mkdir(parents=True)
    cookies = tmp_path / 'cookies.txt'; cookies.write_text('# test')
    (data / 'config.json').write_text(json.dumps({'x_user': 'asher_harman', 'cookies_file': str(cookies), 'sync_folder': str(sync), 'fetch_time': '23:59'}))
    posts = {}
    for i in range(n):
        posts[str(100 + i)] = {'id': str(100 + i), 'url': f'https://x.com/artist/status/{100 + i}', 'author': 'artist', 'author_name': 'An Artist',
                               'text': f'post {i}', 'date': '2026-12-01', 'status': 'new', 'seen': 1000 - i, 'decided': None,
                               'media': [{'type': 'photo', 'url': f'{URL}/tests/fixtures/phone/x{i}.jpg', 'poster': None}]}
    (data / 'state.json').write_text(json.dumps({'version': 1, 'posts': posts, 'applied': {}, 'x_checked': '2026-12-08T08:00:00-08:00'}))
    p = subprocess.Popen([sys.executable, str(ROOT / 'likes' / 'app.py'), '--headless', '--no-window'], env={**os.environ, 'XLIKES_DATA': str(data)})
    for _ in range(50):
        try: urllib.request.urlopen(URL + '/api/config', timeout=1); break
        except Exception: time.sleep(0.2)
    yield {'data': data, 'sync': sync}
    p.terminate(); p.wait()

def test_sort_at_the_desk(page, helper):
    page.goto(URL + '/?desk=1#/sort')
    page.wait_for_function("/3 left/.test(document.getElementById('soCount').textContent)", timeout=15000)
    assert page.locator('#tabbar').is_hidden() and page.locator('#soSend').is_hidden() and page.locator('#soBring').is_hidden()
    assert page.get_attribute('#soRefresh', 'aria-label') == 'Get latest'
    page.keyboard.press('ArrowRight'); page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)")
    page.wait_for_timeout(350); page.click('#soSkip'); page.wait_for_function("/1 left/.test(document.getElementById('soCount').textContent)")
    page.wait_for_timeout(500)
    st = json.loads((helper['data'] / 'state.json').read_text())
    assert st['posts']['100']['status'] == 'kept' and st['posts']['101']['status'] == 'skipped'
    rl = json.loads((helper['sync'] / 'ready' / 'X likes.quarrylinks').read_text())
    assert [i['url'] for i in rl['items']] == ['https://x.com/artist/status/100']
    pf = json.loads((helper['sync'] / 'phone' / 'X likes for phone.json').read_text())
    assert [p['id'] for p in pf['xqueue']['posts']] == ['102']
    # undo brings the skip back, at the desk and in the phone's file
    page.click('#soUndo'); page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)")
    page.wait_for_timeout(500)
    pf = json.loads((helper['sync'] / 'phone' / 'X likes for phone.json').read_text())
    assert sorted(p['id'] for p in pf['xqueue']['posts']) == ['101', '102']

def test_phone_choices_reach_the_desk(page, helper):
    (helper['sync'] / 'phone' / 'actions' / 'p-x-00000001.json').write_text(json.dumps(
        {'version': 1, 'phone': 'p-x', 'seq': 1, 'actions': [{'n': 1, 'op': 'keep', 'id': '100'}, {'n': 2, 'op': 'tag', 'key': 'a', 'add': ['b']}]}))
    page.goto(URL + '/?desk=1#/sort')   # opening the window looks at Quarry Sync first
    page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)", timeout=15000)
    rl = json.loads((helper['sync'] / 'ready' / 'X likes.quarrylinks').read_text())
    assert len(rl['items']) == 1

def test_settings_page_and_get_latest_needs_setup(page, helper):
    page.goto(URL + '/settings'); page.wait_for_function("document.getElementById('x_user').value === 'asher_harman'")
    page.fill('#cookies_file', ''); page.click('#save')
    page.wait_for_function("document.getElementById('msg').textContent.includes('X login')")
    page.goto(URL + '/?desk=1#/sort'); page.wait_for_selector('.so-card')
    page.click('#soRefresh')
    page.wait_for_function("document.getElementById('toast').textContent.includes('First set up')", timeout=8000)


@pytest.mark.parametrize('helper', [520], indirect=True)
def test_count_is_every_like_left_not_just_the_file(page, helper):
    """Only the newest 500 travel in the file; the count is all 520, and goes down with every choice."""
    page.goto(URL + '/?desk=1#/sort')
    page.wait_for_function("/520 left/.test(document.getElementById('soCount').textContent)", timeout=15000)
    page.click('#soKeep'); page.wait_for_function("/519 left/.test(document.getElementById('soCount').textContent)")
    page.wait_for_timeout(350); page.click('#soSkip'); page.wait_for_function("/518 left/.test(document.getElementById('soCount').textContent)")
    page.wait_for_timeout(800)
    assert '518 left' in page.inner_text('#soCount')   # and stays there once the app has answered

def test_update_key_at_the_desk(page, helper):
    page.route('**/api/update', lambda r: r.fulfill(json={'build': 12, 'latest': None, 'state': 'current', 'error': '', 'can_update': True}))
    page.route('**/api/update/check', lambda r: r.fulfill(json={'build': 12, 'latest': 13, 'state': 'ready', 'error': '', 'can_update': True}))
    page.goto(URL + '/?desk=1#/sort'); page.wait_for_selector('.so-card')
    page.wait_for_selector('#soUpd:not([hidden])')
    assert page.get_attribute('#soUpd', 'aria-label') == 'Check for updates' and page.get_attribute('#soUpd', 'title').startswith('Build 12')
    page.click('#soUpd')
    page.wait_for_selector('#soUpd.wide.pri'); assert page.inner_text('#soUpd') == 'Restart to update'
    page.wait_for_function("document.getElementById('toast').textContent.includes('Build 13 is ready')")

def test_no_update_key_on_the_phone(page):
    page.goto('http://localhost:8765/#/'); page.wait_for_selector('#reviews.show')
    assert page.locator('#soUpd').count() == 0 or page.locator('#soUpd').is_hidden()
