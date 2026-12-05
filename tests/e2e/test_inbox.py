"""Inbox: links and pictures kept on the phone for Quarry, sent as one file to Quarry Sync › phone › actions."""
import json
BASE = 'http://localhost:8765/'

def go(page, path='#/inbox'):
    page.goto(BASE + '#/'); page.wait_for_selector('#reviews.show')
    page.evaluate("async () => { const S = await import('/js/store.js'); await S.kvSet('inbox', []); }")
    page.evaluate(f"location.hash = '{path}'"); page.wait_for_selector('#inbox.show')

def test_tab_sits_next_to_review(page):
    go(page)
    ids = page.eval_on_selector_all('#tabbar .tab:not([hidden])', 'els => els.map(e => e.id)')
    assert ids[-2:] == ['tab-inbox', 'tab-review'] and 'on' in page.get_attribute('#tab-inbox', 'class')
    page.click('#tab-review'); page.wait_for_selector('#reviews.show'); assert page.locator('#inbox.show').count() == 0

def test_paste_link_saves_it_once(page, context):
    context.grant_permissions(['clipboard-read', 'clipboard-write'])
    go(page)
    page.evaluate("navigator.clipboard.writeText('Look at this https://pin.it/4zdj8772l')")
    page.click('#ibPaste'); page.wait_for_selector('.ib-row')
    assert 'Pinterest' in page.inner_text('.ib-row') and 'pin.it/4zdj8772l' in page.inner_text('.ib-row')
    page.click('#ibPaste'); page.wait_for_timeout(300)
    assert page.locator('.ib-row').count() == 1 and page.inner_text('#ibSendN') == '1'

def test_typed_link_when_clipboard_is_blocked(page):
    go(page)
    page.evaluate("() => { navigator.clipboard.readText = () => Promise.reject(new Error('no')); }")
    page.click('#ibPaste'); page.fill('#ibUrl', 'pin.it/abc'); page.press('#ibUrl', 'Enter')
    page.wait_for_selector('.ib-row'); assert 'https://pin.it/abc' in page.evaluate("(async () => JSON.stringify(await (await import('/js/inbox.js')).items()))()")

def test_photo_and_send_file(page):
    go(page)
    page.set_input_files('#ibPick', files=[{'name': 'ref.png', 'mimeType': 'image/png', 'buffer': bytes.fromhex('89504e470d0a1a0a')}])
    page.wait_for_selector('.ib-pic')
    page.evaluate("() => { navigator.canShare = null; }")   # no Share sheet here: falls back to a download
    with page.expect_download() as d: page.click('#ibSend')
    body = json.loads(open(d.value.path()).read())
    assert body['kind'] == 'inbox' and body['items'][0]['name'] == 'ref.png' and body['items'][0]['data']
    assert d.value.suggested_filename.startswith('inbox-')
    page.wait_for_selector('.ib-row.sent'); assert page.locator('#ibSend').is_hidden()

def test_android_share_target_saves_the_link(page):
    page.goto(BASE + '?text=' + 'Saw this https%3A%2F%2Fx.com%2Fa%2Fstatus%2F1'); page.wait_for_selector('#inbox.show')
    page.wait_for_selector('.ib-row'); assert 'X' in page.inner_text('.ib-row b')
    assert page.evaluate('location.search') == ''
