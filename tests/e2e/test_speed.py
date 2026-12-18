"""Retime's Speed tab: desktop Quarry's speed view on the phone (Follow, Push, Detail, Overall, the Key pill, zoom, Warp)."""
from test_player import BASE, loaded

def open_speed(page, clip='swing.webm'):
    page.add_init_script("localStorage.setItem('qg_rt_tab', 'speed')")
    page.goto(f'{BASE}?test=player&clip={clip}'); page.wait_for_selector('#player', state='visible'); loaded(page)
    page.click('#secBtn'); page.wait_for_selector('#sCurve[data-motion]', timeout=15000)

def last_warp(page):
    return [c['warp'] for c in page.evaluate('window.changes') if c.get('warp')][-1]

def drag_field(page, sel, frac):
    bx = page.locator(f'{sel} .body').bounding_box(); y = bx['y'] + bx['height'] / 2
    page.mouse.move(bx['x'] + bx['width'] / 2, y); page.mouse.down(); page.mouse.move(bx['x'] + bx['width'] * frac, y, steps=6); page.mouse.up()

def frames_len(page):
    t = page.inner_text('#svLen'); return int(t.split('→ ')[1]) if '→' in t else int(t.split(' ')[0])

def test_fresh_shot_then_follow(page):
    open_speed(page)
    assert 'fresh' in page.get_attribute('#sfFollow', 'class') and page.locator('#sCue').is_visible()
    assert 'waiting' in page.get_attribute('#sfPush', 'class') and 'waiting' in page.get_attribute('#sfDetail', 'class')
    assert page.inner_text('#svLen') == '96 frames' and page.inner_text('#sfOverall .val') == '1.00x'
    assert not page.locator('#wCurve').is_visible() and not page.locator('#wTop').is_visible()
    drag_field(page, '#sfFollow', 0.75)
    w = last_warp(page)
    assert w['speed']['follow'] > 0 and w['speed']['moved'] and len(w['keys']) > 2
    assert page.inner_text('#sfFollow .val').startswith('+') and not page.locator('#sCue').is_visible()
    assert 'waiting' not in page.get_attribute('#sfPush', 'class')
    assert int(page.get_attribute('#sCurve', 'data-keys')) == int(page.inner_text('#sfDetail .val'))
    assert 'on' in page.get_attribute('#viewBtn', 'class').split()

