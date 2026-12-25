// Streyn's own Tailscale connection on the phone and the computer (streyn-net in the apps). The page
// asks the server for a one-time key while it is reachable (at home, or through a Tailscale app) and
// hands it to the app, which logs in once and from then on gets to the server on its own whenever
// the home address does not answer. Here too: the settings rows for the device and for the admin.
import { conn, api, get, put } from './api.js';
import { t } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const OWN = 'http://127.0.0.1:8486';
const TRIED = 'streyn.netTried';
let toast = () => {};
let seq = 0;
const waiting = new Map();
window.__musikNet = (id, j) => {
  waiting.get(id)?.(j);
  waiting.delete(id);
};

export function initNet(toastFn) {
  toast = toastFn;
}

/** This app can carry its own Tailscale connection. */
export function netSupported() {
  return !!(window.MusikAndroid?.netInfo || window.musikDesktop?.net === true);
}

/** State of the connection on this device: { supported, ready, running, error } or null. */
export async function netInfo() {
  if (window.MusikAndroid?.netInfo) {
    try {
      return JSON.parse(window.MusikAndroid.netInfo());
    } catch {
      return null;
    }
  }
  if (window.musikDesktop?.net === true) {
    return new Promise((res) => {
      const id = ++seq;
      waiting.set(id, res);
      window.musikDesktop.netInfo(id);
      setTimeout(() => {
        if (waiting.has(id)) {
          waiting.delete(id);
          res(null);
        }
      }, 3000);
    });
  }
  return null;
}

function hand(key, target) {
  const token = conn.token || '';
  if (window.MusikAndroid?.netEnroll) window.MusikAndroid.netEnroll(key, target, token);
  else if (window.musikDesktop?.netEnroll) window.musikDesktop.netEnroll(key, target, token);
}

/** Gets a key from the server and hands it to the app. */
async function enroll() {
  const r = await api('POST', '/api/tailnet/enroll');
  if (!r?.key || !r?.target) throw new Error('no key');
  hand(r.key, r.target);
}

/** After the start: set the connection up once by itself when the server offers it (at most every 6 hours). */
export async function maybeEnroll(info) {
  if (!netSupported() || !info?.tailnet || location.origin === OWN || !conn.token) return;
  const n = await netInfo();
  if (!n?.supported || n.ready) return;
  const last = Number(localStorage.getItem(TRIED) || 0);
  if (Date.now() - last < 6 * 3600e3) return;
  localStorage.setItem(TRIED, String(Date.now()));
  enroll().catch(() => {});
}

/** Row for this device in Settings > On the go (filled in by fillNet). */
export function netDeviceRow(setRow) {
  if (!netSupported()) return '';
  return setRow(t('netOwn'), '<span id="netbtns"></span>', { hint: '<span id="netstate">…</span>', keys: 'tailscale eingebaut built-in unterwegs on the go vpn verbindung connection' });
}

/** Admin row: OAuth client (or auth key) the server makes the apps' keys with. */
export function netAdminRow(setRow, admin) {
  if (!admin) return '';
  return setRow(
    t('netKeys'),
    `<div class="remoteedit netkeys" id="netkeys"><input id="tsid" class="textin" placeholder="${esc(t('netClientId'))}" autocomplete="off" spellcheck="false"><input id="tssecret" class="textin" type="password" placeholder="tskey-client-…" autocomplete="off" spellcheck="false"><input id="tstag" class="textin" placeholder="tag:streyn-client" autocomplete="off" spellcheck="false"><button class="btn primary" data-savets>${t('save')}</button><button class="btn" data-clearts hidden>${t('netRemove')}</button></div>`,
    { hint: '<span id="tshint">…</span>', keys: 'tailscale oauth client key schlüssel auth tag apps', wide: true }
  );
}

/** Fills both rows once the settings are on screen. */
export async function fillNet(admin) {
  const st = document.getElementById('netstate');
  if (st) {
    const n = await netInfo();
    const btns = document.getElementById('netbtns');
    const own = location.origin === OWN;
    st.textContent = !n?.supported ? t('netMissing') : own ? t('netActive') : n.ready ? t('netReady') : n.error === 'login' ? t('netRelogin') : t('netNotYet');
    if (btns && n?.supported) btns.innerHTML = own ? '' : n.ready ? `<button class="btn" data-netforget>${t('netRemove')}</button>` : `<button class="btn primary" data-netsetup>${t('netSetup')}</button>`;
  }
  if (admin && document.getElementById('tshint')) {
    const c = await get('/api/tailnet').catch(() => null);
    const h = document.getElementById('tshint');
    if (!c) {
      h.textContent = t('netAdminHome');
      document.getElementById('netkeys')?.setAttribute('hidden', '');
      return;
    }
    document.getElementById('tsid').value = c.clientId || '';
    document.getElementById('tstag').value = c.tag || '';
    document.querySelector('[data-clearts]').hidden = !c.mode;
    h.innerHTML = `${esc(c.mode === 'oauth' ? t('netModeOauth') : c.mode === 'key' ? t('netModeKey') : t('netModeNone'))}${c.remote ? '' : ' ' + esc(t('netNeedRemote'))} <a href="https://github.com/Labtoso/Musik/blob/main/docs/tailscale.md#eingebaut" target="_blank" rel="noopener">${t('guide')}</a>`;
  }
}

const ERRS = { bad_secret: 'netBadSecret', bad_key: 'netBadSecret', bad_tag: 'netBadTag', tailscale_denied: 'netDenied', tailscale_tag: 'netBadTag', tailscale_unreachable: 'netNoApi', tailscale_failed: 'netNoApi', no_remote: 'netNeedRemote', not_set_up: 'netModeNone', too_many: 'netTooMany' };

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-savets],[data-clearts],[data-netsetup],[data-netforget]');
  if (!b) return;
  try {
    if (b.matches('[data-savets]')) {
      const id = document.getElementById('tsid').value.trim();
      const secret = document.getElementById('tssecret').value.trim();
      const tag = document.getElementById('tstag').value.trim();
      // a plain auth key goes in the secret field too
      const body = secret.startsWith('tskey-auth-') ? { authKey: secret, tag } : { clientId: id, clientSecret: secret, tag };
      b.disabled = true;
      await put('/api/tailnet', body);
      document.getElementById('tssecret').value = '';
      toast(t('saved'));
    } else if (b.matches('[data-clearts]')) {
      await put('/api/tailnet', { clear: true });
      toast(t('saved'));
    } else if (b.matches('[data-netsetup]')) {
      b.disabled = true;
      await enroll();
      toast(t('netStarted'));
      setTimeout(() => fillNet(false), 4000);
    } else if (b.matches('[data-netforget]')) {
      if (window.MusikAndroid?.netForget) window.MusikAndroid.netForget();
      else window.musikDesktop?.netForget?.();
      localStorage.removeItem(TRIED);
      setTimeout(() => fillNet(false), 800);
    }
  } catch (err) {
    toast(t(ERRS[err.code] || 'error'), 'err');
  } finally {
    b.disabled = false;
    // later: on the computer the bridge call above is a navigation, a second one at once could cancel it
    setTimeout(() => fillNet(!!conn.user?.admin), 700);
  }
});
