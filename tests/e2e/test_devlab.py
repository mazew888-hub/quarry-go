"""Dev lab: no way in from Settings; hold the Quarry logo key 3 s and X likes ripples open."""

BASE = 'http://localhost:8765/'

def go(page):
    page.add_init_script("localStorage.setItem('qg_devlab_test', '0')")
    page.goto(BASE + '#/'); page.wait_for_selector('#reviews.show', timeout=8000)
    page.wait_for_selector('#intro', state='detached', timeout=8000)

def hold(page, ms=3300, enter=True):
    b = page.locator('#gear').bounding_box(); x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
    page.mouse.move(x, y); page.mouse.down(); page.wait_for_timeout(ms)
    if ms >= 3000: assert page.locator('#xTitle').count() == 1   # opens with the finger still down
    page.mouse.up()
    if enter and ms >= 3000:   # the X likes title card: a tap to go in
        page.wait_for_selector('#xTitle'); page.wait_for_timeout(350); page.mouse.click(200, 600)

def test_not_in_settings(page):
    go(page); page.click('#gear'); page.wait_for_selector('#settingsVeil', state='visible')
    assert 'X likes' not in page.inner_text('#settingsVeil') and page.locator('#tabbar.show').count() == 0

def test_hold_shows_the_title_card_and_a_tap_opens_sort_with_a_ripple(page):
    go(page); page.evaluate("localStorage.setItem('qg_extra_tabs', '0')")
    hold(page, enter=False)
    page.wait_for_selector('#xTitle'); assert page.locator('#sort.show').count() == 0   # waits for the tap
    assert 'X likes' in page.inner_text('#xTitle')
    page.wait_for_timeout(350); page.mouse.click(200, 600)
    page.wait_for_selector('#sort.show')
    assert page.locator('#settingsVeil').is_hidden()
    assert page.evaluate("document.getElementById('sort').style.transform") != ''   # rippling in
    page.wait_for_timeout(1400)
    assert page.evaluate("(() => { const s = document.getElementById('sort').style; return s.transform + s.webkitMaskImage + s.maskImage })()") == ''
    assert not page.evaluate("document.getElementById('reviews').classList.contains('stay')")
    page.wait_for_selector('#xTitle', state='detached')

def test_a_shorter_hold_is_just_settings(page):
    go(page); hold(page, 1800)
    page.wait_for_selector('#settingsVeil', state='visible'); assert page.locator('#sort.show').count() == 0

def test_sort_shut_after_reload(page):
    go(page); hold(page); page.wait_for_selector('#sort.show')
    page.reload(); page.wait_for_selector('#reviews.show')
    page.evaluate("location.hash = '#/sort'"); page.wait_for_timeout(300)
    assert page.locator('#sort.show').count() == 0 and page.locator('#tabbar.show').count() == 0
