'use strict';
/* =========================================================
   개인 링크 모드
   - '개인 링크 만들기'를 누르면 긴 암호(열쇠)가 든 링크가 생기고, 데이터가 Vercel 저장소에 올라가요.
   - 그 링크를 다른 컴퓨터에서 열면 같은 데이터가 나오고, 고치면 자동 저장돼요.
   - 열쇠는 주소의 # 뒤에만 있어서 서버 기록에 남지 않아요. 링크를 다른 사람에게 보내지 마세요.
   ========================================================= */
(function () {
  if (window.FOODEATS_CLOUD && window.FOODEATS_CLOUD.url) return; // 로그인(Supabase) 모드면 사용 안 함

  const API = '/api/data';
  const KEY_LS = 'foodeats-link-key';
  let key = null;
  let version = '';
  let timer = null;
  let busy = false;
  let blocked = false; // 다른 컴퓨터의 최신 내용과 충돌 → 자동 저장 멈춤
  let applying = false;

  const box = document.getElementById('link-box');
  const userBox = document.getElementById('user-box');

  const fromHash = () => { const m = location.hash.match(/k=([A-Za-z0-9_-]{20,100})/); return m ? m[1] : null; };
  const linkOf = (k) => `${location.origin}/#k=${k}`;
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} };
  function newKey() {
    const a = new Uint8Array(18);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function api(method, opts = {}) {
    const headers = { 'x-key': key, 'x-base': version };
    if (opts.force) headers['x-force'] = '1';
    if (opts.body) headers['Content-Type'] = 'application/json';
    const r = await fetch(API + (opts.meta ? '?meta=1' : ''), {
      method, headers, cache: 'no-store', body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  }

  function setStatus(s, extra) {
    const el = document.getElementById('sync-status');
    if (!el) return;
    el.className = 'sync ' + s;
    el.textContent = {
      loading: '불러오는 중…', saving: '저장 중…', saved: '☁️ 저장됨 (다른 컴퓨터에서도 보여요)',
      updated: '☁️ 다른 컴퓨터에서 바꾼 내용 반영됨', conflict: '⚠️ 다른 컴퓨터에서 바뀐 내용이 있어요',
      error: '⚠️ 저장 실패' + (extra ? ` (${extra})` : ''),
    }[s] || '';
  }

  function showSideBox() {
    userBox.hidden = false;
    userBox.querySelector('.who').innerHTML = '🔗 <b>개인 링크</b>로 사용 중';
    const btn = document.getElementById('logout-btn');
    btn.textContent = '내 링크 복사';
    btn.onclick = copyLink;
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(linkOf(key)); toast('개인 링크를 복사했어요. 다른 컴퓨터에서 주소창에 붙여 넣으세요'); }
    catch (e) { showTab('backup'); toast('아래 링크를 직접 복사해 주세요'); }
  }

  // 마지막으로 본 버전 번호를 기억 → 다음에 열 때 '그 다음 번호가 있나'만 확인하면 돼서 저장소 사용이 줄어요
  const VER_LS = 'foodeats-link-ver';
  function setVersion(v) { version = v || ''; lsSet(VER_LS, key && version ? key + '|' + version : null); }
  function savedVersion() { const s = lsGet(VER_LS) || ''; const i = s.lastIndexOf('|'); return i > 0 && s.slice(0, i) === key ? s.slice(i + 1) : ''; }

  function applyRemote(data) {
    applying = true;
    state = migrate(Object.assign(defaultState(), data.state || {}));
    setVersion(data.version);
    lsSet(STORE_KEY, JSON.stringify(state));
    applying = false;
    refresh();
  }

  async function connect() {
    lsSet(KEY_LS, key);
    if (fromHash() !== key) history.replaceState(null, '', '#k=' + key);
    showSideBox();
    setStatus('loading');
    version = savedVersion(); // 서버가 최신 번호를 빨리 찾도록 알려 주는 힌트
    try {
      const r = await api('GET');
      if (r.status === 200) { applyRemote(r.data); setStatus('saved'); }
      else if (r.status === 404) { setVersion(''); await flush(); toast('개인 링크를 만들고 지금 데이터를 올렸어요'); }
      else { setStatus('error', r.data?.error || r.status); }
    } catch (e) { setStatus('error', '인터넷 연결 확인'); }
    window.cloudSave = queue;
    renderLinkCard();
  }

  // 저장 묶음: 고친 뒤 4초 동안 더 안 고치면 저장, 그리고 저장은 최소 15초 간격
  // (무료 저장소의 저장 횟수를 아끼려고. 고친 내용은 그 사이에도 이 컴퓨터에 바로 저장돼 있어요)
  const QUIET = 4000, MIN_GAP = 15000;
  let lastPut = 0;
  function queue() {
    if (applying || blocked || !key) return;
    clearTimeout(timer);
    setStatus('saving');
    const wait = Math.max(QUIET, lastPut + MIN_GAP - Date.now());
    timer = setTimeout(flush, wait);
  }
  async function flush(force) {
    clearTimeout(timer);
    timer = null;
    if (busy) { timer = setTimeout(flush, 500); return; }
    busy = true;
    lastPut = Date.now();
    try {
      const r = await api('PUT', { body: state, force });
      if (r.status === 200) { setVersion(r.data.version); blocked = false; setStatus('saved'); hideConflict(); }
      else if (r.status === 409) { blocked = true; setStatus('conflict'); showConflict(); }
      else setStatus('error', r.data?.error || r.status);
    } catch (e) { setStatus('error', '인터넷 연결 확인'); }
    busy = false;
  }
  window.addEventListener('beforeunload', (e) => { if (timer || busy) { e.preventDefault(); e.returnValue = ''; } });
  // 다른 창으로 넘어가거나 창을 내리면 기다리지 말고 바로 저장
  document.addEventListener('visibilitychange', () => { if (document.hidden && timer && !busy) flush(); });

  // 이 창으로 돌아올 때 다른 컴퓨터에서 바뀐 게 있으면 불러오기 (30초에 한 번까지만 확인)
  let lastCheck = 0;
  async function checkRemote() {
    if (!key || timer || busy || blocked) return;
    if (Date.now() - lastCheck < 30000) return;
    lastCheck = Date.now();
    try {
      const r = await api('GET', { meta: true });
      if (r.status === 200 && r.data.version !== version) {
        const full = await api('GET');
        if (full.status === 200 && !timer && !busy) { applyRemote(full.data); setStatus('updated'); }
      }
    } catch (e) {}
  }
  window.addEventListener('focus', checkRemote);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkRemote(); });

  // 충돌 안내 (두 컴퓨터에서 동시에 고친 경우)
  let conflictEl = null;
  function showConflict() {
    if (conflictEl) return;
    conflictEl = document.createElement('div');
    conflictEl.className = 'conflict-bar';
    conflictEl.innerHTML = `<b>다른 컴퓨터에서 더 최근에 저장한 내용이 있어요.</b> 지금 화면의 변경은 아직 저장되지 않았어요.
      <span class="inline"><button class="btn sm" data-c="load">최신 내용 불러오기</button>
      <button class="btn ghost sm" data-c="mine">지금 화면 내용으로 덮어쓰기</button></span>`;
    conflictEl.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-c]');
      if (!b) return;
      if (b.dataset.c === 'load') { blocked = false; const r = await api('GET'); if (r.status === 200) { applyRemote(r.data); setStatus('saved'); } hideConflict(); }
      else { await flush(true); }
    });
    document.body.appendChild(conflictEl);
  }
  function hideConflict() { conflictEl?.remove(); conflictEl = null; }

  // 백업·링크 화면의 카드
  function renderLinkCard() {
    if (!box) return;
    if (!key) {
      box.innerHTML = `
        <h2>🔗 다른 컴퓨터에서도 쓰기 (개인 링크)</h2>
        <p class="hint">버튼을 누르면 <b>나만의 개인 링크</b>가 생기고, 지금 이 컴퓨터의 데이터가 안전한 저장소에 올라가요.
          그 링크를 다른 컴퓨터에서 열면 같은 데이터로 이어서 쓸 수 있고, 고치면 자동으로 저장돼요.</p>
        <button class="btn" id="make-link">개인 링크 만들기</button>`;
      document.getElementById('make-link').onclick = () => { key = newKey(); version = ''; connect(); };
      return;
    }
    box.innerHTML = `
      <h2>🔗 내 개인 링크</h2>
      <p class="hint">이 링크를 <b>즐겨찾기</b>하거나 다른 컴퓨터 주소창에 붙여 넣으면 같은 데이터가 열려요. 고치면 자동 저장돼요.</p>
      <div class="inline"><input type="text" id="my-link" readonly value="${esc(linkOf(key))}" />
        <button class="btn" id="copy-link">복사</button></div>
      <p class="alert warn" style="margin-top:12px">⚠️ 이 링크를 아는 사람은 누구나 데이터를 볼 수 있어요. <b>다른 사람에게 보내지 마세요.</b></p>
      <button class="link sm" id="forget-link">이 컴퓨터에서 링크 연결 끊기</button>`;
    document.getElementById('copy-link').onclick = copyLink;
    document.getElementById('my-link').onclick = (e) => e.target.select();
    document.getElementById('forget-link').onclick = (e) => {
      if (!e.target.dataset.sure) { e.target.dataset.sure = '1'; e.target.textContent = '한 번 더 누르면 이 컴퓨터에서만 연결이 끊겨요 (저장된 데이터는 그대로)'; return; }
      lsSet(KEY_LS, null); key = null; version = ''; window.cloudSave = null;
      history.replaceState(null, '', location.pathname);
      userBox.hidden = true; renderLinkCard(); toast('이 컴퓨터에서 연결을 끊었어요. 링크를 다시 열면 이어서 쓸 수 있어요');
    };
  }

  // 큰 자료(날짜별 발주서 등)는 본 데이터와 따로 저장 — 열쇠 뒤에 이름을 붙인 별도 칸
  window.extraStore = {
    available: () => !!key,
    async put(name, data) {
      const r = await fetch(API, {
        method: 'PUT', cache: 'no-store', body: JSON.stringify(data),
        headers: { 'x-key': `${key}_${name}`, 'x-base': '', 'x-force': '1', 'x-nohist': '1', 'Content-Type': 'application/json' },
      });
      if (!r.ok) throw new Error('저장 실패 (' + r.status + ')');
    },
    async get(name) {
      const r = await fetch(API, { headers: { 'x-key': `${key}_${name}`, 'x-extra': '1' }, cache: 'no-store' });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('불러오기 실패 (' + r.status + ')');
      return (await r.json()).state;
    },
  };

  window.addEventListener('hashchange', () => { const k = fromHash(); if (k && k !== key) { key = k; version = ''; connect(); } });

  // 시작
  key = fromHash() || lsGet(KEY_LS);
  if (key) connect(); else renderLinkCard();
})();
