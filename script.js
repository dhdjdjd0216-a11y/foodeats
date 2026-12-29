'use strict';
/* =========================================================
   푸드이츠 쿠팡 업무도구
   - 모든 데이터는 이 브라우저(localStorage)에만 저장됩니다.
   - 엑셀은 브라우저 안에서만 읽고, 서버로 보내지 않습니다.
   ========================================================= */

const STORE_KEY = 'foodeats-coupang-tool-v1';
const DEFAULT_SUPPLIER_COUNT = 10;

/* ---------- 작은 도우미 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0; };
const won = (n) => Math.round(n).toLocaleString('ko-KR') + '원';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
const today8 = () => ymd(new Date()).replace(/-/g, '');
const byKo = (a, b) => String(a).localeCompare(String(b), 'ko');
const hasVal = (v) => v !== null && v !== undefined && v !== '';

let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, bad ? 5000 : 2400);
}

/* ---------- 저장 ---------- */
function defaultSuppliers() {
  return Array.from({ length: DEFAULT_SUPPLIER_COUNT }, (_, i) => ({ id: 's' + (i + 1), name: '발주처 ' + (i + 1) }));
}
const VAT = 1.1; // 광고비는 부가세 별도로 입력 → 계산할 때 10% 더함
function defaultState() { return { feeRate: 12, autoDownload: true, suppliers: defaultSuppliers(), products: {}, days: {} }; }
function newSupplierId(s) {
  let i = s.suppliers.length + 1;
  while (s.suppliers.some((x) => x.id === 's' + i)) i++;
  return 's' + i;
}
// 예전 버전(발주처를 글자로 저장)에서 넘어온 데이터를 새 방식으로 바꿔줌
function migrate(s) {
  if (!Array.isArray(s.suppliers) || !s.suppliers.length) s.suppliers = defaultSuppliers();
  if (s.feeRate === 10.8) s.feeRate = 12; // 예전 임시값 → 쿠팡 수수료 12%
  for (const p of Object.values(s.products || {})) {
    if (p.sid !== undefined) continue;
    const nm = String(p.supplier || '').trim();
    p.sid = '';
    if (nm) {
      let sp = s.suppliers.find((x) => x.name === nm);
      if (!sp) {
        sp = s.suppliers.find((x) => /^발주처 \d+$/.test(x.name) && !Object.values(s.products).some((q) => q.sid === x.id));
        if (sp) sp.name = nm;
        else { sp = { id: newSupplierId(s), name: nm }; s.suppliers.push(sp); }
      }
      p.sid = sp.id;
    }
    delete p.supplier;
  }
  freezeOldDays(s);
  return s;
}

/* ---------- 날짜별 금액 ----------
   상품마다 p.rates = [{ from, to, price?, cost?, profit? }]
   - to 가 없으면 'from 날짜부터 계속', 있으면 '행사 기간(from~to)만'
   - 그 날짜의 금액 = 행사 금액(나중에 저장한 것 우선) → 그 날짜까지의 마지막 '부터 계속' 금액 → 처음 금액(p.price 등) */
const RATE_F = ['price', 'cost', 'profit'];
const emptyRate = (f, v) => (f === 'cost' || f === 'price' ? !(Number(v) > 0) : !hasVal(v));
function rateOf(p, d, openOnly) {
  const rs = p?.rates || [];
  const out = {};
  for (const f of RATE_F) {
    const ev = openOnly ? [] : rs.filter((r) => r.to && r.from <= d && d <= r.to && f in r);
    if (ev.length) { out[f] = ev[ev.length - 1][f]; continue; }
    const open = rs.filter((r) => !r.to && f in r).sort((a, b) => (a.from < b.from ? -1 : 1));
    const cur = open.filter((r) => r.from <= d).pop();
    if (cur) out[f] = cur[f];
    else out[f] = emptyRate(f, p?.[f]) && open.length ? open[0][f] : p?.[f]; // 처음 금액이 없으면 가장 먼저 넣은 금액
  }
  return out;
}
const rateAt = (k, d, openOnly) => rateOf(state.products[k], d, openOnly);

// 예전 방식 기록(금액 없이 수량·매출만 있음)에 지금 금액을 적어서 고정 → 이후 상품 설정을 바꿔도 안 바뀜
function freezeOldDays(s) {
  for (const [d, day] of Object.entries(s.days || {})) {
    for (const [k, v] of Object.entries(day?.items || {})) {
      if (!v || v.snap) continue;
      const r = rateOf(s.products?.[k], d);
      if (!(Number(r.cost) > 0) && !hasVal(r.profit)) continue; // 아직 금액을 한 번도 안 넣은 옵션은 넣을 때까지 기다림
      const unit = v.qty ? v.revenue / v.qty : 0;
      day.items[k] = {
        snap: true, qty: v.qty, coupang: Math.round(unit),
        price: Number(r.price) > 0 ? Number(r.price) : unit, cost: Number(r.cost) || 0, profit: hasVal(r.profit) ? Number(r.profit) : null,
      };
    }
  }
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && typeof s === 'object') return migrate(Object.assign(defaultState(), s));
  } catch (e) { /* 저장소를 못 쓰는 환경 */ }
  return defaultState();
}
function save() {
  if (window.cloudSave) window.cloudSave(); // 로그인 모드: 회사 저장소에도 자동 저장
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); return true; }
  catch (e) {
    if (window.cloudSave) return true; // 회사 저장소에 저장되면 괜찮음
    toast('저장에 실패했어요. 시크릿 창이면 일반 창에서 열어 주세요.', true); return false;
  }
}
let state = load();

const supName = (sid) => state.suppliers.find((s) => s.id === sid)?.name || '';
const sidOf = (key) => {
  const sid = state.products[key]?.sid || '';
  return state.suppliers.some((s) => s.id === sid) ? sid : '';
};

/* ---------- 좌측 메뉴 ---------- */
const TABS = ['orders', 'suppliers', 'invoice', 'sales', 'ledger', 'settle', 'settings', 'backup', 'members'];
let currentTab = 'orders';
function showTab(name) {
  if (!TABS.includes(name)) name = 'orders';
  freezeOldDays(state); // 금액을 처음 넣은 옵션의 지난 기록도 여기서 고정
  currentTab = name;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  picked = null;
  hideDock();
  refresh();
  try { localStorage.setItem(STORE_KEY + '-tab', name); } catch (e) {}
}
function refresh() {
  if (currentTab === 'orders') { renderOrders(); renderOrderLog(); if (typeof renderFolderRow === 'function') renderFolderRow(); }
  if (currentTab === 'suppliers') renderSupplierPage();
  if (currentTab === 'sales') renderSales();
  if (currentTab === 'ledger') renderLedger();
  if (currentTab === 'invoice' && window.renderInvoice) window.renderInvoice();
  if (currentTab === 'settle' && window.renderSettle) window.renderSettle();
  if (currentTab === 'members' && window.renderMembers) window.renderMembers();
  if (currentTab === 'settings') renderSettings();
}
document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) showTab(g.dataset.goto);
});

/* ---------- 파일 넣기 (클릭 / 끌어다 놓기) ---------- */
function setupDrop(labelId, inputId, handler) {
  const label = $('#' + labelId), input = $('#' + inputId);
  input.addEventListener('change', () => { if (input.files[0]) handler(input.files[0]); input.value = ''; });
  const isFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  ['dragenter', 'dragover'].forEach((ev) => label.addEventListener(ev, (e) => { if (!isFile(e)) return; e.preventDefault(); label.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => label.addEventListener(ev, (e) => { e.preventDefault(); label.classList.remove('over'); }));
  label.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handler(f); });
}
// 파일을 엉뚱한 곳에 놓았을 때 브라우저가 파일을 열어버리지 않게
window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
window.addEventListener('drop', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });

/* ---------- 쿠팡 엑셀 읽기 ----------
   칸 이름으로 찾기 때문에 칸 순서가 바뀌어도 괜찮아요.
   이름이 다르면 아래 목록에 추가하면 됩니다. */
const FIELDS = [
  ['optionId', ['옵션ID', '옵션 ID', '노출옵션ID']],
  ['orderNo', ['주문번호']],
  ['product', ['등록상품명', '상품명']],
  ['option', ['등록옵션명', '옵션명']],
  ['exposed', ['노출상품명(옵션명)', '노출상품명']],
  ['qty', ['구매수(수량)', '구매수', '수량', '주문수량']],
  ['price', ['옵션판매가(판매단가)', '판매단가', '옵션판매가', '판매가']],
  ['paid', ['결제액', '결제금액']],
  ['phone', ['수취인전화번호', '수취인연락처', '수취인휴대폰번호']],
  ['addr', ['수취인 주소', '수취인주소', '주소', '배송지']],
  ['zip', ['우편번호']],
  ['name', ['수취인이름', '수취인명', '수취인']],
  ['memo', ['배송메세지', '배송메시지', '배송요청사항']],
  ['orderDate', ['주문일', '주문일시']],
];
const ALL_ALIASES = new Set(FIELDS.flatMap((f) => f[1].map(norm)));

async function parseFile(file) {
  if (typeof XLSX === 'undefined') throw new Error('엑셀 기능을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.');
  let aoa, ws0, sheet0;
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    sheet0 = wb.SheetNames[0];
    ws0 = wb.Sheets[sheet0];
    aoa = XLSX.utils.sheet_to_json(ws0, { header: 1, defval: '', raw: false });
  } catch (e) {
    throw new Error('엑셀 파일을 열 수 없어요. 비밀번호가 걸려 있거나 손상된 파일일 수 있어요.');
  }

  // 제목줄 찾기 (맨 위가 아닐 수도 있어서 위쪽 20줄을 살펴봄)
  let hi = -1, best = 0;
  for (let i = 0; i < Math.min(20, aoa.length); i++) {
    const sc = aoa[i].filter((c) => ALL_ALIASES.has(norm(c))).length;
    if (sc > best) { best = sc; hi = i; }
  }
  if (hi < 0 || best < 2) throw new Error('엑셀에서 제목줄(상품명, 수량 등)을 찾지 못했어요. 쿠팡 상품준비중 엑셀이 맞는지 확인해 주세요.');

  const nh = aoa[hi].map(norm);
  const col = {}, used = new Set();
  for (const [f, aliases] of FIELDS) {
    let idx = -1;
    for (const a of aliases) { const i = nh.indexOf(norm(a)); if (i >= 0 && !used.has(i)) { idx = i; break; } }
    if (idx < 0) {
      for (const a of aliases) {
        const na = norm(a);
        const i = nh.findIndex((h, j) => !used.has(j) && h && h.includes(na));
        if (i >= 0) { idx = i; break; }
      }
    }
    if (idx >= 0) { col[f] = idx; used.add(idx); }
  }
  if (col.qty === undefined) throw new Error('수량 칸(구매수)을 찾지 못했어요.');
  if (col.product === undefined && col.exposed === undefined) throw new Error('상품명 칸을 찾지 못했어요.');

  const get = (r, f) => (col[f] === undefined ? '' : String(r[col[f]] ?? '').trim());
  const items = [];
  for (const r of aoa.slice(hi + 1)) {
    if (!r.some((c) => String(c).trim())) continue;
    const product = get(r, 'product') || get(r, 'exposed');
    let option = get(r, 'option');
    if (!option && col.product !== undefined) option = get(r, 'exposed');
    if (!product && !option) continue;
    const qty = num(get(r, 'qty'));
    if (qty <= 0) continue;
    const optionId = get(r, 'optionId');
    const price = num(get(r, 'price'));
    const revenue = price > 0 ? price * qty : num(get(r, 'paid'));
    items.push({
      key: optionId ? 'id:' + optionId : 'nm:' + product + '|' + option,
      product, option, optionId, qty, revenue,
      orderNo: get(r, 'orderNo'), name: get(r, 'name'), phone: get(r, 'phone'),
      zip: get(r, 'zip'), addr: get(r, 'addr'), memo: get(r, 'memo'), orderDate: get(r, 'orderDate'),
      row: r, // 올린 엑셀의 줄 그대로 (양식 없는 발주처는 이 줄을 그대로 씀)
    });
  }
  if (!items.length) throw new Error('엑셀에 주문 줄이 없어요.');
  const header = aoa[hi].map((h) => String(h));
  return {
    items,
    fileName: file.name,
    original: {
      sheetName: sheet0,
      top: aoa.slice(0, hi),
      header,
      merges: (ws0['!merges'] || []).filter((m) => m.e.r < hi),
      cols: ws0['!cols'] || null,
    },
  };
}

function registerProducts(items) {
  let added = 0;
  for (const it of items) {
    if (!state.products[it.key]) {
      state.products[it.key] = { name: it.product, option: it.option, optionId: it.optionId, sid: '', cost: 0, price: null, profit: null };
      added++;
    }
    // 쿠팡 엑셀의 최근 판매단가 기억 (마진 계산기 매칭 때 같은 상품 여러 줄 중 고르는 데 씀)
    if (it.qty > 0 && it.revenue > 0) state.products[it.key].lastPrice = Math.round(it.revenue / it.qty);
  }
  // 마지막으로 올린 엑셀의 상품 순서 기억 (상품·원가 설정 화면을 이 순서로 보여줌)
  state.productOrder = [...new Set(items.map((it) => it.key))];
  save();
  return added;
}

// 엑셀 순서: 마지막으로 올린 엑셀에 나온 순서 → 그 뒤에는 처음 들어온 순서
function excelOrder(keys) {
  const all = Object.keys(state.products);
  let order = state.productOrder || [];
  if (!order.length) { // 예전 데이터: 가장 최근 날짜에 올린 판매 엑셀 순서
    const last = Object.keys(state.days || {}).filter((d) => state.days[d]?.items).sort().pop();
    order = last ? Object.keys(state.days[last].items) : [];
  }
  const rank = new Map();
  order.forEach((k, i) => rank.set(k, i));
  const base = order.length;
  all.forEach((k, i) => { if (!rank.has(k)) rank.set(k, base + i); });
  return [...keys].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9));
}

/* =========================================================
   발주처 끌어다 놓기 보드 (발주서 나누기 / 발주처 지정 화면에서 같이 씀)
   ========================================================= */
let picked = null; // 클릭으로 고른 옵션들 (끌기 대신)

function chipsHtml(keys, qtyMap) {
  if (!keys.length) return '<div class="drop-hint">여기로 끌어다 놓기</div>';
  const groups = new Map();
  for (const k of keys) {
    const p = state.products[k];
    if (!p) continue;
    if (!groups.has(p.name)) groups.set(p.name, []);
    groups.get(p.name).push(k);
  }
  return [...groups.entries()].sort((a, b) => byKo(a[0], b[0])).map(([name, ks]) => {
    ks.sort((a, b) => byKo(state.products[a].option, state.products[b].option));
    const total = qtyMap ? ks.reduce((s, k) => s + (qtyMap[k] || 0), 0) : 0;
    return `<div class="pgroup">
      <div class="pname" draggable="true" data-keys="${esc(JSON.stringify(ks))}" title="상품 전체 옮기기">
        <span>${esc(name)}</span><small>${qtyMap ? total + '개' : ks.length + '옵션'}</small></div>
      ${ks.map((k) => `<div class="chip" draggable="true" data-keys="${esc(JSON.stringify([k]))}">
        <span>${esc(state.products[k].option || '(옵션 없음)')}</span>${qtyMap ? `<b>${qtyMap[k] || 0}개</b>` : ''}</div>`).join('')}
    </div>`;
  }).join('');
}

function boardHtml(keys, qtyMap) {
  const cols = { '': [] };
  state.suppliers.forEach((s) => { cols[s.id] = []; });
  keys.forEach((k) => cols[sidOf(k)].push(k));
  const cnt = (ks) => (qtyMap ? ks.reduce((s, k) => s + (qtyMap[k] || 0), 0) + '개' : ks.length + '옵션');
  return `<div class="board">
    <div class="col unassigned" data-sid="">
      <div class="col-head"><b>📋 미지정</b><span class="pill gray">${cnt(cols[''])}</span></div>
      <div class="chips">${cols[''].length ? chipsHtml(cols[''], qtyMap) : '<div class="drop-hint">모든 옵션의 발주처가 정해졌어요 👍</div>'}</div>
    </div>
    <div class="sup-grid">
      ${state.suppliers.map((s) => `<div class="col" data-sid="${esc(s.id)}">
        <div class="col-head">
          <input type="text" class="sup-name" data-sid="${esc(s.id)}" value="${esc(s.name)}" title="눌러서 이름 바꾸기" />
          <span class="pill">${cnt(cols[s.id])}</span>
          ${cols[s.id].length || state.suppliers.length <= 1 ? '' : `<button class="icon-btn sm" data-act="del-sup" data-sid="${esc(s.id)}" title="빈 발주처 칸 지우기">✕</button>`}
        </div>
        ${tplBarHtml(s)}
        <div class="chips">${chipsHtml(cols[s.id], qtyMap)}</div>
      </div>`).join('')}
      <button class="add-sup" data-act="add-sup">+ 발주처 추가</button>
    </div>
  </div>`;
}

