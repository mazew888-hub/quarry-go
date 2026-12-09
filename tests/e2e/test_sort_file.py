"""Sort without a Drive sign-in: likes come in as a file picked from Files, choices go out as a file."""
import json

from devlab_stub import FACE, UNLOCK
BASE = 'http://localhost:8765/'
BUNDLE = {'kind': 'quarry-phone',
          'status': {'snapshot': 's1', 'written': '2026-11-26T15:00:00', 'x_checked': '2026-11-26T14:00:00'},
          'library': {'snapshot': 's1', 'items': []}, 'folders': {'folders': ['Anim refs']}, 'tags': {'tags': []},
          'xqueue': {'posts': [{'id': '101', 'author': 'a', 'text': 'one', 'media': []},
                               {'id': '102', 'author': 'b', 'text': 'two', 'media': []}]}}

def go(page):
    page.add_init_script("localStorage.setItem('qg_extra_tabs', '1');"); page.add_init_script(FACE)
    page.goto(BASE + '#/'); page.wait_for_selector('#reviews.show', timeout=8000); page.evaluate(UNLOCK)
    page.evaluate("async () => { const S = await import('/js/store.js'); await S.phoneReset(); }")
    page.evaluate("location.hash = '#/sort'"); page.wait_for_selector('#sort.show')

def bring(page, body, name='for phone.json'):
    page.set_input_files('#soPick', files=[{'name': name, 'mimeType': 'application/json', 'buffer': json.dumps(body).encode()}])

def test_asks_for_the_file_first(page):
    go(page)
    page.wait_for_selector('.so-msg h2:has-text("Bring in your likes")')
    assert page.locator('#soRefresh').is_hidden() and page.locator('#soMsgBtn').is_visible()

def test_bring_in_then_send(page):
    go(page); bring(page, BUNDLE)
    page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)", timeout=8000)
    page.click('#soSkip')
    page.wait_for_selector('#soSend[aria-label="Send 1"]')
    with page.expect_download() as d: page.click('#soSend')
    dl = d.value
    assert dl.suggested_filename.startswith('p-') and dl.suggested_filename.endswith('-00000001.json')
    body = json.loads(open(dl.path()).read())
    assert [a['op'] for a in body['actions']] == ['skip'] and body['actions'][0]['id'] == '101'
    page.wait_for_selector('#soSend', state='hidden')

def test_wrong_file_is_refused(page):
    go(page); bring(page, {'hello': 1}, 'notes.json')
    page.wait_for_selector('.so-msg h2:has-text("Bring in your likes")')

def test_same_bundle_twice_is_skipped(page):
    go(page)
    body = {'kind': 'quarry-phone', 'version': 1, 'sig': 'a' * 40, **{k: v for k, v in BUNDLE.items() if k != 'kind'}}
    bring(page, body); page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)", timeout=8000)
    bring(page, body); page.wait_for_function("document.getElementById('toast').textContent.includes('Already up to date')", timeout=8000)
    body2 = {**body, 'sig': 'b' * 40}; body2['xqueue'] = {'posts': BUNDLE['xqueue']['posts'][:1]}
    bring(page, body2); page.wait_for_function("/1 left/.test(document.getElementById('soCount').textContent)", timeout=8000)

# ---------- likes from the X likes app ("X likes for phone.json"), Dec 2026
def xfile(posts, applied=None, sig='c' * 40):
    return {'sig': sig, 'kind': 'x-likes', 'version': 1, 'written': '2026-12-08T09:00:00-08:00', 'machine': 'PC',
            'x_checked': '2026-12-08T08:00:00-08:00', 'xqueue': {'version': 1, 'posts': posts}, 'applied': applied or {}}

def test_x_likes_file_is_the_queue(page):
    go(page); bring(page, xfile(BUNDLE['xqueue']['posts']), 'X likes for phone.json')
    page.wait_for_function("/2 left/.test(document.getElementById('soCount').textContent)", timeout=8000)
    assert 'Likes from the X app' in page.inner_text('#soStatus')
    # Quarry's own file (X sorting off there: no likes in it) doesn't empty the queue
    bring(page, {**BUNDLE, 'xqueue': {'posts': []}})
    page.wait_for_timeout(400); assert '2 left' in page.inner_text('#soCount')
    page.click('#soKeep'); page.wait_for_selector('#soSend[aria-label="Send 1"]')
    with page.expect_download() as d: page.click('#soSend')
    body = json.loads(open(d.value.path()).read())
    assert body['actions'][0]['op'] == 'keep' and body['actions'][0]['id'] == '101'
    phone = body['phone']
    # Quarry says it carried out n=1 (it reads every action, and leaves likes alone now): the keep stays
    # pending until the X app's file says so
    bring(page, {**BUNDLE, 'xqueue': {'posts': []}, 'applied': {phone: {'last': 1, 'failed': [{'n': 1, 'op': 'keep', 'reason': 'X likes are off'}], 'time': '2026-11-26T14:59:00'}}})
    page.wait_for_timeout(300); assert '1 left' in page.inner_text('#soCount') and 'failed' not in page.inner_text('#soStatus')
    assert page.evaluate("(async () => (await import('/js/phone.js')).current().pending)()") == 1
    # the X app has it: posts 102 left, and nothing pending
    bring(page, xfile(BUNDLE['xqueue']['posts'][1:], {phone: {'last': 1, 'failed': [], 'time': '2026-12-08T08:59:00-08:00'}}, 'd' * 40), 'X likes for phone.json')
    page.wait_for_timeout(400); assert page.evaluate("(async () => (await import('/js/phone.js')).current().pending)()") == 0
    assert '1 left' in page.inner_text('#soCount')