def test_taps_push_detail_overall(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    n0 = int(page.inner_text('#sfDetail .val'))
    page.click('#sfDetail .pm.r'); assert int(page.inner_text('#sfDetail .val')) == n0 + 1
    assert int(page.get_attribute('#sCurve', 'data-keys')) == n0 + 1
    page.click('#sfPush .pm.r'); assert page.inner_text('#sfPush .val') == ''   # Push springs back
    L = frames_len(page)
    for _ in range(4): page.click('#sfOverall .pm.r')
    assert page.inner_text('#sfOverall .val') == f'{1.05 ** 4:.2f}x'
    assert frames_len(page) < L                              # faster overall: fewer played frames
    for _ in range(4): page.click('#sfOverall .pm.l')
    assert page.inner_text('#sfOverall .val') == '1.00x' and frames_len(page) == L

def test_key_pill_sets_a_key_where_the_playhead_is(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    L = frames_len(page); cb = page.locator('#sCurve').bounding_box()
    x = cb['x'] + 42 + 30 / (L - 1) * (cb['width'] - 48)
    page.mouse.click(x, cb['y'] + 120)                        # tap the graph: the playhead goes there
    assert page.inner_text('#fr').startswith('31')
    page.mouse.click(x, cb['y'] + 13)                        # the Key pill over it
    w = last_warp(page)
    assert len(w['speed']['hand']) == 1 and abs(frames_len(page) - L) <= 1
    k = int(page.inner_text('#sKey').split()[1]); assert abs(k - 31) <= 1 and page.inner_text('#fr').startswith(str(k))   # the playhead stays on it
    # undo (in the Curve tab's tools) takes it back off
    page.click('#tabCurve'); page.click('#undo')
    assert len(last_warp(page)['speed']['hand']) == 0
    page.click('#tabSpeed'); assert page.locator('#sCurve').is_visible()

def add_key_at(page, f):
    L = frames_len(page); cb = page.locator('#sCurve').bounding_box()
    x = cb['x'] + 42 + f / (L - 1) * (cb['width'] - 48)
    page.mouse.click(x, cb['y'] + 120); page.mouse.click(x, cb['y'] + 13)
    return x, cb

def test_double_tap_a_key_then_drag_it_up_makes_it_faster(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    x, cb = add_key_at(page, 30)
    hand0 = last_warp(page)['speed']['hand'][0]
    ky = cb['y'] + float(page.get_attribute('#sCurve', 'data-sel-y'))
    page.mouse.click(x, ky)                                      # first tap…
    page.mouse.move(x, ky); page.mouse.down()                    # …second: the key itself
    assert page.get_attribute('#sCurve', 'data-mode') == 'key'
    page.mouse.move(x, ky - 40, steps=6); page.mouse.up()
    hand = last_warp(page)['speed']['hand']
    assert len(hand) == 1 and hand[0]['h'] > hand0['h'] * 1.3

def test_single_tap_shows_tangent_handles_that_never_slide_the_key(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    x, cb = add_key_at(page, 30)
    ky = cb['y'] + float(page.get_attribute('#sCurve', 'data-sel-y'))
    page.wait_for_timeout(450)
    page.mouse.click(x, ky)
    assert page.get_attribute('#sCurve', 'data-mode') == 'ease'
    hL, hR = float(page.get_attribute('#sCurve', 'data-h-l')), float(page.get_attribute('#sCurve', 'data-h-r'))
    assert hL < (x - cb['x']) < hR and hR - hL > 20    # either side of the key, three quarters of the way to its neighbours
    f0, h0 = last_warp(page)['speed']['hand'][0]['f'], last_warp(page)['speed']['hand'][0]['h']
    page.wait_for_timeout(450)
    page.mouse.move(x, ky); page.mouse.down(); page.mouse.move(x + 50, ky - 30, steps=6); page.mouse.up()
    assert last_warp(page)['speed']['hand'][0]['f'] == f0 and last_warp(page)['speed']['hand'][0]['h'] == h0   # one tap: the key never slides
    # the handle: drag the right one in; the key stays on its frame
    page.mouse.move(cb['x'] + hR, ky); page.mouse.down(); page.mouse.move(cb['x'] + hR + 25, ky, steps=6); page.mouse.up()
    h = last_warp(page)['speed']['hand'][0]
    assert h['f'] == f0 and h.get('eR') is not None and h.get('eL') is None

def test_push_springs_back(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    drag_field(page, '#sfPush', 0.8)
    w = last_warp(page)['speed']
    assert w['push'] == 0 and w['scale'] > 1.1
    assert page.inner_text('#sfPush .val') == ''
    page.click('#sfPush .pm.r'); assert last_warp(page)['speed']['push'] == 0 and last_warp(page)['speed']['scale'] > w['scale']

def test_more_button_dims_when_it_has_nothing(page):
    open_speed(page)
    assert 'dim' in page.get_attribute('#more', 'class')
    page.click('#more'); page.wait_for_timeout(200); assert not page.locator('#moreVeil').is_visible()

def test_warp_button_tap_and_hold(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    page.click('#viewBtn')
    assert 'on' not in page.get_attribute('#viewBtn', 'class').split() and page.inner_text('#svLen').endswith('original')
    assert page.inner_text('#viewBtn').strip() == 'Warp'
    page.click('#viewBtn'); assert 'on' in page.get_attribute('#viewBtn', 'class').split()
    b = page.locator('#viewBtn').bounding_box(); page.mouse.move(b['x'] + 20, b['y'] + 10)
    page.mouse.down(); page.wait_for_timeout(500)
    assert 'on' not in page.get_attribute('#viewBtn', 'class').split()   # held: the original
    page.mouse.up(); assert 'on' in page.get_attribute('#viewBtn', 'class').split()   # let go: back

def test_pinch_zooms_with_the_shape_kept(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    page.evaluate("""() => { const c = document.getElementById('sCurve'), r = c.getBoundingClientRect(), cy = r.top + 110, cx = r.left + r.width / 2;
        const ev = (t, id, x) => c.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: cy, bubbles: true, pointerType: 'touch' }));
        ev('pointerdown', 1, cx - 30); ev('pointerdown', 2, cx + 30);
        for (let i = 1; i <= 6; i++) { ev('pointermove', 1, cx - 30 - i * 10); ev('pointermove', 2, cx + 30 + i * 10); }
        ev('pointerup', 1, cx - 90); ev('pointerup', 2, cx + 90); }""")
    z = float(page.get_attribute('#sCurve', 'data-zoom')); assert 2.5 < z < 3.5, z
    assert page.get_attribute('#sCurve', 'data-r')           # one scale for both ways: the shape is kept

def test_speed_and_curve_tabs(page):
    open_speed(page); drag_field(page, '#sfFollow', 0.75)
    page.click('#tabCurve')
    assert page.locator('#wCurve').is_visible() and page.locator('#wKey').is_visible() and not page.locator('#sPanel').is_visible()
    page.click('#tabSpeed'); assert page.locator('#sPanel').is_visible() and not page.locator('#wTop').is_visible()