function assign(keys, sid) {
  let n = 0;
  for (const k of keys) if (state.products[k] && sidOf(k) !== sid) { state.products[k].sid = sid; n++; }
  picked = null;
  hideDock();
  if (n && save()) toast(`${n}개 옵션 → ${sid ? supName(sid) : '미지정'}`);
  refresh();
}

// 판매·순이익 표에서 옵션을 끄는 동안 화면 아래에 뜨는 발주처 목록 (칸이 멀리 있어도 바로 놓을 수 있게)
const DROP_SEL = '.board .col, .day-group, .dock-item';
function showDock(keys) {
  hideDock();
  const cur = sidOf(keys[0]);
  const dock = document.createElement('div');
  dock.id = 'drop-dock';
  dock.className = 'drop-dock';
  dock.innerHTML = `<div class="dock-title">어느 발주처로 옮길까요? <button class="link sm" data-dock-close>취소</button></div>
    <div class="dock-items">${[{ id: '', name: '📋 미지정 (발주처에서 빼기)' }, ...state.suppliers].map((s) =>
      `<button class="dock-item ${s.id ? '' : 'none'} ${s.id === cur ? 'cur' : ''}" data-sid="${esc(s.id)}">${esc(s.name)}${s.id === cur ? ' <small>지금</small>' : ''}</button>`).join('')}</div>`;
  document.body.appendChild(dock);
}
function hideDock() { document.getElementById('drop-dock')?.remove(); }

function clearPicked() {
  picked = null;
  hideDock();
  document.querySelectorAll('.picked').forEach((x) => x.classList.remove('picked'));
  document.querySelectorAll('.col.target').forEach((x) => x.classList.remove('target'));
}

// 끌기 시작
document.addEventListener('dragstart', (e) => {
  const el = e.target.closest?.('[data-keys]');
  if (!el) return;
  e.dataTransfer.setData('text/plain', el.dataset.keys);
  e.dataTransfer.effectAllowed = 'move';
  el.classList.add('dragging');
  // 끌기가 시작된 뒤에 띄워야 브라우저가 끌기를 취소하지 않음
  if (el.closest('#day-detail')) {
    clearPicked();
    setTimeout(() => { if (document.querySelector('.dragging')) showDock(JSON.parse(el.dataset.keys)); }, 0);
  }
});
document.addEventListener('dragend', () => {
  document.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
  document.querySelectorAll('.col.over, .day-group.over, .dock-item.over').forEach((x) => x.classList.remove('over'));
  hideDock();
});
document.addEventListener('dragover', (e) => {
  const col = e.target.closest?.(DROP_SEL);
  if (!col) {
    document.querySelectorAll('.day-group.over, .dock-item.over').forEach((x) => x.classList.remove('over'));
    return;
  }
  // 엑셀 파일을 발주처 칸에 끌어 놓으면 → 그 발주처의 기본 양식으로
  if ([...(e.dataTransfer?.types || [])].includes('Files')) {
    if (!col.dataset.sid || !col.matches('.col')) return;
    e.preventDefault();
    document.querySelectorAll('.col.file-over').forEach((x) => { if (x !== col) x.classList.remove('file-over'); });
    col.classList.add('file-over');
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.col.over, .day-group.over, .dock-item.over').forEach((x) => { if (x !== col) x.classList.remove('over'); });
  col.classList.add('over');
});
document.addEventListener('dragleave', (e) => {
  const col = e.target.closest?.('.col.file-over');
  if (col && !col.contains(e.relatedTarget)) col.classList.remove('file-over');
});
document.addEventListener('drop', (e) => {
  document.querySelectorAll('.col.file-over').forEach((x) => x.classList.remove('file-over'));
  const col = e.target.closest?.(DROP_SEL);
  if (!col) return;
  if (e.dataTransfer.files?.length) {
    e.preventDefault();
    if (col.dataset.sid && col.matches('.col')) loadTemplateFile(e.dataTransfer.files[0], col.dataset.sid);
    return;
  }
  const raw = e.dataTransfer.getData('text/plain');
  if (!raw) return;
  e.preventDefault();
  col.classList.remove('over');
  try { assign(JSON.parse(raw), col.dataset.sid); } catch (err) { /* 무시 */ }
});

// 클릭으로 옮기기 + 발주처 추가/삭제
document.addEventListener('click', (e) => {
  const board = e.target.closest('.board');
  if (!board) return;

  const act = e.target.closest('[data-act]');
  if (act?.dataset.act === 'tpl-add') {
    tplTargetSid = act.dataset.sid;
    $('#tpl-file').click();
    return;
  }
  if (act?.dataset.act === 'tpl-edit') {
    const s = state.suppliers.find((x) => x.id === act.dataset.sid);
    if (s?.template) openTplDialog(s.id, s.template);
    return;
  }
  if (act?.dataset.act === 'add-sup') {
    const id = newSupplierId(state);
    state.suppliers.push({ id, name: '발주처 ' + (state.suppliers.length + 1) });
    save(); refresh();
    setTimeout(() => { const inp = document.querySelector(`.panel.active .sup-name[data-sid="${id}"]`); if (inp) { inp.focus(); inp.select(); } }, 0);
    return;
  }
  if (act?.dataset.act === 'del-sup') {
    const sid = act.dataset.sid;
    if (Object.values(state.products).some((p) => p.sid === sid)) { toast('옵션이 들어 있는 칸은 지울 수 없어요', true); return; }
    state.suppliers = state.suppliers.filter((s) => s.id !== sid);
    save(); refresh();
    return;
  }
  if (e.target.closest('input, button')) return;

  const item = e.target.closest('[data-keys]');
  if (item) {
    const keys = JSON.parse(item.dataset.keys);
    const same = picked && JSON.stringify(picked) === JSON.stringify(keys);
    clearPicked();
    if (!same) {
      picked = keys;
      item.classList.add('picked');
      document.querySelectorAll('.panel.active .board .col').forEach((c) => c.classList.add('target'));
      toast('옮길 발주처 칸을 누르세요');
    }
    return;
  }
  const col = e.target.closest('.col');
  if (col && picked) assign(picked, col.dataset.sid);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') clearPicked(); });

// 판매·순이익 표: 끌기 대신 ⠿ 옵션을 누르고 발주처를 눌러 옮기기 (휴대폰에서도 됨)
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-dock-close]')) { clearPicked(); return; }
  const to = e.target.closest('.dock-item');
  if (to) { if (picked) assign(picked, to.dataset.sid); return; }
  const item = e.target.closest('#day-detail [data-keys]');
  if (!item) return;
  const keys = JSON.parse(item.dataset.keys);
  const same = picked && JSON.stringify(picked) === JSON.stringify(keys);
  clearPicked();
  if (same) return;
  picked = keys;
  item.classList.add('picked');
  showDock(keys);
});

// 발주처 이름 바꾸기
document.addEventListener('change', (e) => {
  const inp = e.target.closest?.('.sup-name');
  if (!inp) return;
  const s = state.suppliers.find((x) => x.id === inp.dataset.sid);
  if (!s) return;
  const v = inp.value.trim();
  if (!v) { inp.value = s.name; return; }
  if (state.suppliers.some((x) => x.id !== s.id && x.name === v)) { toast('같은 이름의 발주처가 이미 있어요', true); inp.value = s.name; return; }
  s.name = v;
  if (save()) toast(`발주처 이름을 '${v}'(으)로 바꿨어요`);
  if (currentTab === 'orders') renderDownloads();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList?.contains('sup-name')) e.target.blur(); });

/* =========================================================
   발주처별 기본 발주서 양식
   - 거래처 엑셀 양식의 제목줄(칸 이름)을 읽어서 쿠팡 정보와 자동 연결
   - 발주서를 받을 때 그 양식의 칸 순서·제목 그대로 채워줌
   ========================================================= */
const TPL_FIELDS = [
  ['', '(비워두기)'],
  ['seq', '번호 (1, 2, 3…)'],
  ['orderNo', '주문번호'],
  ['name', '수취인'],
  ['phone', '수취인 연락처'],
  ['zip', '우편번호'],
  ['addr', '주소'],
  ['product', '상품명'],
  ['option', '옵션'],
  ['productOption', '상품명 + 옵션'],
  ['qty', '수량'],
  ['memo', '배송메시지'],
  ['orderDate', '주문일'],
  ['fixed', '직접 입력 (항상 같은 값)'],
];
const tplLabel = (f) => (TPL_FIELDS.find((x) => x[0] === f) || ['', ''])[1];
// 양식 칸 이름 → 쿠팡 정보 (위에서부터 먼저 맞는 것으로 연결)
const TPL_SYNONYMS = [
  ['productOption', ['상품명+옵션', '상품명옵션', '상품/옵션', '상품옵션', '품목옵션']],
  ['orderNo', ['주문번호', '쿠팡주문번호', '오더번호', '주문no']],
  ['phone', ['수취인연락처', '수취인전화번호', '수취인휴대폰', '수령인연락처', '수령인전화번호', '수령인휴대폰', '받는분연락처', '받는분전화번호', '받는분핸드폰', '받는분휴대폰', '받는사람연락처', '받는사람전화번호', '연락처', '전화번호', '휴대폰', '핸드폰', '휴대전화', 'tel']],
  ['zip', ['우편번호', '우편']],
  ['addr', ['수취인주소', '수령인주소', '받는분주소', '받는사람주소', '배송지주소', '배송주소', '배송지', '주소']],
  ['product', ['상품명', '품목명', '상품이름', '제품명', '품명', '품목']],
  ['option', ['옵션명', '옵션', '규격', '중량']],
  ['name', ['수취인명', '수취인', '수령인명', '수령인', '받는분', '받는사람', '고객명', '성명', '이름']],
  ['qty', ['주문수량', '수량', '개수', '박스수', 'qty']],
  ['memo', ['배송메시지', '배송메세지', '배송요청사항', '요청사항', '배송메모', '메모', '비고']],
  ['orderDate', ['주문일자', '주문일', '주문날짜']],
  ['seq', ['번호', '순번', '연번', 'no']],
];
const SENDER_RE = /보내는|발송|발신|주문자|구매자|판매자|공급|출고/;
const tclean = (s) => norm(s).replace(/[()\[\]{}_\-.:·,\/]/g, '');

function guessField(h) {
  const n = tclean(h);
  if (!n || SENDER_RE.test(n)) return '';
  for (const [f, list] of TPL_SYNONYMS) for (const s of list) if (n === tclean(s)) return f;
  for (const [f, list] of TPL_SYNONYMS) for (const s of list) { const c = tclean(s); if (c.length >= 2 && n.includes(c)) return f; }
  return '';
}

async function parseTemplate(file) {
  if (typeof XLSX === 'undefined') throw new Error('엑셀 기능을 불러오지 못했어요. 새로고침해 주세요.');
  let wb;
  try { wb = XLSX.read(await file.arrayBuffer(), { type: 'array' }); }
  catch (e) { throw new Error('양식 파일을 열 수 없어요. 비밀번호가 걸려 있거나 손상된 파일일 수 있어요.'); }
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
  // 제목줄 찾기: 쿠팡 정보와 연결되는 칸이 가장 많은 줄
  let hi = -1, best = 0;
  for (let i = 0; i < Math.min(15, aoa.length); i++) {
    const sc = aoa[i].filter((c) => guessField(c)).length;
    if (sc > best) { best = sc; hi = i; }
  }
  if (hi < 0) { // 못 찾으면 칸이 가장 많이 채워진 줄
    let mx = 0;
    for (let i = 0; i < Math.min(15, aoa.length); i++) {
      const c = aoa[i].filter((x) => String(x).trim()).length;
      if (c > mx) { mx = c; hi = i; }
    }
  }
  if (hi < 0) throw new Error('양식에서 제목줄(칸 이름)을 찾지 못했어요. 빈 파일인지 확인해 주세요.');
  const headers = aoa[hi].map((h) => String(h).trim());
  while (headers.length && !headers[headers.length - 1]) headers.pop();
  if (!headers.length) throw new Error('양식에서 제목줄(칸 이름)을 찾지 못했어요.');
  const cols = (ws['!cols'] || []).slice(0, headers.length).map((c) => (c && (c.wch || c.wpx) ? { wch: Math.round(c.wch || c.wpx / 7) } : null));
  const map = headers.map((h) => ({ f: guessField(h), v: '' }));
  // 칸 이름으로 못 정한 칸은 양식의 예시 줄(예: "ex)주문번호123")을 힌트로 사용
  const sample = aoa[hi + 1] || [];
  map.forEach((m, i) => {
    if (m.f || SENDER_RE.test(tclean(headers[i]))) return;
    const s = String(sample[i] || '').replace(/^\s*(ex|예|예시)\s*[):.\-]?\s*/i, '');
    const g = guessField(s.replace(/[0-9]+$/, ''));
    if (g && g !== 'seq') m.f = g;
  });
  // 상품명 칸만 있고 옵션 칸이 없으면 → 상품명 + 옵션 (5kg / 10kg 구분되게)
  if (!map.some((m) => m.f === 'option' || m.f === 'productOption')) {
    const p = map.find((m) => m.f === 'product');
    if (p) p.f = 'productOption';
  }
  return {
    fileName: file.name,
    sheetName,
    top: aoa.slice(0, hi).map((r) => r.map((c) => String(c))), // 제목줄 위 (회사명, 날짜 등)
    merges: (ws['!merges'] || []).filter((m) => m.e.r < hi),
    cols,
    headers,
    map,
  };
}

function tplBarHtml(s) {
  const t = s.template;
  if (!t) return `<div class="tpl-bar"><button class="tpl-add" data-act="tpl-add" data-sid="${esc(s.id)}" title="거래처 엑셀 양식을 넣거나 이 칸에 끌어다 놓으세요">＋ 기본 발주서 양식 넣기</button></div>`;
  return `<div class="tpl-bar has"><span title="${esc(t.fileName)}">📄 ${esc(t.fileName)}</span>
    <button class="link sm" data-act="tpl-edit" data-sid="${esc(s.id)}">양식 설정</button></div>`;
}

let tplTargetSid = null;
let tplEditing = null; // { sid, tpl }

async function loadTemplateFile(file, sid) {
  try { openTplDialog(sid, await parseTemplate(file)); }
  catch (e) { toast(e.message, true); }
}
$('#tpl-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f && tplTargetSid) loadTemplateFile(f, tplTargetSid);
});

function exampleRow(sid) {
  if (!lastOrders) return null;
  return lastOrders.items.find((it) => sidOf(it.key) === sid) || null;
}
function cellValue(m, r, i) {
  switch (m.f) {
    case '': return '';
    case 'seq': return i + 1;
    case 'fixed': return m.v || '';
    case 'productOption': return [r.product, r.option].filter(Boolean).join(' ');
    case 'qty': return r.qty;
    default: return r[m.f] ?? '';
  }
}

