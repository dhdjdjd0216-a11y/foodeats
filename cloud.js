'use strict';
/* =========================================================
   로그인 · 회원 승인 · 회사 공용 저장소 (Supabase)
   - config.js 에 연결 정보가 없으면: 예전처럼 이 컴퓨터에만 저장 (로그인 없음)
   - 있으면: 로그인 → 관리자 승인된 회원만 사용 → 모든 변경이 회사 저장소에 자동 저장
   ========================================================= */
(function () {
  const cfg = window.FOODEATS_CLOUD || {};
  const authEl = document.getElementById('auth');
  const authBody = document.getElementById('auth-body');

  if (!cfg.url || !cfg.anonKey || !window.supabase) {
    // 로컬 모드
    document.body.classList.remove('locked');
    authEl.hidden = true;
    window.cloudSave = null;
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey);
  let me = null;          // 로그인한 사용자
  let member = null;      // members 줄 (role, approved)
  const synced = new Map(); // 회사 저장소에 있는 값 (key → JSON 문자열)
  let timer = null;
  let applying = false;   // 저장소에서 받은 값을 넣는 중 (이때는 다시 저장 안 함)
  let channel = null;

  /* ---------- 화면 잠금 / 로그인 화면 ---------- */
  const lock = () => { document.body.classList.add('locked'); authEl.hidden = false; };
  const unlock = () => { document.body.classList.remove('locked'); authEl.hidden = true; };
  const msg = (text, bad) => `<p class="auth-msg ${bad ? 'bad' : ''}">${esc(text)}</p>`;

  function showLogin(note, bad) {
    lock();
    authBody.innerHTML = `
      <h2>로그인</h2>
      ${note ? msg(note, bad) : ''}
      <form id="login-form" class="auth-form">
        <label>이메일<input type="email" name="email" autocomplete="username" required /></label>
        <label>비밀번호<input type="password" name="password" autocomplete="current-password" required /></label>
        <button class="btn" type="submit">로그인</button>
      </form>
      <p class="auth-switch">처음이신가요? <button class="link" data-auth="signup">회원가입</button></p>`;
  }
  function showSignup(note, bad) {
    lock();
    authBody.innerHTML = `
      <h2>회원가입</h2>
      <p class="hint small">가입 후 <b>관리자가 승인</b>하면 이용할 수 있어요.</p>
      ${note ? msg(note, bad) : ''}
      <form id="signup-form" class="auth-form">
        <label>이름<input type="text" name="name" autocomplete="name" required /></label>
        <label>이메일<input type="email" name="email" autocomplete="username" required /></label>
        <label>비밀번호 <small>(6자 이상)</small><input type="password" name="password" autocomplete="new-password" minlength="6" required /></label>
        <button class="btn" type="submit">가입 신청</button>
      </form>
      <p class="auth-switch">이미 계정이 있나요? <button class="link" data-auth="login">로그인</button></p>`;
  }
  function showPending() {
    lock();
    authBody.innerHTML = `
      <h2>승인 대기 중</h2>
      ${msg('가입 신청이 접수됐어요. 관리자가 승인하면 바로 이용할 수 있어요.')}
      <p class="hint small">${esc(me?.email || '')}</p>
      <div class="auth-actions">
        <button class="btn" data-auth="recheck">승인됐는지 다시 확인</button>
        <button class="btn ghost" data-auth="logout">로그아웃</button>
      </div>`;
  }
  function showLoading(text) {
    lock();
    authBody.innerHTML = `<p class="auth-msg">${esc(text || '불러오는 중…')}</p>`;
  }

  authBody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-auth]');
    if (!b) return;
    const a = b.dataset.auth;
    if (a === 'signup') showSignup();
    if (a === 'login') showLogin();
    if (a === 'logout') logout();
    if (a === 'recheck') enter(me);
  });
  authBody.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      if (e.target.id === 'login-form') {
        const { data, error } = await sb.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') });
        if (error) throw error;
        await enter(data.user);
      } else {
        const { data, error } = await sb.auth.signUp({
          email: f.get('email'), password: f.get('password'),
          options: { data: { name: String(f.get('name') || '').trim() } },
        });
        if (error) throw error;
        if (!data.session) { showLogin('가입 신청됐어요. 메일함에서 인증 메일의 링크를 누른 뒤 로그인해 주세요.'); return; }
        await enter(data.user);
      }
    } catch (err) {
      const t = String(err.message || err);
      const ko = /invalid login/i.test(t) ? '이메일 또는 비밀번호가 맞지 않아요.'
        : /already registered/i.test(t) ? '이미 가입된 이메일이에요. 로그인해 주세요.'
        : /password/i.test(t) ? '비밀번호는 6자 이상으로 해 주세요.'
        : /email not confirmed/i.test(t) ? '메일 인증이 아직 안 됐어요. 메일함을 확인해 주세요.'
        : t;
      (e.target.id === 'login-form' ? showLogin : showSignup)(ko, true);
    } finally { btn.disabled = false; }
  });

  /* ---------- 로그인 후 ---------- */
  async function enter(user) {
    if (!user) return showLogin();
    me = user;
    showLoading('회원 정보를 확인하는 중…');
    const { data, error } = await sb.from('members').select('*').eq('user_id', user.id).maybeSingle();
    if (error) return showLogin('회원 정보를 불러오지 못했어요: ' + error.message, true);
    member = data;
    if (!member || !member.approved) return showPending();
    showLoading('회사 데이터를 불러오는 중…');
    try { await pull(); } catch (err) { return showLogin('데이터를 불러오지 못했어요: ' + err.message, true); }
    subscribe();
    unlock();
    renderUserBox();
    document.querySelectorAll('.admin-only').forEach((el) => { el.hidden = member.role !== 'admin'; });
    refresh();
  }

  async function logout() {
    clearTimeout(timer);
    if (timer) await flush();
    if (channel) { sb.removeChannel(channel); channel = null; }
    await sb.auth.signOut();
    me = null; member = null; synced.clear();
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
    state = defaultState();
    showLogin('로그아웃했어요.');
  }

  /* ---------- 회사 저장소와 주고받기 ----------
     데이터를 조각으로 나눠 저장해서, 여러 명이 동시에 다른 곳을 고쳐도 서로 덮어쓰지 않게 */
  function chunks(s) {
    const m = new Map();
    m.set('meta', { feeRate: s.feeRate, autoDownload: s.autoDownload, ledgerCfg: s.ledgerCfg || null, productOrder: s.productOrder || [], orderLog: s.orderLog || {} });
    m.set('suppliers', s.suppliers || []);
    m.set('products', s.products || {});
    m.set('marginSheet', s.marginSheet || null);
    for (const [d, v] of Object.entries(s.days || {})) m.set('day:' + d, v);
    return m;
  }
  function applyChunk(key, value) {
    if (key === 'meta') Object.assign(state, value || {});
    else if (key === 'suppliers') state.suppliers = value || [];
    else if (key === 'products') state.products = value || {};
    else if (key === 'marginSheet') state.marginSheet = value || undefined;
    else if (key.startsWith('day:')) {
      const d = key.slice(4);
      if (value) state.days[d] = value; else delete state.days[d];
    }
  }
  const cacheLocal = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} };

  async function pull() {
    const { data, error } = await sb.from('kv').select('key,value');
    if (error) throw error;
    synced.clear();
    if (!data.length) {
      // 회사 저장소가 비어 있음 → 이 컴퓨터에 있던 데이터를 처음으로 올림
      if (Object.keys(state.products || {}).length || Object.keys(state.days || {}).length) {
        await flush();
        toast('이 컴퓨터에 있던 데이터를 회사 저장소에 올렸어요');
      }
      return;
    }
    applying = true;
    state = defaultState();
    data.forEach((r) => { applyChunk(r.key, r.value); synced.set(r.key, JSON.stringify(r.value ?? null)); });
    state = migrate(state);
    cacheLocal();
    applying = false;
  }

  window.cloudSave = function () {
    if (applying || !member?.approved) return;
    clearTimeout(timer);
    setStatus('saving');
    timer = setTimeout(flush, 700);
  };

  async function flush() {
    timer = null;
    if (!me || !member?.approved) return;
    const now = chunks(state);
    const ups = [], dels = [];
    for (const [k, v] of now) {
      const j = JSON.stringify(v ?? null);
      if (synced.get(k) !== j) ups.push({ key: k, value: v ?? null, updated_at: new Date().toISOString(), updated_by: me.id });
    }
    for (const k of synced.keys()) if (!now.has(k)) dels.push(k);
    if (!ups.length && !dels.length) { setStatus('saved'); return; }
    try {
      if (ups.length) {
        const { error } = await sb.from('kv').upsert(ups);
        if (error) throw error;
        ups.forEach((u) => synced.set(u.key, JSON.stringify(u.value)));
      }
      if (dels.length) {
        const { error } = await sb.from('kv').delete().in('key', dels);
        if (error) throw error;
        dels.forEach((k) => synced.delete(k));
      }
      setStatus('saved');
    } catch (err) {
      setStatus('error');
      toast('회사 저장소에 저장하지 못했어요: ' + err.message, true);
    }
  }
  window.addEventListener('beforeunload', (e) => {
    if (timer) { flush(); e.preventDefault(); e.returnValue = ''; }
  });

  // 다른 컴퓨터에서 바꾼 내용 바로 반영
  let refreshLater = false;
  function softRefresh() {
    const a = document.activeElement;
    if (a && a.closest('.content') && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) { refreshLater = true; return; }
    refresh();
  }
  document.addEventListener('focusout', () => { if (refreshLater) setTimeout(() => { if (refreshLater && !document.activeElement?.closest('.content input, .content select')) { refreshLater = false; refresh(); } }, 50); });

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('kv-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kv' }, (p) => {
        const key = p.new?.key || p.old?.key;
        if (!key) return;
        if (p.eventType !== 'DELETE' && p.new?.updated_by === me?.id) return; // 내가 바꾼 것
        applying = true;
        if (p.eventType === 'DELETE') { applyChunk(key, null); synced.delete(key); }
        else { applyChunk(key, p.new.value); synced.set(key, JSON.stringify(p.new.value ?? null)); }
        cacheLocal();
        applying = false;
        softRefresh();
        setStatus('synced');
      })
      .subscribe();
  }

  /* ---------- 사이드바 사용자 표시 ---------- */
  function setStatus(s) {
    const el = document.getElementById('sync-status');
    if (!el) return;
    el.className = 'sync ' + s;
    el.textContent = { saving: '저장 중…', saved: '☁️ 회사 저장소에 저장됨', synced: '☁️ 다른 컴퓨터 변경 반영됨', error: '⚠️ 저장 실패 (인터넷 확인)' }[s] || '';
  }
  function renderUserBox() {
    const el = document.getElementById('user-box');
    el.hidden = false;
    el.querySelector('.who').innerHTML = `👤 <b>${esc(member.name || me.email)}</b>${member.role === 'admin' ? ' <span class="pill">관리자</span>' : ''}`;
    setStatus('saved');
  }
  document.getElementById('logout-btn').addEventListener('click', logout);

  /* ---------- 회원 관리 (관리자만) ---------- */
  window.renderMembers = async function () {
    const box = document.getElementById('members-list');
    if (member?.role !== 'admin') { box.innerHTML = '<p class="empty-msg">관리자만 볼 수 있어요.</p>'; return; }
    box.innerHTML = '<p class="empty-msg">불러오는 중…</p>';
    const { data, error } = await sb.from('members').select('*').order('created_at');
    if (error) { box.innerHTML = `<div class="alert bad">${esc(error.message)}</div>`; return; }
    const waiting = data.filter((m) => !m.approved).length;
    box.innerHTML = `
      ${waiting ? `<div class="alert warn">승인을 기다리는 회원이 <b>${waiting}명</b> 있어요.</div>` : ''}
      <div class="table-wrap"><table class="data">
        <thead><tr><th>이름</th><th>이메일</th><th>가입일</th><th>상태</th><th>권한</th><th></th></tr></thead>
        <tbody>${data.map((m) => {
          const self = m.user_id === me.id;
          return `<tr data-uid="${esc(m.user_id)}" class="${m.approved ? '' : 'pending-row'}">
            <td><b>${esc(m.name || '-')}</b>${self ? ' <span class="muted-txt">(나)</span>' : ''}</td>
            <td>${esc(m.email || '')}</td>
            <td class="muted-txt">${esc(String(m.created_at).slice(0, 10))}</td>
            <td>${m.approved ? '<span class="tag ok">승인됨</span>' : '<span class="tag">승인 대기</span>'}</td>
            <td>${m.role === 'admin' ? '관리자' : '직원'}</td>
            <td class="nowrap">${self ? '' : `
              ${m.approved ? '<button class="btn ghost sm" data-m="revoke">승인 취소</button>' : '<button class="btn sm" data-m="approve">승인</button>'}
              ${m.approved ? (m.role === 'admin' ? '<button class="btn ghost sm" data-m="member">직원으로</button>' : '<button class="btn ghost sm" data-m="admin">관리자로</button>') : ''}
              <button class="btn ghost sm danger" data-m="delete">삭제</button>`}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
  };
  document.getElementById('members-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const uid = b.closest('tr').dataset.uid;
    const act = b.dataset.m;
    if (act === 'delete' && !b.classList.contains('confirm')) { b.classList.add('confirm'); b.textContent = '정말 삭제?'; return; }
    const patch = { approve: { approved: true }, revoke: { approved: false, role: 'member' }, admin: { role: 'admin' }, member: { role: 'member' } }[act];
    const q = act === 'delete' ? sb.from('members').delete().eq('user_id', uid) : sb.from('members').update(patch).eq('user_id', uid);
    const { error } = await q;
    if (error) toast(error.message, true);
    else toast({ approve: '승인했어요', revoke: '승인을 취소했어요', admin: '관리자로 바꿨어요', member: '직원으로 바꿨어요', delete: '회원 목록에서 지웠어요' }[act]);
    window.renderMembers();
  });

  /* ---------- 시작 ---------- */
  lock();
  showLoading('로그인 확인 중…');
  sb.auth.getSession().then(({ data }) => {
    if (data.session) enter(data.session.user); else showLogin();
  });
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && me) { me = null; showLogin(); } });
})();
