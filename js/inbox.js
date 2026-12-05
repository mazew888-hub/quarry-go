// Inbox: links and pictures found while browsing on the phone, kept for Quarry.
// Copy a link anywhere, then Paste link here; or Add photo from the camera roll. Send hands one file to the
// Share sheet (Drive › Quarry Sync › phone › actions) and desktop Quarry brings the items in through its import step.
// Nothing here touches the network: links are stored as text, pictures stay on the phone until you send them.
import * as Feel from './feel.js';
import * as S from './store.js';
import { esc, ago } from './ui.js';

const svg = (d, w = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  send: svg('<path d="M12 16V5"/><path d="M7 10l5-5 5 5"/><path d="M5 20h14"/>'),
  paste: svg('<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M12 9v7M8.5 12.5h7"/>'),
  photo: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2.4),
};
const KEY = 'inbox', KEEP_SENT = 30;

// The first web link in some shared or pasted text ("Check this out https://pin.it/abc" → the link).
export function findLink(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  if (m) return m[0].replace(/[).,;!?]+$/, '');
  const bare = String(text || '').trim().match(/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i);   // "pin.it/abc" with no https
  return bare ? 'https://' + bare[0] : '';
}
// Where a link is from, for the list: pin.it → Pinterest, x.com → X …
export function siteOf(url) {
  let h = ''; try { h = new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Link'; }
  const known = [[/(^|\.)pin\.it$|pinterest\./, 'Pinterest'], [/(^|\.)(x|twitter)\.com$/, 'X'], [/instagram\.com$/, 'Instagram'],
    [/(youtube\.com|youtu\.be)$/, 'YouTube'], [/artstation\.com$/, 'ArtStation'], [/tiktok\.com$/, 'TikTok'], [/reddit\.com$/, 'Reddit']];
  for (const [re, name] of known) if (re.test(h)) return name;
  return h;
}

export async function items() { return (await S.kvGet(KEY)) || []; }
async function put(list) { await S.kvSet(KEY, list); }
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// Adds a link; a link already waiting isn't added twice. Returns false when there's no link in the text.
export async function addLink(text) {
  const url = findLink(text); if (!url) return false;
  const list = await items();
  if (list.some(i => i.kind === 'link' && i.url === url && !i.sent)) return 'dup';
  list.unshift({ id: newId(), kind: 'link', url, time: new Date().toISOString(), sent: false });
  await put(list); return true;
}
export async function addFiles(files) {
  const list = await items();
  for (const f of files) list.unshift({ id: newId(), kind: f.type.startsWith('video') ? 'video' : 'image', name: f.name || 'photo', type: f.type, blob: f, time: new Date().toISOString(), sent: false });
  await put(list); return files.length;
}
export async function remove(id) { await put((await items()).filter(i => i.id !== id)); }

const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
// The file desktop Quarry reads from Quarry Sync › phone › actions (see docs/inbox-file.md).
export async function inboxFile(list, phoneId) {
  const out = list.filter(i => !i.sent);
  if (!out.length) return null;
  const body = { version: 1, kind: 'inbox', phone: phoneId, time: new Date().toISOString().slice(0, 19), items: [] };
  for (const i of out) body.items.push(i.kind === 'link' ? { kind: 'link', url: i.url, saved: i.time }
    : { kind: i.kind, name: i.name, type: i.type, saved: i.time, data: await b64(i.blob) });
  const name = `inbox-${phoneId}-${Date.now()}.json`;
  return { file: new File([JSON.stringify(body)], name, { type: 'application/json' }), ids: out.map(i => i.id) };
}
async function markSent(ids) {
  const list = await items(), now = new Date().toISOString();
  for (const i of list) if (ids.includes(i.id)) { i.sent = now; delete i.blob; }   // the picture has gone to Quarry: free the space
  const waiting = list.filter(i => !i.sent), sent = list.filter(i => i.sent).slice(0, KEEP_SENT);
  await put([...waiting, ...sent]);
}

export function createInbox(root, { phone, toast }) {
  root.innerHTML = `
    <div class="so-top">
      <h1>Inbox <small class="so-count" id="ibCount"></small></h1>
      <button class="btn pri so-key" id="ibSend" aria-label="Send" hidden>${I.send}<b id="ibSendN"></b></button>
    </div>
    <p class="ib-lead">Found something while you're away from Quarry? Keep it here and send it when you're ready.</p>
    <div class="ib-adds">
      <button class="btn pri ib-add" id="ibPaste">${I.paste}<span>Paste link</span></button>
      <label class="btn ib-add" for="ibPick">${I.photo}<span>Add photo</span></label>
      <input type="file" id="ibPick" accept="image/*,video/*" multiple hidden>
    </div>
    <form class="ib-type" id="ibForm" hidden><input id="ibUrl" type="text" inputmode="url" autocapitalize="off" spellcheck="false" autocomplete="off" placeholder="Paste a link here"><button class="btn pri" type="submit">Save</button></form>
    <div class="ib-list" id="ibList"></div>`;
  const $ = id => root.querySelector('#' + id);
  const urls = new Set();
  const free = () => { for (const u of urls) URL.revokeObjectURL(u); urls.clear(); };

  async function render() {
    const list = await items(); free();
    const waiting = list.filter(i => !i.sent), sent = list.filter(i => i.sent);
    $('ibCount').textContent = `${waiting.length} waiting`;
    $('ibSend').hidden = !waiting.length; $('ibSendN').textContent = waiting.length; $('ibSend').setAttribute('aria-label', `Send ${waiting.length}`);
    const row = i => {
      const pic = i.blob && i.kind === 'image' ? (() => { const u = URL.createObjectURL(i.blob); urls.add(u); return `<i class="ib-pic" style="background-image:url('${u}')"></i>`; })()
        : `<i class="ib-ic">${i.kind === 'link' ? I.link : I.photo}</i>`;
      const title = i.kind === 'link' ? siteOf(i.url) : i.kind === 'video' ? 'Video' : 'Picture';
      const sub = i.kind === 'link' ? i.url.replace(/^https?:\/\/(www\.)?/, '') : i.name;
      return `<div class="ib-row${i.sent ? ' sent' : ''}" data-id="${esc(i.id)}">${pic}
        <div class="ib-t"><b>${esc(title)}</b><span>${esc(sub)}</span></div>
        <em>${i.sent ? 'Sent' : esc(ago(i.time))}</em>
        ${i.sent ? '' : `<button class="btn ib-del" aria-label="Remove">${I.x}</button>`}</div>`;
    };
    $('ibList').innerHTML = !list.length ? `<div class="ib-empty">${I.link}<p>Nothing saved yet.<br>In any app, tap Share › Copy link, then Paste link here.</p></div>`
      : waiting.map(row).join('') + (sent.length ? `<div class="sub ib-sub">Sent to Quarry</div>` + sent.map(row).join('') : '');
  }

  async function save(text) {
    const r = await addLink(text);
    if (r === 'dup') { toast('Already in your inbox'); return true; }
    if (!r) return false;
    Feel.sound('key'); toast('Saved for Quarry'); render(); return true;
  }
  $('ibPaste').onclick = async () => {
    Feel.tap(); Feel.sound('key');
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { /* not allowed: type it instead */ }
    if (text && await save(text)) return;
    if (text) toast('No link on the clipboard');
    $('ibForm').hidden = false; $('ibUrl').focus();
  };
  $('ibForm').onsubmit = async e => {
    e.preventDefault();
    if (await save($('ibUrl').value)) { $('ibUrl').value = ''; $('ibForm').hidden = true; } else toast("That doesn't look like a link");
  };
  $('ibPick').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    try { const n = await addFiles(files); Feel.sound('key'); toast(n === 1 ? 'Saved for Quarry' : `${n} saved for Quarry`); }
    catch (err) { toast(S.friendlySaveError(err).message); }
    render();
  };
  $('ibList').onclick = async e => {
    const del = e.target.closest('.ib-del'); if (!del) return;
    Feel.sound('mouse'); await remove(del.closest('.ib-row').dataset.id); render();
  };
  $('ibSend').onclick = async () => {
    Feel.tap(); Feel.sound('key');
    const out = await inboxFile(await items(), await phone.phoneId()); if (!out) return;
    if (navigator.canShare && navigator.canShare({ files: [out.file] })) {
      toast('Tap Drive › Quarry Sync › phone › actions');
      try { await navigator.share({ files: [out.file] }); await markSent(out.ids); toast('Sent: Quarry brings them in on your PC'); }
      catch (err) { if (err.name !== 'AbortError') toast(err.message); }
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(out.file); a.download = out.file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000); await markSent(out.ids);
    }
    render();
  };

  return {
    open() { root.classList.add('show'); render(); },
    close() { root.classList.remove('show'); free(); $('ibForm').hidden = true; },
    save,
  };
}