function openTplDialog(sid, tpl) {
  tplEditing = { sid, tpl: JSON.parse(JSON.stringify(tpl)) };
  renderTplDialog();
  const d = $('#tpl-dialog');
  if (!d.open) d.showModal();
}
function renderTplDialog() {
  const { sid, tpl } = tplEditing;
  const s = state.suppliers.find((x) => x.id === sid);
  const ex = exampleRow(sid);
  const linked = tpl.map.filter((m) => m.f).length;
  $('#tpl-dialog').innerHTML = `<div class="tpl-form">
    <div class="dlg-head"><h2>📄 ${esc(s?.name || '')} 발주서 양식</h2>
      <button type="button" class="icon-btn" data-tpl="close" aria-label="닫기">✕</button></div>
    <p class="hint small">파일 <b>${esc(tpl.fileName)}</b> · 양식 칸 ${tpl.headers.length}개 중 <b>${linked}개</b>를 자동으로 연결했어요.
      맞지 않거나 비어 있는 칸은 오른쪽에서 골라 주세요. 보내는 분 이름·연락처처럼 항상 같은 값은 <b>직접 입력</b>을 고르세요.</p>
    <div class="tpl-table"><table class="data">
      <thead><tr><th>양식 칸 이름</th><th>들어갈 쿠팡 정보</th>${ex ? '<th>예시 (지금 엑셀 첫 주문)</th>' : ''}</tr></thead>
      <tbody>${tpl.headers.map((h, i) => {
        const m = tpl.map[i];
        return `<tr>
          <td><b>${h ? esc(h) : '<span class="muted-txt">(제목 없음)</span>'}</b></td>
          <td><div class="tpl-pick">
            <select data-i="${i}">${TPL_FIELDS.map(([f, l]) => `<option value="${f}" ${m.f === f ? 'selected' : ''}>${l}</option>`).join('')}</select>
            ${m.f === 'fixed' ? `<input type="text" data-v="${i}" value="${esc(m.v)}" placeholder="예: 푸드이츠" />` : ''}
          </div></td>
          ${ex ? `<td class="tpl-ex">${esc(cellValue(m, ex, 0))}</td>` : ''}
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <div class="dlg-actions">
      ${s?.template ? '<button type="button" class="btn ghost danger" data-tpl="remove">양식 지우기</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" data-tpl="replace">다른 파일로 바꾸기</button>
      <button type="button" class="btn" data-tpl="save">저장</button>
    </div>
  </div>`;
}
$('#tpl-dialog').addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-i]');
  if (!sel || !tplEditing) return;
  tplEditing.tpl.map[+sel.dataset.i].f = sel.value;
  renderTplDialog();
  if (sel.value === 'fixed') $(`#tpl-dialog input[data-v="${sel.dataset.i}"]`)?.focus();
});
$('#tpl-dialog').addEventListener('input', (e) => {
  const inp = e.target.closest('input[data-v]');
  if (inp && tplEditing) tplEditing.tpl.map[+inp.dataset.v].v = inp.value;
});
$('#tpl-dialog').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tpl]');
  if (!b || !tplEditing) return;
  const s = state.suppliers.find((x) => x.id === tplEditing.sid);
  const act = b.dataset.tpl;
  if (act === 'close') { $('#tpl-dialog').close(); return; }
  if (act === 'replace') { tplTargetSid = tplEditing.sid; $('#tpl-file').click(); return; }
  if (act === 'remove') {
    if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.textContent = '한 번 더 누르면 지워져요'; return; }
    if (s) delete s.template;
    save(); $('#tpl-dialog').close(); toast('양식을 지웠어요. 기본 발주서 모양으로 만들어져요'); refresh();
    return;
  }
  if (act === 'save' && s) {
    s.template = tplEditing.tpl;
    if (save()) toast(`${s.name} 양식을 저장했어요`);
    $('#tpl-dialog').close();
    refresh();
  }
});
$('#tpl-dialog').addEventListener('close', () => { tplEditing = null; });

/* =========================================================
   발주서 나누기
   ========================================================= */
let lastOrders = null;

let boardOpen = false; // 모두 연결됐을 때 끌어다 놓기 화면을 펼쳐 둘지

const unassignedKeys = () => [...new Set(lastOrders.items.filter((it) => !sidOf(it.key)).map((it) => it.key))];

async function handleOrders(file) {
  try {
    const res = await parseFile(file);
    const added = registerProducts(res.items);
    lastOrders = res;
    boardOpen = false;
    renderOrders();
    const un = unassignedKeys().length;
    if (!un && state.autoDownload) {
      const n = downloadEach();
      toast(`모든 옵션이 연결돼 있어서 발주처 ${n}곳 파일을 바로 받았어요`);
    } else if (!un) {
      toast('모든 옵션이 발주처에 연결돼 있어요. 아래에서 바로 받으세요');
    } else {
      toast(`발주처가 정해지지 않은 옵션 ${un}개가 있어요${added ? ` (새 옵션 ${added}개)` : ''}. 칸으로 옮겨 주세요`);
    }
    saveOrderLog(res); // 날짜별 발주서 기록에 저장
  } catch (e) {
    lastOrders = null;
    $('#orders-result').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`;
  }
}

/* ---------- 날짜별 발주서 기록 ----------
   올린 상품준비중 엑셀을 날짜별로 보관 → 나중에 다시 불러와 발주처별 파일을 다시 받을 수 있음
   (고객 이름·주소가 들어 있어서 개인 링크 저장소에만 따로 보관, 60일 지나면 목록에서 정리) */
const LOG_DAYS = 60;
async function saveOrderLog(res) {
  if (!window.extraStore?.available()) { renderOrderLog(); return; }
  const id = String(Date.now());
  const date = ymd(new Date());
  const entry = {
    id, date, fileName: res.fileName, savedAt: new Date().toISOString(),
    rows: res.items.length, qty: res.items.reduce((s, i) => s + i.qty, 0),
  };
  try {
    await window.extraStore.put('o' + id, { fileName: res.fileName, items: res.items, original: res.original });
    const log = state.orderLog || (state.orderLog = {});
    (log[date] || (log[date] = [])).unshift(entry);
    const cut = ymd(new Date(Date.now() - LOG_DAYS * 86400000));
    for (const d of Object.keys(log)) if (d < cut) delete log[d];
    save();
    renderOrderLog();
  } catch (e) { toast('날짜별 기록 저장 실패: ' + e.message, true); }
}

function renderOrderLog() {
  const el = $('#order-log');
  if (!el) return;
  if (!window.extraStore?.available()) {
    el.innerHTML = `<p class="hint small">개인 링크를 만들면 올린 발주서가 날짜별로 여기에 저장돼요. <button class="link" data-goto="backup">개인 링크 만들기 →</button></p>`;
    return;
  }
  const log = state.orderLog || {};
  const dates = Object.keys(log).sort().reverse();
  if (!dates.length) { el.innerHTML = '<p class="empty-msg">아직 저장된 발주서가 없어요. 위에서 엑셀을 넣으면 오늘 날짜로 저장돼요.</p>'; return; }
  el.innerHTML = dates.map((d) => {
    const dt = new Date(d + 'T00:00');
    return `<div class="log-day"><div class="log-date">${dt.getMonth() + 1}월 ${dt.getDate()}일 (${'일월화수목금토'[dt.getDay()]})</div>
      ${log[d].map((x) => `<div class="log-item" data-id="${esc(x.id)}">
        <div><b>${new Date(x.savedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</b>
          <span class="muted-txt">${esc(x.fileName)} · 주문 ${x.rows}줄 · ${x.qty}개</span></div>
        <div class="inline">
          <button class="btn ghost sm" data-log="load">불러오기</button>
          <button class="btn sm" data-log="each">📥 발주처별 파일 받기</button>
          <button class="icon-btn sm" data-log="del" title="목록에서 지우기">✕</button>
        </div></div>`).join('')}</div>`;
  }).join('');
}

$('#order-log').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-log]');
  if (!b) return;
  const item = b.closest('.log-item');
  const id = item.dataset.id;
  if (b.dataset.log === 'del') {
    if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.textContent = '지우기?'; return; }
    for (const d of Object.keys(state.orderLog || {})) {
      state.orderLog[d] = state.orderLog[d].filter((x) => x.id !== id);
      if (!state.orderLog[d].length) delete state.orderLog[d];
    }
    save(); renderOrderLog();
    return;
  }
  b.disabled = true;
  try {
    const data = await window.extraStore.get('o' + id);
    if (!data) throw new Error('저장된 파일을 찾지 못했어요');
    const entry = Object.values(state.orderLog || {}).flat().find((x) => x.id === id);
    lastOrders = { items: data.items, original: data.original, fileName: data.fileName, date: entry?.date };
    renderFolderRow();
    registerProducts(data.items);
    boardOpen = false;
    renderOrders();
    if (b.dataset.log === 'each') {
      const n = downloadEach();
      toast(n ? `발주처 ${n}곳 파일을 받고 있어요` : '발주처로 옮긴 주문이 없어요. 위에서 옮겨 주세요', !n);
    } else {
      toast(`${data.fileName} 을(를) 불러왔어요`);
      $('#orders-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (err) { toast(err.message, true); }
  b.disabled = false;
});

function groupOrders() {
  const g = new Map();
  for (const it of lastOrders.items) {
    const sid = sidOf(it.key);
    if (!g.has(sid)) g.set(sid, []);
    g.get(sid).push(it);
  }
  return g;
}
function sumByOption(rows) {
  const m = new Map();
  for (const r of rows) {
    const x = m.get(r.key) || { product: r.product, option: r.option, qty: 0 };
    x.qty += r.qty;
    m.set(r.key, x);
  }
  return [...m.values()].sort((a, b) => byKo(a.product + a.option, b.product + b.option));
}

function renderOrders() {
  const box = $('#orders-result');
  if (!lastOrders) { if (!box.querySelector('.alert')) box.innerHTML = ''; return; }
  const qtyMap = {};
  for (const it of lastOrders.items) qtyMap[it.key] = (qtyMap[it.key] || 0) + it.qty;
  const keys = Object.keys(qtyMap);
  const totalQty = lastOrders.items.reduce((s, i) => s + i.qty, 0);
  const allSet = unassignedKeys().length === 0;
  const summary = `<div class="summary-bar">
      <div><b>${esc(lastOrders.fileName)}</b> · 주문 ${lastOrders.items.length}줄 · 품목·옵션 ${keys.length}개 · 총 ${totalQty.toLocaleString('ko-KR')}개</div>
    </div>`;
  const board = `<div id="orders-board">${boardHtml(keys, qtyMap)}</div>`;
  const boardHint = '<span class="hint">끌어다 놓거나, 옵션을 누른 뒤 칸을 누르세요 · 상품 이름을 끌면 그 상품의 옵션이 한 번에 옮겨져요</span>';
  const dl = (no) => `<div class="section-title"><h2>${no}. 발주서 받기</h2>
      <div class="inline">
        <button class="btn sm" data-dl="each">📥 발주처별 파일 모두 받기</button>
        <button class="btn sm ghost" data-dl="all">전체를 한 파일로 (발주처별 시트)</button>
      </div></div>
    <div id="orders-downloads"></div>`;

  box.innerHTML = allSet
    ? `${summary}
      <div class="alert ok">✅ 모든 옵션이 발주처에 연결돼 있어요. 아래에서 바로 받으시면 돼요.</div>
      ${dl(1)}
      <details class="board-toggle" ${boardOpen ? 'open' : ''}>
        <summary>발주처 바꾸기 (끌어다 놓기 화면 열기)</summary>
        <div class="section-title">${boardHint}</div>
        ${board}
      </details>`
    : `${summary}
      <div class="section-title"><h2>1. 옵션을 발주처로 옮기기</h2>${boardHint}</div>
      ${board}
      ${dl(2)}`;
  box.querySelector('details.board-toggle')?.addEventListener('toggle', (e) => { boardOpen = e.target.open; });
  renderDownloads();
}

function renderDownloads() {
  const el = $('#orders-downloads');
  if (!el || !lastOrders) return;
  const g = groupOrders();
  const sids = state.suppliers.map((s) => s.id).filter((id) => g.has(id));
  const un = g.get('');
  el.innerHTML = `
    ${un ? `<div class="alert warn">⚠️ 아직 발주처가 없는 주문이 ${un.length}건 있어요. 위의 <b>미지정</b> 칸에서 옮겨 주세요.</div>` : ''}
    ${sids.length ? `<div class="dl-list">${sids.map((sid) => {
      const rows = g.get(sid);
      return `<div class="dl-item"><div><b>${esc(supName(sid))}</b><span>${rows.length}건 · ${rows.reduce((a, r) => a + r.qty, 0)}개
        ${supTemplate(sid) ? '<span class="tag ok">거래처 양식</span>' : '<span class="tag">원본 그대로</span>'}</span></div>
        <button class="btn sm" data-dl="${esc(sid)}">📥 받기</button></div>`;
    }).join('')}</div>` : '<p class="empty-msg">발주처로 옮긴 옵션이 생기면 여기에 발주서 받기 버튼이 나와요.</p>'}`;
}

$('#orders-result').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-dl]');
  if (!b || !lastOrders) return;
  const savedToast = (r) => { if (r === 'folder') toast(`📁 ${dirHandle.name}/${orderDate()} 폴더에 저장했어요`); };
  if (b.dataset.dl === 'all') downloadAll().then(savedToast);
  else if (b.dataset.dl === 'each') {
    const n = downloadEach();
    toast(n ? `발주처 ${n}곳 파일을 받고 있어요` : '발주처로 옮긴 주문이 아직 없어요', !n);
  } else downloadSupplier(b.dataset.dl).then(savedToast);
});

// 발주처마다 각자 파일로 (양식 있으면 양식대로, 없으면 원본 그대로)
function downloadEach() {
  const g = groupOrders();
  const sids = state.suppliers.map((s) => s.id).filter((id) => g.has(id));
  if (dirHandle) {
    // 저장 폴더가 있으면 하나씩 날짜 폴더에 저장
    (async () => {
      let f = 0;
      for (const sid of sids) if ((await downloadSupplier(sid)) === 'folder') f++;
      if (f) toast(`📁 ${dirHandle.name}/${orderDate()} 폴더에 발주서 ${f}개를 저장했어요`);
    })();
  } else {
    sids.forEach((sid, i) => setTimeout(() => downloadSupplier(sid), i * 600));
  }
  return sids.length;
}

/* ---------- 발주서 저장 폴더 (크롬·엣지의 폴더 저장 기능) ----------
   처음에 기본 폴더를 한 번 고르면, 발주서를 받을 때마다 그 안에 날짜 폴더(예: 2026-11-19)를 만들어 저장.
   고른 폴더는 이 컴퓨터의 이 브라우저에만 기억돼요 (컴퓨터마다 한 번씩 골라야 함). */
const FS_OK = 'showDirectoryPicker' in window;
let dirHandle = null;
let dirPerm = 'prompt';

function idb(mode, op) {
  return new Promise((res, rej) => {
    const o = indexedDB.open('foodeats-fs', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('kv');
    o.onerror = () => rej(o.error);
    o.onsuccess = () => {
      const tx = o.result.transaction('kv', mode);
      const r = op(tx.objectStore('kv'));
      tx.oncomplete = () => res(r && r.result);
      tx.onerror = () => rej(tx.error);
    };
  });
}
const idbGet = (k) => idb('readonly', (s) => s.get(k));
const idbSet = (k, v) => idb('readwrite', (s) => s.put(v, k));
const idbDel = (k) => idb('readwrite', (s) => s.delete(k));

const orderDate = () => lastOrders?.date || ymd(new Date());

async function initFolder() {
  if (FS_OK) {
    try {
      dirHandle = (await idbGet('orderDir')) || null;
      if (dirHandle) dirPerm = await dirHandle.queryPermission({ mode: 'readwrite' });
    } catch (e) { dirHandle = null; }
  }
  renderFolderRow();
}
async function pickFolder() {
  try {
    const h = await window.showDirectoryPicker({ id: 'foodeats-orders', mode: 'readwrite', startIn: 'desktop' });
    dirHandle = h;
    dirPerm = await h.queryPermission({ mode: 'readwrite' });
    if (dirPerm !== 'granted') dirPerm = await h.requestPermission({ mode: 'readwrite' });
    await idbSet('orderDir', h);
    folderNote = '';
    toast(`📁 '${h.name}' 폴더로 정했어요. 발주서는 그 안의 날짜 폴더에 저장돼요`);
  } catch (e) {
    folderNote = e.name === 'AbortError'
      ? '폴더가 정해지지 않았어요. <b>바탕화면·다운로드·문서 폴더 자체는 크롬이 막아요.</b> 폴더 선택 창에서 <b>[새 폴더]</b>로 "발주서" 폴더를 만든 뒤, 그 폴더를 열고 <b>[폴더 선택]</b>을 눌러 주세요.'
      : '폴더를 정하지 못했어요: ' + esc(e.message);
    toast(e.name === 'AbortError' ? '폴더가 정해지지 않았어요. 아래 안내를 봐 주세요' : '폴더를 정하지 못했어요: ' + e.message, true);
  }
  renderFolderRow();
}
let folderNote = '';
async function ensurePerm(ask) {
  if (!dirHandle) return false;
  try {
    dirPerm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (dirPerm !== 'granted' && ask) dirPerm = await dirHandle.requestPermission({ mode: 'readwrite' });
  } catch (e) { /* 권한 묻기는 버튼을 누를 때만 될 수 있음 */ }
  if (dirPerm !== 'granted') renderFolderRow();
  return dirPerm === 'granted';
}
// 엑셀 저장: 폴더가 정해져 있으면 날짜 폴더에, 아니면 평소처럼 다운로드
async function saveWorkbook(wb, name) {
  if (dirHandle && (await ensurePerm(true))) {
    try {
      const sub = await dirHandle.getDirectoryHandle(orderDate(), { create: true });
      const fh = await sub.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
      await w.close();
      return 'folder';
    } catch (e) { toast('폴더에 저장하지 못해서 다운로드로 받아요: ' + e.message, true); }
  } else if (dirHandle) {
    toast('폴더 권한이 꺼져 있어 다운로드로 받았어요. 위의 [폴더 권한 허용]을 눌러 주세요', true);
  }
  XLSX.writeFile(wb, name);
  return 'download';
}

function renderFolderRow() {
  const el = $('#folder-row');
  if (!el) return;
  if (!FS_OK) { el.innerHTML = '<span class="hint small">📁 날짜 폴더 저장은 크롬·엣지에서만 돼요. 지금은 다운로드 폴더로 받아져요.</span>'; return; }
  if (!dirHandle) {
    el.innerHTML = `<button class="btn sm" data-fd="pick">📁 저장 폴더 정하기</button>
      <span class="hint small">정해 두면 발주서가 그 폴더 안의 <b>날짜 폴더</b>(예: ${ymd(new Date())})에 저장돼요. 안 정하면 다운로드 폴더로 받아져요.</span>
      <div class="folder-help">💡 <b>바탕화면·다운로드·문서 폴더를 그대로 고르면 크롬이 막아요.</b>
        폴더 선택 창 왼쪽 위 <b>[새 폴더]</b>로 "발주서" 폴더를 만들고 → 그 폴더를 <b>더블클릭해서 들어간 뒤</b> → <b>[폴더 선택]</b>을 누르세요.
        "파일 수정 허용?"이 나오면 <b>[파일 수정 허용]</b>을 눌러 주세요.</div>
      ${folderNote ? `<div class="alert warn" style="margin:6px 0 0;width:100%">${folderNote}</div>` : ''}`;
    return;
  }
  el.innerHTML = `<span>📁 저장 폴더 <b>${esc(dirHandle.name)}</b> → 발주서는 <b>${esc(dirHandle.name)} / ${orderDate()}</b> 폴더에 저장돼요</span>
    ${dirPerm !== 'granted' ? '<button class="btn sm" data-fd="perm">폴더 권한 허용</button>' : ''}
    <button class="link sm" data-fd="pick">폴더 바꾸기</button>
    <button class="link sm" data-fd="clear">해제</button>`;
}
$('#folder-row').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-fd]');
  if (!b) return;
  if (b.dataset.fd === 'pick') pickFolder();
  if (b.dataset.fd === 'perm') { await ensurePerm(true); renderFolderRow(); if (dirPerm === 'granted') toast('폴더 권한을 허용했어요'); }
  if (b.dataset.fd === 'clear') {
    dirHandle = null;
    try { await idbDel('orderDir'); } catch (err) {}
    renderFolderRow();
    toast('저장 폴더를 해제했어요. 다운로드 폴더로 받아져요');
  }
});
initFolder();

$('#auto-dl').checked = state.autoDownload !== false;
$('#auto-dl').addEventListener('change', (e) => {
  state.autoDownload = e.target.checked;
  if (save()) toast(e.target.checked ? '다음부터 엑셀을 넣으면 바로 받아져요' : '자동 받기를 껐어요');
});

// 양식이 없는 발주처: 올린 쿠팡 엑셀을 칸·순서 그대로, 그 발주처 주문 줄만 골라서 만듦
function supplierSheets(rows) {
  const o = lastOrders?.original;
  let ws;
  if (o) {
    const w = o.header.length;
    // 숫자는 숫자로 되돌림 (0으로 시작하는 전화번호·우편번호, 긴 주문번호는 글자 그대로)
    const back = (v) => {
      const s = String(v ?? '');
      if (/^-?(0|[1-9][\d,]{0,14})(\.\d+)?$/.test(s) && s.replace(/[^\d]/g, '').length <= 12) return Number(s.replace(/,/g, ''));
      return s;
    };
    const fit = (r) => { const a = r.slice(0, w).map(back); while (a.length < w) a.push(''); return a; };
    ws = XLSX.utils.aoa_to_sheet([...o.top, o.header, ...rows.map((r) => fit(r.row))]);
    if (o.merges?.length) ws['!merges'] = o.merges;
    if (o.cols) ws['!cols'] = o.cols;
  } else {
    const header = ['번호', '주문번호', '수취인', '수취인 연락처', '우편번호', '주소', '상품명', '옵션', '수량', '배송메시지'];
    ws = XLSX.utils.aoa_to_sheet([header, ...rows.map((r, i) => [i + 1, r.orderNo, r.name, r.phone, r.zip, r.addr, r.product, r.option, r.qty, r.memo])]);
    ws['!cols'] = [6, 20, 10, 15, 8, 45, 30, 25, 6, 25].map((w) => ({ wch: w }));
  }
  const sum = sumByOption(rows);
  const ws2 = XLSX.utils.aoa_to_sheet([
    ['상품명', '옵션', '수량 합계'],
    ...sum.map((x) => [x.product, x.option, x.qty]),
    ['', '합계', sum.reduce((a, x) => a + x.qty, 0)],
  ]);
  ws2['!cols'] = [{ wch: 30 }, { wch: 25 }, { wch: 10 }];
  return { ws, ws2 };
}
const sheetName = (s) => s.replace(/[\\/:*?"<>|\[\]]/g, '_').slice(0, 31) || '시트';
const fileSafe = (s) => s.replace(/[\\/:*?"<>|]/g, '_');

// 거래처 양식대로 시트 만들기
function templateSheet(tpl, rows) {
  const aoa = [...tpl.top, tpl.headers, ...rows.map((r, i) => tpl.map.map((m) => cellValue(m, r, i)))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (tpl.merges?.length) ws['!merges'] = tpl.merges;
  ws['!cols'] = tpl.headers.map((h, i) => tpl.cols?.[i] || { wch: Math.max(8, Math.min(40, String(h).length * 2 + 4)) });
  return ws;
}
const supTemplate = (sid) => state.suppliers.find((s) => s.id === sid)?.template || null;

function downloadSupplier(sid) {
  const rows = groupOrders().get(sid);
  if (!rows) return Promise.resolve(null);
  const wb = XLSX.utils.book_new();
  const tpl = supTemplate(sid);
  if (tpl) {
    XLSX.utils.book_append_sheet(wb, templateSheet(tpl, rows), sheetName(tpl.sheetName || '발주서'));
  } else {
    const { ws, ws2 } = supplierSheets(rows);
    XLSX.utils.book_append_sheet(wb, ws, sheetName(lastOrders.original?.sheetName || '발주서'));
    XLSX.utils.book_append_sheet(wb, ws2, sheetName(lastOrders.original?.sheetName === '수량합계' ? '수량합계2' : '수량합계'));
  }
  return saveWorkbook(wb, `${fileSafe(supName(sid))}_발주서_${orderDate().replace(/-/g, '')}.xlsx`);
}
function downloadAll() {
  const g = groupOrders();
  const wb = XLSX.utils.book_new();
  const usedNames = new Set();
  const order = [...state.suppliers.map((s) => s.id).filter((id) => g.has(id)), ...(g.has('') ? [''] : [])];
  for (const sid of order) {
    const base = sheetName(sid ? supName(sid) : '미지정');
    let n = base, k = 2;
    while (usedNames.has(n)) n = base.slice(0, 28) + '_' + k++;
    usedNames.add(n);
    const tpl = sid ? supTemplate(sid) : null;
    XLSX.utils.book_append_sheet(wb, tpl ? templateSheet(tpl, g.get(sid)) : supplierSheets(g.get(sid)).ws, n);
  }
  return saveWorkbook(wb, `전체_발주서_${orderDate().replace(/-/g, '')}.xlsx`);
}

/* =========================================================
   발주처 지정 (모든 옵션)
   ========================================================= */
function renderSupplierPage() {
  const el = $('#supplier-board');
  const keys = Object.keys(state.products);
  if (!keys.length) {
    el.innerHTML = `<div class="card"><p class="empty-msg">아직 옵션이 없어요. <button class="link" data-goto="orders">발주서 나누기</button>에서 엑셀을 한 번 넣으면 자동으로 채워져요.</p></div>`;
    return;
  }
  el.innerHTML = boardHtml(keys, null);
}

/* =========================================================
   판매·순이익
   - 엑셀을 넣는 순간 옵션마다 판매가·원가·개당 순이익을 그날 기록에 '고정'해서 저장
     (나중에 상품 설정을 바꿔도 지난 날짜는 안 바뀜)
   - 그날 표에서 수량·판매가·원가·순이익을 직접 고칠 수 있음
   ========================================================= */
let selDate = ymd(new Date());
let calMonth = new Date(); calMonth.setDate(1);

function snapshotLine(k, qty, coupangRevenue, d = selDate) {
  const p = rateAt(k, d);
  const coupangUnit = qty ? Math.round(coupangRevenue / qty) : 0;
  return {
    snap: true,
    qty,
    coupang: coupangUnit,
    price: Number(p.price) > 0 ? Number(p.price) : coupangUnit,
    cost: Number(p.cost) || 0,
    profit: hasVal(p.profit) ? Number(p.profit) : null,
  };
}

async function handleSales(file) {
  try {
    const res = await parseFile(file);
    const added = registerProducts(res.items);
    const agg = {};
    for (const it of res.items) {
      const a = agg[it.key] || (agg[it.key] = { qty: 0, revenue: 0 });
      a.qty += it.qty;
      a.revenue += it.revenue;
    }
    const items = {};
    for (const [k, a] of Object.entries(agg)) items[k] = snapshotLine(k, a.qty, a.revenue);
    const prev = state.days[selDate] || {};
    const existed = !!prev.items;
    state.days[selDate] = { ...prev, items, fileName: res.fileName, savedAt: new Date().toISOString() };
    if (save()) toast(`${selDate} 판매를 ${existed ? '새 파일로 덮어써서 ' : ''}저장했어요${added ? ` (새 옵션 ${added}개 추가)` : ''}`);
    renderSales();
  } catch (e) { toast(e.message, true); }
}

$('#sales-date').addEventListener('change', (e) => {
  if (!e.target.value) return;
  selDate = e.target.value;
  renderSales();
});
$('#save-ad').addEventListener('click', () => {
  const v = num($('#ad-cost').value);
  const day = state.days[selDate] || {};
  day.ad = v;
  state.days[selDate] = day;
  if (save()) toast(`${selDate} 광고비 ${won(v)} (부가세 포함 ${won(v * VAT)}) 저장했어요`);
  renderSales();
});
$('#ad-cost').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#save-ad').click(); });
const showAdVat = () => {
  const v = num($('#ad-cost').value);
  $('#ad-vat').innerHTML = v ? `계산에는 부가세 10%를 더한 <b>${won(v * VAT)}</b>이 들어가요` : '부가세 빼고 입력하세요. 계산할 때 10%를 더해요';
};
$('#ad-cost').addEventListener('input', showAdVat);
$('#cal-prev').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCalendar(); });
$('#cal-next').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCalendar(); });
$('#calendar').addEventListener('click', (e) => {
  const c = e.target.closest('.cell[data-date]');
  if (!c) return;
  selDate = c.dataset.date;
  renderSales();
});

// 옵션 한 줄 계산
function calcLine(k, v, fee, d) {
  const p = state.products[k] || { name: k, option: '' };
  let price, cost, unitProfit;
  if (v.snap) { // 고정된 값
    price = Number(v.price) || 0;
    cost = Number(v.cost) || 0;
    unitProfit = hasVal(v.profit) ? Number(v.profit) : null;
  } else { // 예전 기록: 상품 설정 값 사용
    const r = rateAt(k, d);
    price = Number(r.price) > 0 ? Number(r.price) : (v.qty ? v.revenue / v.qty : 0);
    cost = Number(r.cost) || 0;
    unitProfit = hasVal(r.profit) ? Number(r.profit) : null;
  }
  const qty = Number(v.qty) || 0;
  const revenue = price * qty;
  const f = revenue * fee;
  const c = cost * qty;
  const useSheet = unitProfit !== null;
  const profit = useSheet ? unitProfit * qty : revenue - f - c;
  return { key: k, name: p.name, option: p.option, qty, price, cost, unitProfit, revenue, fee: f, costTotal: c, profit, useSheet, noData: !useSheet && !(cost > 0), coupang: v.coupang };
}

// 장부 (광고비 · 빈박 · 리뷰비) 계산
const ledgerCfg = () => Object.assign({ binFee: 2000, reviewFee: 1500 }, state.ledgerCfg || {});
function calcMarketing(day) {
  const fee = (Number(state.feeRate) || 0) / 100;
  const L = day?.ledger || {};
  const cfg = ledgerCfg();
  const adRaw = Number(day?.ad) || 0;
  const adVat = adRaw * (VAT - 1);
  const bin = Number(L.bin) || 0;
  const binCost = bin * (Number(cfg.binFee) || 0);
  const reviewCost = bin * (Number(cfg.reviewFee) || 0);
  const binComm = bin * (Number(L.binPrice) || 0) * fee;
  const coffee = Number(L.coffee) || 0; // 커피쿠폰 비용 (직접 입력)
  const sms = Number(L.sms) || 0;       // 문자충전 비용 (직접 입력)
  return { adRaw, adVat, ad: adRaw + adVat, bin, binCost, reviewCost, binComm, coffee, sms,
    total: adRaw + adVat + binCost + reviewCost + binComm + coffee + sms };
}

// 하루 계산: 최종 순이익 = 판매 순이익 − 마케팅 총액(광고비+부가세+빈박비+리뷰비+빈박수수료)
// 주말 규칙: 토·일요일 결과(마케팅비 등)는 그날 빼지 않고 다음 월요일 최종 순이익에 합산
//   예) 11/16(월) 최종 = 11/16 판매 순이익 − (11/14 토 + 11/15 일 + 11/16 월 마케팅비)
const dowOf = (d) => new Date(d + 'T00:00').getDay();
const addDays = (d, n) => { const x = new Date(d + 'T00:00'); x.setDate(x.getDate() + n); return ymd(x); };
const mdLabel = (d) => { const x = new Date(d + 'T00:00'); return `${x.getMonth() + 1}/${x.getDate()}`; };
function emptyDay() {
  const mk = calcMarketing({});
  return { qty: 0, rev: 0, fee: 0, cost: 0, gross: 0, salesProfit: 0, manualProfit: false, mk, ad: 0, adRaw: 0, profit: 0, lines: [], missing: 0, fileName: '' };
}
function calcDay(d) {
  const dow = dowOf(d);
  const base = calcDayBase(d);
  if (dow === 6 || dow === 0) { // 토·일 → 월요일로
    if (!base) return null;
    return { ...base, ownProfit: base.profit, profit: 0, rolledTo: addDays(d, dow === 6 ? 2 : 1) };
  }
  if (dow === 1) { // 월요일 = 그날 + 직전 토·일
    const sat = calcDayBase(addDays(d, -2)), sun = calcDayBase(addDays(d, -1));
    if (!base && !sat && !sun) return null;
    const b = base || emptyDay();
    const wk = [sat, sun].filter(Boolean);
    const weekendMk = wk.reduce((s, x) => s + x.mk.total, 0);
    const weekendSales = wk.reduce((s, x) => s + x.salesProfit, 0);
    return { ...b, ownProfit: b.profit, weekendMk, weekendSales, hasWeekend: wk.length > 0, profit: b.profit + weekendSales - weekendMk };
  }
  return base;
}
// 장부에서 직접 넣은 판매 순이익 (0은 '직접 입력 안 함'으로 봄 — 장부 칸에도 0은 빈칸으로 보여서)
const manualProfitOf = (L) => hasVal(L?.profit) && Number(L.profit) !== 0;
function calcDayBase(d) {
  const day = state.days[d];
  const L = day?.ledger || {};
  const manual = manualProfitOf(L);
  if (!day || (!day.items && !day.ad && !L.bin && !L.coffee && !L.sms && !manual)) return null;
  const fee = (Number(state.feeRate) || 0) / 100;
  const lines = Object.entries(day.items || {}).map(([k, v]) => calcLine(k, v, fee, d));
  // 그날 올린 엑셀에 나온 순서 그대로 (items 는 엑셀 순서로 저장됨)
  const sum = (f) => lines.reduce((s, l) => s + l[f], 0);
  const gross = sum('profit');
  const mk = calcMarketing(day);
  const salesProfit = manual ? Number(L.profit) : gross;
  return {
    qty: sum('qty'), rev: sum('revenue'), fee: sum('fee'), cost: sum('costTotal'), gross,
    salesProfit, manualProfit: manual, mk, ad: mk.ad, adRaw: mk.adRaw,
    profit: salesProfit - mk.total, lines, missing: lines.filter((l) => l.noData).length, fileName: day.fileName,
  };
}
function shortWon(n) {
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 10000) return s + (a / 10000).toFixed(a >= 100000 ? 0 : 1).replace(/\.0$/, '') + '만';
  return s + Math.round(a).toLocaleString('ko-KR');
}

function renderSales() {
  $('#sales-date').value = selDate;
  const ad = state.days[selDate]?.ad;
  $('#ad-cost').value = ad ? ad : '';
  showAdVat();
  const d = new Date(selDate + 'T00:00');
  if (d.getFullYear() !== calMonth.getFullYear() || d.getMonth() !== calMonth.getMonth()) calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
  renderCalendar();
  renderMarginBox('#costform-review');
  renderDayDetail();
}

function renderCalendar() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('#cal-title').textContent = `${y}년 ${m + 1}월`;
  const { html, tot } = calendarHtml(y, m);
  $('#calendar').innerHTML = html;
  $('#month-summary').innerHTML = `
    <div><span>이달 판매</span><b>${tot.qty.toLocaleString('ko-KR')}개</b></div>
    <div><span>이달 매출</span><b>${won(tot.rev)}</b></div>
    <div><span>이달 마케팅비</span><b>${won(tot.mk)}</b></div>
    <div><span>이달 최종 순이익</span><b class="${tot.profit < 0 ? 'neg' : 'pos'}">${won(tot.profit)}</b></div>`;
}

// 달력 칸 만들기 (판매·순이익, 장부 화면에서 같이 씀)
function calendarHtml(y, m) {
  const first = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const today = ymd(new Date());
  let html = ['일', '월', '화', '수', '목', '금', '토'].map((w) => `<div class="dow">${w}</div>`).join('');
  for (let i = 0; i < first; i++) html += '<div class="cell empty"></div>';
  const tot = { qty: 0, rev: 0, mk: 0, profit: 0 };
  for (let d = 1; d <= days; d++) {
    const key = `${y}-${pad(m + 1)}-${pad(d)}`;
    const c = calcDay(key);
    if (c) { tot.qty += c.qty; tot.rev += c.rev; tot.mk += c.mk.total; tot.profit += c.profit; }
    html += `<button class="cell ${key === today ? 'today' : ''} ${key === selDate ? 'sel' : ''} ${c ? 'has' : ''}" data-date="${key}">
      <span class="dnum">${d}</span>${c ? (c.rolledTo
        ? `<span class="dprofit muted" title="이 날 마케팅비는 ${mdLabel(c.rolledTo)}(월) 순이익에서 빼요">→월</span>`
        : `<span class="dprofit ${c.profit < 0 ? 'neg' : 'pos'}">${shortWon(c.profit)}</span>`) : ''}</button>`;
  }
  return { html, tot };
}

const kpi = (label, val, cls = '', big = false) => `<div class="kpi ${big ? 'big' : ''}"><span>${label}</span><b class="${cls}">${val}</b></div>`;
const lineIn = (k, f, v, ph = '') => `<input type="number" class="cell-in" data-line="${esc(k)}" data-lf="${f}" value="${hasVal(v) ? Math.round(v) : ''}" placeholder="${ph}" step="${f === 'qty' ? 1 : 10}" />`;

// 수량이 없는 옵션도 0으로 보여주기 위한 빈 줄
function zeroLine(k) {
  const p = state.products[k] || { name: k, option: '' };
  const r = rateAt(k, selDate);
  return {
    key: k, name: p.name, option: p.option, qty: 0,
    price: Number(r.price) > 0 ? Number(r.price) : (p.lastPrice || 0),
    cost: Number(r.cost) || 0, unitProfit: hasVal(r.profit) ? Number(r.profit) : null,
    revenue: 0, fee: 0, costTotal: 0, profit: 0, useSheet: hasVal(r.profit), noData: false, zero: true,
  };
}
// 그날 표: 발주금액 시트처럼 모든 상품·옵션 (상품 설정 순서), 그날 기록에만 있는 옵션은 뒤에
function dayRows(c) {
  const day = state.days[selDate] || {};
  const byKey = new Map((c?.lines || []).map((l) => [l.key, l]));
  const keys = excelOrder(Object.keys(state.products));
  for (const k of Object.keys(day.items || {})) if (!keys.includes(k)) keys.push(k);
  return keys.map((k) => { const l = byKey.get(k); return l ? { ...l, zero: !l.qty } : zeroLine(k); });
}
const onlySold = () => { try { return localStorage.getItem('foodeats-only-sold') === '1'; } catch (e) { return false; } };

// 그날 표 한 줄 (⠿ 상품·옵션 칸을 끌면 다른 발주처로 옮겨짐)
function dayRowHtml(l) {
  const drag = state.products[l.key] ? `draggable="true" data-keys="${esc(JSON.stringify([l.key]))}" title="끌어서 다른 발주처로 옮기기"` : '';
  return `<tr class="${l.zero ? 'zero' : ''}">
        <td><div class="row-drag" ${drag}>${drag ? '<span class="grip">⠿</span>' : ''}<div><b>${esc(l.name)}</b> <span>${esc(l.option)}</span>${!l.zero && l.noData ? ' <span class="tag">원가 없음</span>' : ''}${l.coupang && Math.round(l.coupang) !== Math.round(l.price) ? `<div class="muted-txt">쿠팡 ${won(l.coupang)}</div>` : ''}</div></div></td>
        <td class="r">${lineIn(l.key, 'qty', l.qty || null, '0')}</td>
        <td class="r">${lineIn(l.key, 'price', l.price)}</td>
        <td class="r">${lineIn(l.key, 'cost', l.cost || null, '0')}</td>
        <td class="r">${won(l.costTotal)}</td>
        <td class="r">${lineIn(l.key, 'profit', l.unitProfit, '자동')}</td>
        <td class="r ${l.profit < 0 ? 'neg' : ''}">${won(l.profit)}${l.zero || l.useSheet ? '' : ' <small class="muted-txt">*</small>'}</td></tr>`;
}
// 발주처마다 한 칸씩: 미지정 → 발주처 순서. 보여줄 옵션이 없는 발주처는 아래에 작은 칸으로 모음
function dayGroupsHtml(rows, only) {
  const by = new Map([['', []], ...state.suppliers.map((s) => [s.id, []])]);
  rows.forEach((l) => by.get(sidOf(l.key)).push(l));
  let full = '', small = '';
  for (const [sid, ls] of by) {
    const name = sid ? esc(supName(sid)) : '📋 미지정';
    const shown = only ? ls.filter((l) => l.qty) : ls;
    if (!shown.length) {
      small += `<div class="day-group mini" data-sid="${esc(sid)}"><b>${name}</b><span>${ls.length ? `판매 없음 · 옵션 ${ls.length}개` : '여기로 끌어다 놓기'}</span></div>`;
      continue;
    }
    const sum = (f) => ls.reduce((s, l) => s + l[f], 0);
    const profit = sum('profit');
    full += `<section class="day-group ${sid ? '' : 'none'}" data-sid="${esc(sid)}">
      <div class="dg-head"><h4>${name}</h4>
        <div class="dg-sums"><span>수량 <b>${sum('qty').toLocaleString('ko-KR')}개</b></span>
          <span>발주금액 <b>${won(sum('costTotal'))}</b></span>
          <span>순수익 <b class="${profit < 0 ? 'neg' : 'pos'}">${won(profit)}</b></span></div></div>
      <div class="table-wrap"><table class="data day-table">
        <thead><tr><th>상품 · 옵션</th><th class="r">수량</th><th class="r">판매가</th><th class="r">단가 (도매가)</th><th class="r">발주금액</th><th class="r">개당 순이익</th><th class="r">순수익</th></tr></thead>
        <tbody>${shown.map(dayRowHtml).join('')}</tbody>
      </table></div></section>`;
  }
  return `<div class="day-groups">${full}</div>${small ? `<div class="day-empties">${small}</div>` : ''}`;
}

function renderDayDetail() {
  const el = $('#day-detail');
  const dt = new Date(selDate + 'T00:00');
  const label = `${dt.getFullYear()}년 ${dt.getMonth() + 1}월 ${dt.getDate()}일 (${'일월화수목금토'[dt.getDay()]})`;
  const c = calcDay(selDate) || emptyDay();
  const rows = dayRows(c);

  const mk = c.mk;
  el.innerHTML = `
    <div class="detail-head"><h2>${label}</h2>${c.fileName ? `<span class="hint">파일: ${esc(c.fileName)}</span>` : ''}</div>
    <div class="kpis">
      ${kpi('판매 수량', c.qty.toLocaleString('ko-KR') + '개')}
      ${kpi('매출 (내 판매가)', won(c.rev))}
      ${kpi('발주금액 (도매가)', won(c.cost))}
      ${kpi('판매 순이익' + (c.manualProfit ? ' ✎' : ''), won(c.salesProfit))}
      ${kpi('마케팅비', won(mk.total) + `<small class="muted-txt"> 광고 ${won(mk.ad)}${mk.bin ? ` · 빈박 ${won(mk.binCost + mk.reviewCost + mk.binComm)}` : ''}${mk.coffee || mk.sms ? ` · 커피·문자 ${won(mk.coffee + mk.sms)}` : ''}</small>`)}
      ${c.rolledTo
        ? kpi('최종 순이익', `→ ${mdLabel(c.rolledTo)}(월)<small class="muted-txt"> 주말이라 월요일에 합산</small>`, '', true)
        : kpi('최종 순이익' + (c.hasWeekend ? ' (주말 포함)' : ''), won(c.profit) + (c.hasWeekend ? `<small class="muted-txt"> 주말 마케팅비 −${won(c.weekendMk)}${c.weekendSales ? ` · 주말 판매 +${won(c.weekendSales)}` : ''}</small>` : ''), c.profit < 0 ? 'neg' : 'pos', true)}
    </div>
    ${c.manualProfit ? `<div class="alert warn">판매 순이익을 <b>장부</b>에서 직접 ${won(c.salesProfit)}으로 넣어 둬서 아래 표 합계(${won(c.gross)}) 대신 그 값을 써요.
      <button class="link" data-goto="ledger">장부에서 바꾸기 →</button></div>` : ''}
    ${c.missing ? `<div class="alert warn">순이익·원가가 없는 옵션이 ${c.missing}개 있어요. 아래 표에서 바로 넣거나 <button class="link" data-goto="settings">상품·원가 설정</button>에서 넣으세요.</div>` : ''}
    ${rows.length ? `
    <div class="table-top"><h3>📦 발주금액 · 순수익 <span class="muted-txt">(${rows.filter((r) => r.qty).length}개 옵션 판매 / 전체 ${rows.length}개)</span></h3>
      <label class="check"><input type="checkbox" id="only-sold" ${onlySold() ? 'checked' : ''} /><span>판매된 옵션만 보기</span></label></div>
    <p class="hint small dg-help">상품 이름 옆 <b>⠿</b>를 잡고 다른 발주처 칸으로 <b>끌어다 놓으면</b> 옮겨져요. 한 번 눌러서 발주처를 골라도 돼요.
      여기서 옮기면 <b>발주서 나누기 · 발주처 지정 · 발주처 정산</b>에도 똑같이 바뀌어요.</p>
    ${dayGroupsHtml(rows, onlySold())}
    <div class="day-total"><b>전체 합계</b>
      <div class="dg-sums"><span>수량 <b>${c.qty.toLocaleString('ko-KR')}개</b></span><span>발주금액 <b>${won(c.cost)}</b></span>
        <span>순수익 <b class="${c.gross < 0 ? 'neg' : 'pos'}">${won(c.gross)}</b></span></div></div>
    <p class="hint small">발주금액 = 단가(도매가) × 수량 · 순수익 = 개당 순이익 × 수량 · <b>수량이 없는 옵션은 0원</b>이에요.
      수량·판매가·단가·개당 순이익은 칸을 눌러 바로 고칠 수 있어요 (Enter 또는 다른 칸 누르면 저장). 엑셀을 넣은 날은 그 순간 값이 고정돼요.
      개당 순이익을 비우면 <b>판매가 − 수수료 ${esc(state.feeRate)}% − 단가</b>로 계산해요 (* 표시).</p>`
    : '<p class="empty-msg">상품이 아직 없어요. 엑셀을 한 번 넣으면 상품 목록이 생겨요.</p>'}
    <div class="detail-actions">
      ${c.lines.length ? '<button class="btn ghost" data-act="resnap">상품 설정의 이 날짜 금액으로 다시 맞추기</button>' : ''}
      ${state.days[selDate] ? '<button class="btn ghost danger" data-act="del-day">이 날 기록 지우기</button>' : ''}
    </div>`;
}

$('#day-detail').addEventListener('change', (e) => {
  if (e.target.id === 'only-sold') {
    try { localStorage.setItem('foodeats-only-sold', e.target.checked ? '1' : '0'); } catch (err) {}
    renderDayDetail();
    return;
  }
  const inp = e.target.closest('input[data-line]');
  if (!inp) return;
  const k = inp.dataset.line;
  const day = state.days[selDate] || (state.days[selDate] = {});
  if (!day.items) day.items = {};
  let v = day.items[k];
  if (!v) { // 수량이 없던 옵션에 직접 입력 → 지금 상품 설정 값으로 새 줄
    v = day.items[k] = snapshotLine(k, 0, 0);
    if (!(v.price > 0)) v.price = state.products[k]?.lastPrice || 0;
  } else if (!v.snap) { // 예전 기록이면 지금 값으로 고정한 뒤 고치기
    const l = calcLine(k, v, (Number(state.feeRate) || 0) / 100, selDate);
    v = day.items[k] = { snap: true, qty: l.qty, coupang: v.qty ? Math.round(v.revenue / v.qty) : 0, price: l.price, cost: l.cost, profit: l.unitProfit };
  }
  const f = inp.dataset.lf;
  const raw = inp.value.trim();
  if (f === 'profit') v.profit = raw === '' ? null : num(raw);
  else v[f] = num(raw);
  if (save()) toast('저장했어요');
  renderSales();
});
$('#day-detail').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[data-line]')) e.target.blur(); });

$('#day-detail').addEventListener('click', (e) => {
  const del = e.target.closest('button[data-del-line]');
  if (del) {
    if (!del.classList.contains('confirm')) { del.classList.add('confirm'); del.textContent = '빼기?'; return; }
    delete state.days[selDate]?.items?.[del.dataset.delLine];
    save(); renderSales();
    return;
  }
  const rs = e.target.closest('button[data-act="resnap"]');
  if (rs) {
    const day = state.days[selDate];
    for (const [k, v] of Object.entries(day.items || {})) {
      const qty = Number(v.qty) || 0;
      const coupangRev = v.snap ? (v.coupang || 0) * qty : v.revenue;
      day.items[k] = snapshotLine(k, qty, coupangRev);
    }
    if (save()) toast('상품 설정의 판매가·원가·순이익으로 다시 맞췄어요');
    renderSales();
    return;
  }
  const b = e.target.closest('button[data-act="del-day"]');
  if (!b) return;
  if (!b.classList.contains('confirm')) {
    b.classList.add('confirm');
    b.textContent = '한 번 더 누르면 지워져요';
    setTimeout(() => { if (b.isConnected) { b.classList.remove('confirm'); b.textContent = '이 날 기록 지우기'; } }, 4000);
    return;
  }
  delete state.days[selDate];
  save();
  toast(`${selDate} 기록을 지웠어요`);
  renderSales();
});

/* =========================================================
   장부 (마진 계산기 '11월 장부' 시트와 같은 모양)
   날짜 | 광고비 | 광고비 부가세 | 빈박 건수 | 빈박비 | 리뷰비 | 쿠팡 빈박수수료 | 마케팅 총액 | 판매 순수익 | 최종 순수익 | 빈박 상품 | 단가 | 쿠팡에 묶인 돈
   ========================================================= */
let ledgerMonth = new Date(); ledgerMonth.setDate(1);

function ledgerRowHtml(d) {
  const day = state.days[d] || {};
  const L = day.ledger || {};
  const c = calcDay(d);
  const mk = calcMarketing(day);
  const autoProfit = c ? c.gross : 0;
  const final = c ? c.profit : 0;
  const finalHtml = !c ? '-'
    : c.rolledTo ? `<span class="muted-txt">→ ${mdLabel(c.rolledTo)}(월) 합산</span>`
    : won(final) + (c.hasWeekend ? `<div class="muted-txt">주말 마케팅 −${won(c.weekendMk)} 포함</div>` : '');
  const finalCls = !c || c.rolledTo ? '' : (final < 0 ? 'neg' : 'pos');
  const dt = new Date(d + 'T00:00');
  const dow = '일월화수목금토'[dt.getDay()];
  const v = (x) => (x ? won(x) : '-');
  const inp = (f, val, ph = '', type = 'number') => `<input type="${type}" class="cell-in" data-d="${d}" data-lg="${f}" value="${hasVal(val) && val !== 0 ? esc(val) : ''}" placeholder="${esc(ph)}" />`;
  return `<tr data-row="${d}" class="${d === ymd(new Date()) ? 'today-row' : ''} ${dt.getDay() === 0 ? 'sun' : ''} ${d === selDate ? 'sel-row' : ''}">
    <td class="nowrap"><b>${dt.getMonth() + 1}/${dt.getDate()}</b> <span class="muted-txt">${dow}</span></td>
    <td>${inp('ad', day.ad)}</td>
    <td class="r" data-c="adVat">${v(mk.adVat)}</td>
    <td>${inp('bin', L.bin)}</td>
    <td class="r" data-c="binCost">${v(mk.binCost)}</td>
    <td class="r" data-c="reviewCost">${v(mk.reviewCost)}</td>
    <td class="r" data-c="binComm">${v(mk.binComm)}</td>
    <td>${inp('coffee', L.coffee)}</td>
    <td>${inp('sms', L.sms)}</td>
    <td class="r strong" data-c="total">${v(mk.total)}</td>
    <td class="${manualProfitOf(L) ? 'manual' : ''}">${inp('profit', L.profit, autoProfit ? Math.round(autoProfit).toLocaleString('ko-KR') : '')}</td>
    <td class="r strong ${finalCls}" data-c="final">${finalHtml}</td>
    <td>${inp('binName', L.binName, '', 'text')}</td>
    <td>${inp('binPrice', L.binPrice)}</td>  </tr>`;
}

function renderLedger() {
  const y = ledgerMonth.getFullYear(), m = ledgerMonth.getMonth();
  $('#ledger-title').textContent = `${y}년 ${m + 1}월 장부`;
  const cfg = ledgerCfg();
  $('#bin-fee').value = cfg.binFee;
  $('#review-fee').value = cfg.reviewFee;
  const n = new Date(y, m + 1, 0).getDate();
  const dates = Array.from({ length: n }, (_, i) => `${y}-${pad(m + 1)}-${pad(i + 1)}`);
  $('#ledger-body').innerHTML = dates.map(ledgerRowHtml).join('');
  renderLedgerTotals();
}

function renderLedgerTotals() {
  const y = ledgerMonth.getFullYear(), m = ledgerMonth.getMonth();
  const n = new Date(y, m + 1, 0).getDate();
  const t = { ad: 0, adVat: 0, bin: 0, binCost: 0, reviewCost: 0, binComm: 0, coffee: 0, sms: 0, total: 0, sales: 0, final: 0 };
  for (let i = 1; i <= n; i++) {
    const d = `${y}-${pad(m + 1)}-${pad(i)}`;
    const c = calcDay(d);
    if (!c) continue;
    const mk = c.mk;
    t.ad += mk.adRaw; t.adVat += mk.adVat; t.bin += mk.bin; t.binCost += mk.binCost; t.reviewCost += mk.reviewCost;
    t.binComm += mk.binComm; t.coffee += mk.coffee; t.sms += mk.sms; t.total += mk.total; t.sales += c.salesProfit; t.final += c.profit;
  }
  $('#ledger-foot').innerHTML = `<tr><td>합계</td><td class="r">${won(t.ad)}</td><td class="r">${won(t.adVat)}</td><td class="r">${t.bin}건</td>
    <td class="r">${won(t.binCost)}</td><td class="r">${won(t.reviewCost)}</td><td class="r">${won(t.binComm)}</td>
    <td class="r">${won(t.coffee)}</td><td class="r">${won(t.sms)}</td><td class="r">${won(t.total)}</td>
    <td class="r">${won(t.sales)}</td><td class="r ${t.final < 0 ? 'neg' : 'pos'}">${won(t.final)}</td><td></td><td></td></tr>`;
  $('#ledger-summary').innerHTML = `
    ${kpi('광고비 (부가세 포함)', won(t.ad + t.adVat))}
    ${kpi('빈박·리뷰비·빈박수수료', won(t.binCost + t.reviewCost + t.binComm))}
    ${kpi('커피쿠폰·문자충전', won(t.coffee + t.sms))}
    ${kpi('마케팅비용 합계', won(t.total))}
    ${kpi('판매 순수익 합계', won(t.sales))}    ${kpi('최종 순수익', won(t.final), t.final < 0 ? 'neg' : 'pos', true)}`;
  renderLedgerCalendar(); // 장부에 입력하면 달력도 바로 바뀜
}

// 장부 위 달력
function renderLedgerCalendar() {
  const el = $('#ledger-calendar');
  if (!el) return;
  el.innerHTML = calendarHtml(ledgerMonth.getFullYear(), ledgerMonth.getMonth()).html;
  const box = $('#ledger-day');
  const dt = new Date(selDate + 'T00:00');
  const inMonth = dt.getFullYear() === ledgerMonth.getFullYear() && dt.getMonth() === ledgerMonth.getMonth();
  if (!inMonth) { box.innerHTML = '<p class="hint small">달력에서 날짜를 누르면 그 날 장부 줄로 이동해요.</p>'; return; }
  const label = `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${'일월화수목금토'[dt.getDay()]})`;
  const c = calcDay(selDate);
  if (!c) {
    box.innerHTML = `<h3>${label}</h3><p class="hint small">아직 기록이 없어요. 아래 장부 줄에 바로 입력하세요.</p>`;
    return;
  }
  box.innerHTML = `<h3>${label}</h3>
    <div class="ld-row"><span>마케팅 총액</span><b>${won(c.mk.total)}</b></div>
    <div class="ld-row"><span>판매 순수익${c.manualProfit ? ' ✎' : ''}</span><b>${won(c.salesProfit)}</b></div>
    ${c.hasWeekend ? `<div class="ld-row"><span>주말 마케팅비</span><b class="neg">−${won(c.weekendMk)}</b></div>` : ''}
    <div class="ld-row big"><span>최종 순수익</span>${c.rolledTo
      ? `<b class="muted-txt">→ ${mdLabel(c.rolledTo)}(월) 합산</b>`
      : `<b class="${c.profit < 0 ? 'neg' : 'pos'}">${won(c.profit)}</b>`}</div>
    <button class="btn ghost sm" data-goto="sales">판매·순이익에서 상품별 보기 →</button>`;
}
$('#ledger-calendar').addEventListener('click', (e) => {
  const cell = e.target.closest('.cell[data-date]');
  if (!cell) return;
  selDate = cell.dataset.date;
  renderLedgerCalendar();
  document.querySelectorAll('#ledger-body tr.sel-row').forEach((r) => r.classList.remove('sel-row'));
  const tr = document.querySelector(`#ledger-body tr[data-row="${selDate}"]`);
  if (tr) {
    tr.classList.add('sel-row');
    tr.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => tr.querySelector('input')?.focus({ preventScroll: true }), 400);
  }
});

function refreshLedgerRow(d, linked) {
  // 토·일을 고치면 다음 월요일 최종 순수익도 바뀌니까 같이 새로 그림
  if (!linked) { const w = dowOf(d); if (w === 6) refreshLedgerRow(addDays(d, 2), true); if (w === 0) refreshLedgerRow(addDays(d, 1), true); }
  const tr = document.querySelector(`#ledger-body tr[data-row="${d}"]`);
  if (!tr) return;
  const tmp = document.createElement('tbody');
  tmp.innerHTML = ledgerRowHtml(d);
  const fresh = tmp.firstElementChild;
  // 입력칸은 그대로 두고 계산된 칸만 바꿔서, 다음 칸으로 넘어가도 커서가 안 사라지게
  fresh.querySelectorAll('[data-c]').forEach((cell) => {
    const old = tr.querySelector(`[data-c="${cell.dataset.c}"]`);
    if (old) { old.innerHTML = cell.innerHTML; old.className = cell.className; }
  });
  const pIn = tr.querySelector('input[data-lg="profit"]'), fIn = fresh.querySelector('input[data-lg="profit"]');
  if (pIn && fIn) { pIn.placeholder = fIn.placeholder; pIn.parentElement.className = fIn.parentElement.className; }
  renderLedgerTotals();
}

$('#ledger-body').addEventListener('change', (e) => {
  const inp = e.target.closest('input[data-lg]');
  if (!inp) return;
  const d = inp.dataset.d, f = inp.dataset.lg;
  const day = state.days[d] || (state.days[d] = {});
  const L = day.ledger || (day.ledger = {});
  const raw = inp.value.trim();
  if (f === 'ad') day.ad = num(raw);
  else if (f === 'binName') L.binName = raw;
  else if (f === 'profit') L.profit = raw === '' || !num(raw) ? null : num(raw);
  else L[f] = num(raw);
  save();
  refreshLedgerRow(d);
});
$('#ledger-body').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[data-lg]')) e.target.blur(); });
$('#ledger-prev').addEventListener('click', () => { ledgerMonth = new Date(ledgerMonth.getFullYear(), ledgerMonth.getMonth() - 1, 1); renderLedger(); });
$('#ledger-next').addEventListener('click', () => { ledgerMonth = new Date(ledgerMonth.getFullYear(), ledgerMonth.getMonth() + 1, 1); renderLedger(); });
['bin-fee', 'review-fee'].forEach((id) => $('#' + id).addEventListener('change', (e) => {
  state.ledgerCfg = Object.assign(ledgerCfg(), { [id === 'bin-fee' ? 'binFee' : 'reviewFee']: num(e.target.value) });
  if (save()) toast('저장했어요');
  renderLedger();
}));

// 마진 계산기의 장부 시트 불러오기 (시트 이름에 '장부'가 들어간 시트, 없으면 2번 시트)
function toYmd(v) {
  if (typeof v === 'number' && v > 30000 && v < 80000) { // 엑셀 날짜 숫자
    const d = new Date(Math.round((v - 25569) * 86400000));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const m = String(v ?? '').trim().match(/^(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(y, mo - 1, d);
  if (dt.getMonth() !== mo - 1) return null; // 11.31 같은 없는 날짜
  return `${y}-${pad(mo)}-${pad(d)}`;
}
async function importLedger(file) {
  let wb;
  try { wb = XLSX.read(await file.arrayBuffer(), { type: 'array' }); }
  catch (e) { throw new Error('마진 계산기 파일을 열 수 없어요.'); }
  const name = wb.SheetNames.find((n) => n.includes('장부')) || wb.SheetNames[1];
  if (!name) throw new Error('장부 시트를 찾지 못했어요.');
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
  let hi = -1;
  for (let i = 0; i < Math.min(20, aoa.length); i++) {
    const t = aoa[i].map(tclean);
    if (t.includes('광고비') && t.includes('순수익')) { hi = i; break; }
  }
  if (hi < 0) throw new Error(`'${name}' 시트에서 광고비·순수익 제목줄을 찾지 못했어요.`);
  const t = aoa[hi].map(tclean);
  const iProfit = t.indexOf('순수익');
  const after = (h) => { const i = t.indexOf(h, iProfit + 1); return i >= 0 ? i : -1; };
  const c = {
    ad: t.indexOf('광고비'), profit: iProfit,
    bin: after('빈박'), binFee: after('빈박비'), reviewFee: after('리뷰비'),
    binName: after('상품명'), binPrice: after('단가'),
  };
  const val = (r, i) => (i >= 0 ? r[i] : '');
  let n = 0, cfgSet = false;
  for (const r of aoa.slice(hi + 1)) {
    const d = r.slice(0, 3).map(toYmd).find(Boolean);
    if (!d) continue;
    const ad = num(val(r, c.ad)), bin = num(val(r, c.bin)), profit = val(r, c.profit);
    const binName = String(val(r, c.binName) ?? '').trim(), binPrice = num(val(r, c.binPrice));
    if (!cfgSet && (num(val(r, c.binFee)) || num(val(r, c.reviewFee)))) {
      state.ledgerCfg = Object.assign(ledgerCfg(), { binFee: num(val(r, c.binFee)) || ledgerCfg().binFee, reviewFee: num(val(r, c.reviewFee)) || ledgerCfg().reviewFee });
      cfgSet = true;
    }
    if (!ad && !bin && !num(profit) && !binName) continue;
    const day = state.days[d] || (state.days[d] = {});
    const L = day.ledger || (day.ledger = {});
    day.ad = ad;
    L.bin = bin;
    L.binName = binName;
    L.binPrice = binPrice;
    L.profit = num(profit) ? Math.round(num(profit)) : (L.profit ?? null);
    n++;
  }
  if (!n) throw new Error('불러올 날짜 줄이 없어요.');
  save();
  return { n, name };
}
setupDrop('drop-ledger', 'file-ledger', async (file) => {
  try {
    const { n, name } = await importLedger(file);
    toast(`'${name}' 시트에서 ${n}일치 장부를 불러왔어요`);
    renderLedger();
  } catch (e) { toast(e.message, true); }
});

/* =========================================================
   상품·원가 설정
   ========================================================= */
// 지금 고치는 금액이 적용될 날짜
const rateSel = { mode: 'open', from: '', to: '', touched: false };
let ratePending = new Map(); // 방금 고친 것: key → Set(칸) (이미 넣은 판매 기록에도 적용할지 물어볼 때 씀)
function ratePeriod() {
  const today = ymd(new Date());
  if (!rateSel.touched && rateSel.from !== today) { rateSel.from = rateSel.to = today; ratePending = new Map(); renderRateBar(); }
  return { from: rateSel.from, to: rateSel.mode === 'event' ? rateSel.to : null };
}
const periodLabel = (from, to) => { // 올해가 아니면 연도까지
  const f = (d) => (d.slice(0, 4) === String(new Date().getFullYear()) ? '' : d.slice(0, 4) + '/') + mdLabel(d);
  return to ? (from === to ? `${f(from)} 하루` : `${f(from)}~${f(to)}`) : `${f(from)}부터`;
};
const ownRate = (p, { from, to }) => (p.rates || []).find((r) => r.from === from && (r.to || null) === to);
// 화면에 보여줄 금액: 고른 날짜 기준. 행사 기간이면 따로 넣은 칸만 행사 금액, 나머지는 원래 금액
function rateView(k, per) {
  const base = rateAt(k, per.from, true);
  const own = per.to ? ownRate(state.products[k], per) : null;
  const v = { ...base };
  if (own) RATE_F.forEach((f) => { if (f in own) v[f] = own[f]; });
  return { v, base, own };
}
function setRate(k, f, val, per = ratePeriod()) {
  const p = state.products[k];
  if (!p) return;
  const rs = p.rates || (p.rates = []);
  let r = ownRate(p, per);
  if (r) rs.splice(rs.indexOf(r), 1); else r = { from: per.from, to: per.to };
  if (per.to && val === null) delete r[f]; // 행사 금액을 비우면 원래 금액으로
  else r[f] = val;
  if (RATE_F.some((x) => x in r)) rs.push(r); // 나중에 저장한 행사가 우선이라 맨 뒤로
  if (!rs.length) delete p.rates;
}
function markPending(k, f) {
  if (!ratePending.has(k)) ratePending.set(k, new Set());
  ratePending.get(k).add(f);
}

// 이미 넣은 판매 기록 중, 방금 고친 금액과 다른 줄
function pendingHits() {
  const { from, to } = ratePeriod();
  const hits = [];
  for (const [d, day] of Object.entries(state.days || {})) {
    if (d < from || (to && d > to) || !day?.items) continue;
    for (const [k, fs] of ratePending) {
      const v = day.items[k];
      if (!v?.snap || !state.products[k]) continue;
      const r = rateAt(k, d);
      for (const f of fs) {
        if (f === 'price' && !(Number(r.price) > 0)) continue;
        const nv = f === 'profit' ? (hasVal(r.profit) ? Number(r.profit) : null) : Number(r[f]) || 0;
        if (nv !== (f === 'profit' && !hasVal(v.profit) ? null : Number(v[f]) || 0)) hits.push({ d, v, f, nv });
      }
    }
  }
  return hits;
}
function renderRateApply() {
  const hits = pendingHits();
  const days = [...new Set(hits.map((h) => h.d))].sort();
  $('#rate-apply').innerHTML = days.length ? `<div class="alert warn">이미 판매를 넣은 날(${days.slice(0, 5).map(mdLabel).join(', ')}${days.length > 5 ? ` 외 ${days.length - 5}일` : ''})은 <b>예전 금액 그대로</b>예요.
    방금 고친 금액을 그 날에도 넣을까요? <span class="muted-txt">(그 날 표에서 직접 고친 금액도 바뀌어요)</span>
    <div class="inline"><button class="btn sm" data-rate="apply">${days.length}일 기록에도 적용</button><button class="btn ghost sm" data-rate="keep">그대로 두기</button></div></div>` : '';
}

function renderRateBar() {
  const { mode, from, to } = rateSel;
  document.querySelectorAll('#rate-bar [data-rate-mode]').forEach((b) => b.classList.toggle('on', b.dataset.rateMode === mode));
  $('#rate-from').value = from;
  $('#rate-to').value = to;
  $('#rate-to-wrap').hidden = mode !== 'event';
  $('#rate-from-label').textContent = mode === 'event' ? '행사 시작' : '적용 시작';
  $('#rate-help').innerHTML = mode === 'event'
    ? `아래에서 고치는 금액은 <b>${periodLabel(from, to)}</b>에만 적용되고, 끝나면 <b>자동으로 원래 금액</b>으로 돌아가요. 초록색 칸이 행사 금액이에요. 칸을 비우면 원래 금액을 써요.`
    : `아래에서 고치는 금액은 <b>${periodLabel(from, null)} 계속</b> 적용돼요. 그 전 날짜 금액은 바뀌지 않아요.`;
  const evs = new Map();
  for (const p of Object.values(state.products)) for (const r of p.rates || []) if (r.to) { const id = r.from + '|' + r.to; evs.set(id, (evs.get(id) || 0) + 1); }
  $('#rate-events').innerHTML = evs.size ? '<span class="muted-txt">저장된 행사</span> ' + [...evs.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 12)
    .map(([id, n]) => { const [a, b] = id.split('|'); return `<button class="rate-chip ${mode === 'event' && a === from && b === to ? 'on' : ''}" data-ev="${id}">🏷️ ${periodLabel(a, b)} <small>${n}개 옵션</small></button>`; }).join('') : '';
}

const rateMoney = (r) => [['price', '판매'], ['cost', '원가'], ['profit', '순익']].filter(([f]) => f in r)
  .map(([f, n]) => `${n} ${hasVal(r[f]) ? Math.round(r[f]).toLocaleString('ko-KR') : '없음'}`).join(' · ');
// 옵션 아래: 지금 고른 날짜에 걸린 행사 + 저장된 날짜별 금액 목록
function rateNoteHtml(k, per) {
  const p = state.products[k];
  const rs = (p.rates || []).map((r, i) => ({ r, i }));
  if (!rs.length) return '';
  const ev = per.to ? null : rs.filter(({ r }) => r.to && r.from <= per.from && per.from <= r.to).pop();
  const first = RATE_F.some((f) => !emptyRate(f, p[f])) && rs.some(({ r }) => !r.to);
  return `${ev ? `<div class="rate-now">🏷️ ${periodLabel(ev.r.from, ev.r.to)} 행사 중 · ${rateMoney(ev.r)}</div>` : ''}
    <details class="rate-log"><summary>📅 날짜별 금액 ${rs.length}개</summary>
      ${first ? `<div><b>처음 금액</b> ${rateMoney({ price: p.price, cost: p.cost, profit: p.profit })}</div>` : ''}
      ${rs.sort((a, b) => (a.r.from < b.r.from ? -1 : 1)).map(({ r, i }) => `<div><b>${r.to ? '🏷️ ' : ''}${periodLabel(r.from, r.to)}</b> ${rateMoney(r)} <button class="link sm" data-rate-del="${i}">지우기</button></div>`).join('')}
    </details>`;
}
// 판매가·원가만 바꾸고 개당 순이익은 그대로일 때: 바뀐 만큼 계산해서 알려주기
function profitHintHtml(k, per) {
  const p = state.products[k];
  const own = ownRate(p, per);
  if (!own || 'profit' in own || !('price' in own || 'cost' in own)) return '';
  const rest = { ...p, rates: (p.rates || []).filter((r) => r !== own) };
  const old = rateOf(rest, per.from, true);
  if (!hasVal(old.profit)) return '';
  const fee = (Number(state.feeRate) || 0) / 100;
  const oldPrice = Number(old.price) > 0 ? Number(old.price) : null;
  const dPrice = Number(own.price) > 0 && oldPrice ? own.price - oldPrice : 0;
  const dCost = 'cost' in own && Number(old.cost) > 0 ? own.cost - old.cost : 0;
  const v = Math.round(Number(old.profit) + dPrice * (1 - fee) - dCost);
  return v === Math.round(old.profit) ? '' : `<div class="rate-hint">바뀐 금액으로는 <b>${won(v)}</b> <button class="link sm" data-rate-profit="${v}">넣기</button></div>`;
}
// 한 줄만 다시 맞추기 (입력 중인 칸의 커서가 사라지지 않게 표 전체를 다시 그리지 않음)
function updateRateRow(tr) {
  const k = tr.dataset.key, per = ratePeriod();
  const { v, own } = rateView(k, per);
  RATE_F.forEach((f) => {
    const inp = tr.querySelector(`[data-f="${f}"]`);
    inp.value = f === 'profit' ? (v.profit ?? '') : (Number(v[f]) > 0 ? v[f] : '');
    inp.classList.toggle('need', f !== 'price' && emptyRate(f, v[f]));
    inp.classList.toggle('event', !!own && f in own);
  });
  const wasOpen = tr.querySelector('.rate-log')?.open;
  tr.querySelector('.rate-note').innerHTML = rateNoteHtml(k, per);
  if (wasOpen && tr.querySelector('.rate-log')) tr.querySelector('.rate-log').open = true;
  tr.querySelector('.profit-hint').innerHTML = profitHintHtml(k, per);
}

$('#rate-bar').addEventListener('click', (e) => {
  const m = e.target.closest('[data-rate-mode]');
  const ev = e.target.closest('[data-ev]');
  if (!m && !ev) return;
  if (m) rateSel.mode = m.dataset.rateMode;
  if (ev) { rateSel.mode = 'event'; [rateSel.from, rateSel.to] = ev.dataset.ev.split('|'); rateSel.touched = true; }
  if (rateSel.to < rateSel.from) rateSel.to = rateSel.from;
  ratePending = new Map();
  renderSettings();
});
$('#rate-bar').addEventListener('change', (e) => {
  const v = e.target.value;
  if (!v) { renderRateBar(); return; }
  if (e.target.id === 'rate-from') { rateSel.from = v; if (rateSel.to < v) rateSel.to = v; }
  if (e.target.id === 'rate-to') { rateSel.to = v; if (rateSel.from > v) rateSel.from = v; }
  rateSel.touched = true;
  ratePending = new Map();
  renderSettings();
});
$('#rate-apply').addEventListener('click', (e) => {
  const b = e.target.closest('[data-rate]');
  if (!b) return;
  if (b.dataset.rate === 'apply') {
    const hits = pendingHits();
    hits.forEach((h) => { h.v[h.f] = h.nv; });
    if (save()) toast(`${new Set(hits.map((h) => h.d)).size}일 판매 기록에 새 금액을 넣었어요`);
  }
  ratePending = new Map();
  renderRateApply();
});

function renderSettings() {
  const per = ratePeriod();
  renderRateBar();
  renderRateApply();
  $('#fee-rate').value = state.feeRate;
  renderMarginBox('#margin-review');
  const q = norm($('#product-filter').value);
  const all = Object.keys(state.products);
  const keys = excelOrder(all
    .filter((k) => { const p = state.products[k]; return !q || norm(p.name + p.option + supName(sidOf(k)) + (p.optionId || '')).includes(q); }));
  updateCount();
  for (const k of [...checked]) if (!state.products[k]) checked.delete(k);
  visibleKeys = keys;
  renderBulkBar();
  const tb = $('#product-body');
  if (!all.length) {
    tb.innerHTML = `<tr><td colspan="8" class="empty-msg">아직 상품이 없어요. 발주서 나누기나 판매·순이익에서 엑셀을 한 번 넣으면 자동으로 채워져요.</td></tr>`;
    return;
  }
  if (!keys.length) { tb.innerHTML = `<tr><td colspan="8" class="empty-msg">검색 결과가 없어요.</td></tr>`; return; }
  const opts = (sel) => `<option value="">미지정</option>` + state.suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  const numIn = (f, v, need, own) => `<input type="number" data-f="${f}" value="${hasVal(v) ? v : ''}" step="10" placeholder="-" class="${need ? 'need' : ''} ${own && f in own ? 'event' : ''}" />`;
  tb.innerHTML = keys.map((k) => {
    const p = state.products[k];
    const sid = sidOf(k);
    const { v, own } = rateView(k, per);
    return `<tr data-key="${esc(k)}" class="${checked.has(k) ? 'checked' : ''}">
      <td class="chk"><input type="checkbox" data-chk ${checked.has(k) ? 'checked' : ''} aria-label="선택" /></td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.option)}${p.mref ? `<div class="muted-txt">📊 마진표 ${p.mref.row}행 · ${esc(p.mref.name)}${p.mref.opt ? ' ' + esc(p.mref.opt) : ''} ${esc(p.mref.kg ?? '')}${p.mref.kg !== '' && p.mref.kg != null ? 'kg' : ''}</div>` : ''}<div class="rate-note">${rateNoteHtml(k, per)}</div></td>
      <td><select data-f="sid" class="${sid ? '' : 'need'}">${opts(sid)}</select></td>
      <td>${numIn('price', Number(v.price) > 0 ? v.price : null, false, own)}${!hasVal(v.price) && p.lastPrice ? `<div class="muted-txt">쿠팡 ${won(p.lastPrice)}</div>` : ''}</td>
      <td>${numIn('cost', Number(v.cost) > 0 ? v.cost : null, !(Number(v.cost) > 0), own)}</td>
      <td>${numIn('profit', v.profit, !hasVal(v.profit), own)}<div class="profit-hint">${profitHintHtml(k, per)}</div></td>
      <td><button class="icon-btn" data-act="del" title="이 옵션 지우기">✕</button></td></tr>`;
  }).join('');
}
function updateCount() {
  const ks = Object.keys(state.products);
  const today = ymd(new Date());
  const noSup = ks.filter((k) => !sidOf(k)).length;
  const noProfit = ks.filter((k) => !hasVal(rateAt(k, today).profit)).length;
  $('#product-count').textContent = ks.length ? `옵션 ${ks.length}개 · 발주처 미지정 ${noSup}개 · 순이익 미입력 ${noProfit}개` : '';
}

$('#product-body').addEventListener('change', (e) => {
  const inp = e.target.closest('[data-f]');
  if (!inp) return;
  const tr = inp.closest('tr');
  const k = tr.dataset.key, p = state.products[k];
  if (!p) return;
  const f = inp.dataset.f;
  if (f === 'sid') {
    p.sid = inp.value;
    inp.classList.toggle('need', !p.sid);
    if (save()) toast('저장했어요');
    updateCount();
    return;
  }
  const raw = inp.value.trim(); // 적용 날짜가 어제에서 오늘로 넘어가며 화면이 바뀌기 전에 읽어 둠
  setRate(k, f, raw === '' ? null : num(raw)); // 비우면 '없음' (행사 기간이면 원래 금액으로)
  afterRate([[k, f]]);
});
// 금액을 저장한 뒤: 저장 · 바뀐 줄 · 행사 목록 · '이미 넣은 날에도 적용' 안내
function afterRate(pairs, msg) {
  const per = ratePeriod();
  pairs.forEach(([k, f]) => markPending(k, f));
  if (save()) toast(msg || `${periodLabel(per.from, per.to)} 금액으로 저장했어요`);
  const keys = new Set(pairs.map(([k]) => k));
  document.querySelectorAll('#product-body tr[data-key]').forEach((tr) => { if (keys.has(tr.dataset.key)) updateRateRow(tr); });
  renderRateBar();
  renderRateApply();
  updateCount();
}
$('#product-body').addEventListener('click', (e) => {
  const k = e.target.closest('tr')?.dataset.key;
  const h = e.target.closest('[data-rate-profit]');
  if (h) { setRate(k, 'profit', num(h.dataset.rateProfit)); afterRate([[k, 'profit']]); return; }
  const del = e.target.closest('[data-rate-del]');
  if (!del) return;
  if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = '정말 지울까요?'; return; }
  const p = state.products[k];
  p.rates.splice(Number(del.dataset.rateDel), 1);
  if (!p.rates.length) delete p.rates;
  if (save()) toast('이 날짜 금액을 지웠어요 (이미 넣은 판매 기록은 그대로예요)');
  updateRateRow(del.closest('tr'));
  renderRateBar();
  updateCount();
});

/* ---------- 마진 계산기 불러오기 ----------
   1번 시트: B 상품명 · C 옵션 · D kg · E 도매가(=원가) · F 판매가 · L 순수익
   (제목줄에서 칸 이름을 먼저 찾고, 못 찾으면 위 열 위치를 씀) */
const KG_RE = /(\d+(?:\.\d+)?)\s*kg/i;
const kgOf = (s) => {
  if (typeof s === 'number') return s;
  const t = String(s ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = t.match(KG_RE);
  return m ? Number(m[1]) : null;
};

// 원가 양식 읽기 (마진 계산기 1번 시트, 또는 상품명·원가·순수익 칸이 있는 다른 양식)
const NAME_H = ['상품명', '품목명', '제품명', '품명', '품목', '상품', '등록상품명'];
const OPT_H = ['옵션', '옵션명', '등록옵션명', '규격'];
const KG_H = ['kg', '중량', '키로수', '용량'];
const COST_H = ['도매가', '원가', '매입가', '공급가', '입고가', '단가'];
const PRICE_H = ['판매가', '판매단가', '옵션판매가'];
const PROFIT_H = ['순수익', '순이익', '개당순수익', '개당순이익', '마진', '이익'];

async function parseMargin(file) {
  let wb;
  try { wb = XLSX.read(await file.arrayBuffer(), { type: 'array' }); }
  catch (e) { throw new Error('양식 파일을 열 수 없어요.'); }
  const fee = (Number(state.feeRate) || 0) / 100;
  for (const sheet of wb.SheetNames.slice(0, 3)) {
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: true });
    // 제목줄: 상품명 칸 + (원가·판매가·순수익 중 하나)가 있는 줄
    let hi = -1;
    for (let i = 0; i < Math.min(20, aoa.length); i++) {
      const t = aoa[i].map(tclean);
      const hasName = t.some((c) => NAME_H.includes(c) || c.startsWith('상품명'));
      const hasNum = t.some((c) => [...COST_H, ...PRICE_H, ...PROFIT_H].some((h) => c.startsWith(h)));
      if (hasName && hasNum) { hi = i; break; }
    }
    const t = hi >= 0 ? aoa[hi].map(tclean) : [];
    const exact = (list) => t.findIndex((h) => list.includes(h));
    const starts = (list, not = []) => t.findIndex((h) => list.some((x) => h.startsWith(x)) && !not.some((x) => h.startsWith(x)));
    const pick = (...idx) => { const v = idx.find((i) => i >= 0); return v === undefined ? -1 : v; };
    const c = hi >= 0 ? {
      name: pick(exact(NAME_H), starts(['상품명'])),
      opt: pick(exact(OPT_H)),
      kg: pick(exact(KG_H)),
      cost: pick(starts(['도매가', '원가', '매입가', '공급가', '입고가']), exact(['단가'])),
      price: pick(starts(PRICE_H, ['쿠폰'])),
      profit: pick(exact(PROFIT_H), starts(['순수익', '순이익'], ['진짜', '아이템'])),
    } : { name: 1, opt: 2, kg: 3, cost: 4, price: 5, profit: 11 }; // 제목줄을 못 찾으면 마진 계산기 칸 위치
    if (c.name < 0) continue;
    const get = (r, i) => (i >= 0 ? r[i] : '');
    const rows = [];
    aoa.forEach((r, i) => {
      if (i <= hi) return;
      let name = String(get(r, c.name) ?? '').trim();
      if (!name) return;
      const price = num(get(r, c.price)), cost = num(get(r, c.cost));
      const hasProfit = c.profit >= 0 && String(get(r, c.profit)).trim() !== '';
      if (!price && !cost && !hasProfit) return;
      let kg = kgOf(get(r, c.kg));
      const opt = String(get(r, c.opt) ?? '').trim();
      const km = name.match(KG_RE);
      if (km) { if (kg == null) kg = Number(km[1]); name = name.replace(KG_RE, '').trim(); }
      if (kg == null && opt) kg = kgOf(opt);
      // 순수익 칸이 없으면 판매가 − 수수료 − 원가로 계산
      const profit = hasProfit ? Math.round(num(get(r, c.profit))) : Math.round(price - price * fee - cost);
      rows.push({ row: i + 1, name, opt, kg: kg ?? '', cost, price, profit, calc: !hasProfit });
    });
    if (rows.length) return { fileName: file.name, sheet, rows };
  }
  throw new Error('양식에서 상품명과 원가·순수익 칸을 찾지 못했어요. 제목줄에 "상품명", "원가(또는 도매가)", "순수익" 같은 이름이 있는지 확인해 주세요.');
}

// 쿠팡 옵션 하나에 맞는 양식 줄 후보들 (상품 이름이 서로 들어 있고 kg이 같은 줄)
function marginCandidates(p, rows) {
  const pn = tclean(p.name);
  const pk = kgOf(p.option) ?? kgOf(p.name);
  return rows.filter((r) => {
    const rn = tclean(r.name);
    if (!rn || !(pn.includes(rn) || rn.includes(pn))) return false;
    if (pk != null && r.kg !== '' && Number(r.kg) !== pk) return false;
    return true;
  });
}
function suggestRow(p, cands) {
  if (!cands.length) return null;
  const po = tclean(p.name + p.option);
  const score = (r) => (tclean(r.name) === tclean(p.name) ? 4 : 0) + (r.opt && tclean(r.opt) === tclean(p.option) ? 4 : 0)
    + (r.opt && po.includes(tclean(r.opt)) ? 2 : 0) + (p.lastPrice && r.price === p.lastPrice ? 3 : 0) + (r.kg !== '' ? 1 : 0);
  return [...cands].sort((a, b) => score(b) - score(a) || b.row - a.row)[0]; // 같으면 아래쪽(최신) 줄
}
const rowLabel = (r) => `${r.row}행 · ${r.name}${r.opt ? ' ' + r.opt : ''} ${r.kg}${r.kg !== '' ? 'kg' : ''} · 판매 ${Math.round(r.price).toLocaleString('ko-KR')} · 원가 ${Math.round(r.cost).toLocaleString('ko-KR')} · 순익 ${r.profit.toLocaleString('ko-KR')}`;

// 매칭 결과표는 두 곳에서 씀: 상품·원가 설정(#margin-review), 판매·순이익 달력 아래(#costform-review)
let marginPicks = null; // { key: row번호 | '' }
let marginCtx = { box: '#margin-review', keys: null, day: null };

function reviewKeys() {
  const all = Object.keys(state.products);
  return excelOrder(marginCtx.keys ? marginCtx.keys.filter((k) => state.products[k]) : all);
}

function renderMarginBox(sel) {
  if (marginPicks && marginCtx.box === sel) { renderMarginReview(); return; }
  const box = $(sel);
  if (!box) return;
  const ms = state.marginSheet;
  box.innerHTML = ms ? `<p class="hint small">마지막으로 넣은 양식: <b>${esc(ms.fileName)}</b> (${ms.rows.length}줄) ·
    <button class="link" data-mg="again">${sel === '#costform-review' ? '이 날 상품으로 다시 매칭하기' : '다시 매칭하기'}</button></p>` : '';
}

function renderMarginReview() {
  const box = $(marginCtx.box);
  const ms = state.marginSheet;
  if (!box || !ms || !marginPicks) return;
  const keys = reviewKeys();
  const byRow = new Map(ms.rows.map((r) => [String(r.row), r]));
  const matched = keys.filter((k) => marginPicks[k]).length;
  const forDay = marginCtx.day ? `${mdLabel(marginCtx.day)} 판매 상품 ` : '';
  box.innerHTML = `
    <div class="alert ${matched === keys.length ? 'ok' : 'warn'}">📊 <b>${esc(ms.fileName)}</b> · ${forDay}옵션 ${keys.length}개 중 <b>${matched}개</b>를 자동으로 찾았어요.
      맞지 않으면 드롭다운에서 고르고, 다 맞으면 <b>적용</b>을 누르세요.</div>
    <div class="table-wrap"><table class="data margin">
      <thead><tr><th>판매 중인 상품 / 옵션</th><th>양식 줄</th><th class="r">판매가</th><th class="r">원가 (도매가)</th><th class="r">개당 순수익</th></tr></thead>
      <tbody>${keys.map((k) => {
        const p = state.products[k];
        const cands = marginCandidates(p, ms.rows);
        const sel = marginPicks[k] || '';
        const r = byRow.get(String(sel));
        const others = ms.rows.filter((x) => !cands.includes(x));
        return `<tr data-key="${esc(k)}" class="${sel ? '' : 'nomatch'}">
          <td><b>${esc(p.name)}</b><div class="muted-txt">${esc(p.option)}${p.lastPrice ? ` · 쿠팡 ${won(p.lastPrice)}` : ''}</div></td>
          <td><select data-mrow>
            <option value="">(매칭 안 함)</option>
            ${cands.length ? `<optgroup label="추천 (이름·kg 일치)">${cands.map((x) => `<option value="${x.row}" ${String(x.row) === String(sel) ? 'selected' : ''}>${esc(rowLabel(x))}</option>`).join('')}</optgroup>` : ''}
            <optgroup label="전체 목록">${others.map((x) => `<option value="${x.row}" ${String(x.row) === String(sel) ? 'selected' : ''}>${esc(rowLabel(x))}</option>`).join('')}</optgroup>
          </select></td>
          <td class="r">${r ? won(r.price) : '-'}</td><td class="r">${r ? won(r.cost) : '-'}</td>
          <td class="r ${r && r.profit < 0 ? 'neg' : ''}">${r ? won(r.profit) + (r.calc ? ' <small class="muted-txt">계산</small>' : '') : '-'}</td></tr>`;
      }).join('')}</tbody>
    </table></div>
    <div class="dlg-actions" style="margin-top:14px">
      <button class="btn ghost" data-mg="cancel">취소</button><span class="spacer"></span>
      <button class="btn" data-mg="apply">${marginCtx.day ? `적용 (개당 순수익·원가 넣고 ${mdLabel(marginCtx.day)} 순수익 다시 계산)` : '매칭 적용 (판매가·원가·순이익 넣기)'}</button>
    </div>`;
}

function startMarginMatch(ctx) {
  if (ctx) marginCtx = ctx;
  const ms = state.marginSheet;
  marginPicks = {};
  for (const k of reviewKeys()) {
    const p = state.products[k];
    // 예전에 매칭한 줄이 그대로 있으면 그 줄, 아니면 새로 추천
    const prev = p.mref && ms.rows.find((r) => r.name === p.mref.name && r.opt === p.mref.opt && String(r.kg) === String(p.mref.kg) && r.price === p.mref.price);
    const pick = prev || suggestRow(p, marginCandidates(p, ms.rows));
    marginPicks[k] = pick ? String(pick.row) : '';
  }
  renderMarginReview();
}

// 판매·순이익에서 쓸 때: 그 날 올린 상품준비중 엑셀의 상품만
const salesCtx = () => {
  const items = Object.keys(state.days[selDate]?.items || {});
  return { box: '#costform-review', keys: items.length ? items : null, day: items.length ? selDate : null };
};

async function loadMarginFile(file, ctx) {
  try {
    const ms = await parseMargin(file);
    state.marginSheet = ms;
    save();
    if (!Object.keys(state.products).length) { toast(`양식 ${ms.rows.length}줄을 읽었어요. 상품준비중 엑셀을 넣은 뒤 매칭할 수 있어요`); renderMarginBox(ctx.box); return; }
    startMarginMatch(ctx);
    toast(`양식 ${ms.rows.length}줄을 읽고 상품명으로 짝을 찾았어요`);
  } catch (e) { toast(e.message, true); }
}
setupDrop('drop-margin', 'file-margin', (file) => loadMarginFile(file, { box: '#margin-review', keys: null, day: null }));
setupDrop('drop-costform', 'file-costform', (file) => loadMarginFile(file, salesCtx()));

['#margin-review', '#costform-review'].forEach((sel) => {
  const box = $(sel);
  if (!box) return;
  box.addEventListener('change', (e) => {
    const s = e.target.closest('select[data-mrow]');
    if (!s || !marginPicks) return;
    marginPicks[s.closest('tr').dataset.key] = s.value;
    renderMarginReview();
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mg]');
    if (!b) return;
    if (b.dataset.mg === 'again') { startMarginMatch(sel === '#costform-review' ? salesCtx() : { box: sel, keys: null, day: null }); return; }
    if (b.dataset.mg === 'cancel') { marginPicks = null; renderMarginBox(sel); return; }
    if (b.dataset.mg !== 'apply') return;
    const byRow = new Map(state.marginSheet.rows.map((r) => [String(r.row), r]));
    const day = marginCtx.day ? state.days[marginCtx.day] : null;
    let n = 0, dayN = 0;
    const setPair = (k, f, val, per) => { setRate(k, f, val, per); if (!marginCtx.day) markPending(k, f); };
    for (const [k, rowNo] of Object.entries(marginPicks)) {
      const p = state.products[k], r = byRow.get(String(rowNo));
      if (!p || !r) continue;
      // 판매·순이익에서는 그 날짜부터, 상품·원가 설정에서는 위에서 고른 적용 날짜로
      const per = marginCtx.day ? { from: marginCtx.day, to: null } : ratePeriod();
      if (Math.round(r.price) > 0 && (!marginCtx.day || !(Number(rateAt(k, per.from).price) > 0))) setPair(k, 'price', Math.round(r.price), per); // 판매·순이익에서는 내가 정한 판매가 유지
      setPair(k, 'cost', Math.round(r.cost), per);
      setPair(k, 'profit', r.profit, per);
      p.mref = { row: r.row, name: r.name, opt: r.opt, kg: r.kg, price: r.price };
      n++;
      // 그 날 기록에도 바로 반영 (수량·판매가는 그대로)
      const v = day?.items?.[k];
      if (v) {
        if (!v.snap) day.items[k] = { snap: true, qty: v.qty, coupang: v.qty ? Math.round(v.revenue / v.qty) : 0, price: Number(rateAt(k, marginCtx.day).price) || (v.qty ? Math.round(v.revenue / v.qty) : 0), cost: 0, profit: null };
        day.items[k].cost = Math.round(r.cost);
        day.items[k].profit = r.profit;
        dayN++;
      }
    }
    marginPicks = null;
    if (save()) toast(marginCtx.day ? `${n}개 옵션에 개당 순수익을 넣고 ${mdLabel(marginCtx.day)} 순수익을 다시 계산했어요` : `${n}개 옵션에 판매가·원가·순이익을 넣었어요`);
    refresh();
  });
});
$('#product-body').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act="del"]');
  if (!b) return;
  if (!b.classList.contains('confirm')) {
    b.classList.add('confirm'); b.textContent = '삭제?';
    setTimeout(() => { if (b.isConnected) { b.classList.remove('confirm'); b.textContent = '✕'; } }, 3000);
    return;
  }
  delete state.products[b.closest('tr').dataset.key];
  save();
  renderSettings();
});
$('#product-filter').addEventListener('input', renderSettings);

/* ---------- 체크리스트 · 일괄 적용 ---------- */
const checked = new Set();   // 체크한 옵션
let visibleKeys = [];        // 지금 화면에 보이는 옵션 (검색 반영)
let lastChkIndex = -1;       // Shift 범위 선택용

function renderBulkBar() {
  const n = checked.size;
  $('#bulk-count').textContent = n ? `선택한 옵션 ${n}개` : '체크박스로 옵션을 고르면 한 번에 바꿀 수 있어요';
  $('#bulk-bar').classList.toggle('off', !n);
  const sel = $('#bulk-sid');
  const keep = sel.value;
  sel.innerHTML = '<option value="__">발주처 고르기</option><option value="">미지정</option>' +
    state.suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  const all = $('#chk-all');
  const vis = visibleKeys.filter((k) => checked.has(k)).length;
  all.checked = visibleKeys.length > 0 && vis === visibleKeys.length;
  all.indeterminate = vis > 0 && vis < visibleKeys.length;
}

$('#product-body').addEventListener('click', (e) => {
  const cb = e.target.closest('input[data-chk]');
  if (!cb) return;
  const tr = cb.closest('tr');
  const k = tr.dataset.key;
  const idx = visibleKeys.indexOf(k);
  if (e.shiftKey && lastChkIndex >= 0 && idx >= 0) { // 사이 옵션 모두
    const [a, b] = [Math.min(lastChkIndex, idx), Math.max(lastChkIndex, idx)];
    visibleKeys.slice(a, b + 1).forEach((x) => (cb.checked ? checked.add(x) : checked.delete(x)));
    document.querySelectorAll('#product-body tr[data-key]').forEach((row) => {
      const on = checked.has(row.dataset.key);
      row.classList.toggle('checked', on);
      row.querySelector('input[data-chk]').checked = on;
    });
  } else {
    cb.checked ? checked.add(k) : checked.delete(k);
    tr.classList.toggle('checked', cb.checked);
  }
  lastChkIndex = idx;
  renderBulkBar();
});
$('#chk-all').addEventListener('change', (e) => {
  visibleKeys.forEach((k) => (e.target.checked ? checked.add(k) : checked.delete(k)));
  renderSettings();
});

$('#bulk-bar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bulk]');
  if (!b) return;
  const what = b.dataset.bulk;
  if (what === 'clear') { checked.clear(); renderSettings(); return; }
  if (!checked.size) { toast('먼저 체크박스로 옵션을 골라 주세요', true); return; }
  let msg;
  if (what === 'sid') {
    const v = $('#bulk-sid').value;
    if (v === '__') { toast('적용할 발주처를 골라 주세요', true); return; }
    checked.forEach((k) => { if (state.products[k]) state.products[k].sid = v; });
    msg = `발주처를 '${v ? supName(v) : '미지정'}'(으)로`;
  } else {
    const inp = $('#bulk-' + what);
    if (inp.value.trim() === '') { toast('적용할 금액을 적어 주세요', true); inp.focus(); return; }
    const v = num(inp.value);
    const per = ratePeriod();
    checked.forEach((k) => { if (state.products[k]) { setRate(k, what, v, per); markPending(k, what); } });
    msg = `${periodLabel(per.from, per.to)} ${{ price: '판매가', cost: '원가', profit: '개당 순이익' }[what]}를 ${won(v)}으로`;
    inp.value = '';
  }
  if (save()) toast(`${checked.size}개 옵션의 ${msg} 바꿨어요`);
  renderSettings();
});
['price', 'cost', 'profit'].forEach((f) => $('#bulk-' + f).addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.querySelector(`#bulk-bar [data-bulk="${f}"]`).click();
}));
$('#fee-rate').addEventListener('change', (e) => {
  state.feeRate = num(e.target.value);
  if (save()) toast(`수수료 ${state.feeRate}%로 저장했어요`);
});

/* =========================================================
   백업
   ========================================================= */
$('#export-btn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `푸드이츠_업무도구_백업_${today8()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#import-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!data || typeof data !== 'object' || !data.products || !data.days) throw new Error();
    state = migrate(Object.assign(defaultState(), data));
    if (save()) toast('백업을 불러왔어요');
  } catch (err) { toast('백업 파일이 올바르지 않아요', true); }
});

/* ---------- 시작 ---------- */
setupDrop('drop-orders', 'file-orders', handleOrders);
setupDrop('drop-sales', 'file-sales', handleSales);
let startTab = 'orders';
try { startTab = localStorage.getItem(STORE_KEY + '-tab') || 'orders'; } catch (e) {}
showTab(startTab);
