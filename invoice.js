'use strict';
/* =========================================================
   송장 입력
   업체에서 송장번호를 채워 보낸 발주서들을 넣으면
   → 원래 쿠팡 딜리버리(상품준비중) 파일의 주문과 짝지어
   → 택배사·운송장번호를 채운 '쿠팡 송장 업로드 파일'을 만들어 줌
   ========================================================= */
(function () {
  // 쿠팡 Wing 송장 업로드에서 쓰는 택배사 이름 그대로 (CJ는 띄어쓰기 있는 'CJ 대한통운', 우체국은 '택배' 없이 '우체국')
  const COURIERS = ['CJ 대한통운', '롯데택배', '한진택배', '우체국', '로젠택배', '경동택배', '대신택배', '일양로지스', '합동택배', '천일택배', '건영택배', '홈픽'];
  const COURIER_ALIAS = [
    [/cj|대한통운/i, 'CJ 대한통운'], [/롯데|현대택배/, '롯데택배'], [/한진/, '한진택배'], [/우체국|우편/, '우체국'],
    [/로젠/, '로젠택배'], [/경동/, '경동택배'], [/대신/, '대신택배'], [/일양/, '일양로지스'], [/합동/, '합동택배'],
    [/천일/, '천일택배'], [/건영/, '건영택배'], [/홈픽/, '홈픽'],
  ];
  const normCourier = (s) => { const t = String(s || '').trim(); if (!t) return ''; const hit = COURIER_ALIAS.find(([re]) => re.test(t)); return hit ? hit[1] : t; };
  const digits = (s) => String(s ?? '').replace(/\D/g, '');
  const nameKey = (s) => String(s ?? '').replace(/\s+/g, '');
  const SENDER = /보내는|발송|발신|주문자|구매자|판매자/;

  let src = null;       // { items, original, fileName, date, label }
  let assign = [];      // 줄마다 { courier, invoice, file }
  let files = [];       // 넣은 송장 파일 결과 [{ fileName, total, matched, unmatched: [...] }]
  let fileErrors = [];  // 읽지 못한 파일 [{ fileName, msg }]

  const defaultCourier = () => normCourier(state.invCourier) || 'CJ 대한통운'; // 예전에 'CJ대한통운'으로 저장돼 있어도 바로잡음

  /* ---------- 1. 원래 딜리버리 파일 ---------- */
  function sourceOptions() {
    const opts = [];
    if (lastOrders?.items?.length) opts.push({ id: 'current', label: `지금 발주서 나누기 화면의 파일 · ${lastOrders.fileName}` });
    const log = state.orderLog || {};
    for (const d of Object.keys(log).sort().reverse()) {
      for (const x of log[d]) {
        const t = new Date(x.savedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
        opts.push({ id: x.id, label: `${mdLabel(d)} ${t} · ${x.fileName} · 주문 ${x.rows}줄` });
      }
    }
    return opts;
  }
  async function loadSource(id) {
    if (id === 'current') {
      src = { ...lastOrders, date: lastOrders.date || ymd(new Date()), label: lastOrders.fileName };
    } else {
      if (!window.extraStore?.available()) throw new Error('개인 링크가 있어야 지난 발주서를 불러올 수 있어요');
      const data = await window.extraStore.get('o' + id);
      if (!data) throw new Error('저장된 발주서를 찾지 못했어요');
      const entry = Object.values(state.orderLog || {}).flat().find((x) => x.id === id);
      src = { items: data.items, original: data.original, fileName: data.fileName, date: entry?.date || ymd(new Date()), label: data.fileName };
    }
    assign = src.items.map(() => null);
    files = [];
    fileErrors = [];
  }

  /* ---------- 2. 업체 송장 파일 읽기 ---------- */
  async function parseInvoiceFile(file) {
    const buf = await file.arrayBuffer();
    // 엑셀이 '웹 페이지'로 저장한 .xls: 껍데기 파일만 있고 내용은 옆 폴더(…files/sheet001.htm)에 있음
    const head = new TextDecoder('utf-8').decode(buf.slice(0, 3000));
    if (/Excel Workbook Frameset/i.test(head) || (/<frameset/i.test(head) && /\.files\//i.test(head))) {
      throw new Error(`${file.name}: 이 파일은 엑셀이 '웹 페이지' 형식으로 저장한 껍데기라 송장 내용이 들어 있지 않아요. ` +
        `엑셀에서 이 파일을 열고 [다른 이름으로 저장 → 파일 형식 'Excel 통합 문서(*.xlsx)']로 저장한 뒤 그 파일을 넣어 주세요. ` +
        `(또는 같은 위치의 '…files' 폴더 안 sheet001.htm 파일을 넣어도 돼요)`);
    }
    let wb;
    try { wb = XLSX.read(buf, { type: 'array' }); }
    catch (e) { throw new Error(`${file.name}: 파일을 열 수 없어요`); }
    for (const sheet of wb.SheetNames.slice(0, 3)) {
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: false });
      // 송장번호·주문번호는 원래 값으로 (화면 표시값은 2.69274E+11처럼 잘릴 수 있음)
      const rawAoa = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: true });
      const full = (ri, ci) => {
        const v = rawAoa[ri]?.[ci];
        if (typeof v === 'number' && Number.isFinite(v)) return Number.isInteger(v) ? v.toFixed(0) : String(v);
        return String(aoa[ri]?.[ci] ?? '');
      };
      let hi = -1;
      for (let i = 0; i < Math.min(20, aoa.length); i++) {
        if (aoa[i].some((c) => /송장|운송장/.test(String(c)))) { hi = i; break; }
      }
      if (hi < 0) continue;
      const H = aoa[hi].map((h) => String(h).replace(/\s+/g, ''));
      const find = (re, not = SENDER) => H.findIndex((h) => re.test(h) && !not.test(h));
      const c = {
        inv: (() => { const exact = H.findIndex((h) => /^(\[.*\])?(운송장번호|송장번호)$/.test(h)); return exact >= 0 ? exact : find(/운송장|송장/); })(),
        courier: find(/택배사|택배회사|배송사|배송업체|택배업체|운송사|운송업체|택배/),
        name: find(/받는사람|받는분|수취인|수령인|고객명|성명|이름/),
        phone: find(/전화|연락처|휴대폰|핸드폰|휴대전화/),
        addr: find(/주소/),
        product: find(/상품명|품목|제품명|품명/),
        // 파트너번호(쇼핑몰 주문내역의 쿠팡 주문번호)도 주문번호로 사용
        orderCols: H.map((h, i) => (/주문번호|주문정보|주문no|파트너번호|파트너주문/i.test(h) ? i : -1)).filter((i) => i >= 0),
      };
      if (c.inv < 0) continue;
      const rows = [];
      aoa.slice(hi + 1).forEach((r, k) => {
        const ri = hi + 1 + k;
        const inv = full(ri, c.inv).trim();
        if (!inv || /^ex\)/i.test(inv)) return;
        rows.push({
          line: hi + 2 + k,
          invoice: inv.replace(/\s+/g, ''),
          broken: /e\+/i.test(inv), // 파일 자체에 송장번호가 잘려 저장된 경우
          courier: c.courier >= 0 ? normCourier(r[c.courier]) : '',
          orders: c.orderCols.map((i) => full(ri, i)).filter((v) => !/e\+/i.test(v)).map(digits).filter((v) => v.length >= 6),
          name: c.name >= 0 ? nameKey(r[c.name]) : '',
          phone: c.phone >= 0 ? digits(r[c.phone]) : '',
          addr: c.addr >= 0 ? String(r[c.addr] ?? '').replace(/\s+/g, '') : '',
          product: c.product >= 0 ? String(r[c.product] ?? '') : '',
        });
      });
      return { fileName: file.name, rows, hasCourierCol: c.courier >= 0 };
    }
    throw new Error(`${file.name}: '송장번호' 또는 '운송장번호' 칸을 찾지 못했어요`);
  }

  // 원래 주문과 짝짓기: ① 주문번호 ② 수취인 이름 + 연락처(뒤 8자리) ③ 수취인 이름 + 주소
  function matchRows(parsed) {
    const byOrder = new Map(), byNamePhone = new Map(), byNameAddr = new Map();
    src.items.forEach((it, i) => {
      const o = digits(it.orderNo);
      if (o) (byOrder.get(o) || byOrder.set(o, []).get(o)).push(i);
      const np = nameKey(it.name) + '|' + digits(it.phone).slice(-8);
      (byNamePhone.get(np) || byNamePhone.set(np, []).get(np)).push(i);
      const na = nameKey(it.name) + '|' + String(it.addr || '').replace(/\s+/g, '');
      (byNameAddr.get(na) || byNameAddr.set(na, []).get(na)).push(i);
    });
    let matched = 0;
    const unmatched = [];
    for (const r of parsed.rows) {
      if (r.broken) { unmatched.push(r); continue; } // 잘린 송장번호는 넣지 않음
      let idxs = null;
      for (const o of r.orders) if (byOrder.has(o)) { idxs = byOrder.get(o); break; }
      if (!idxs && r.name && r.phone) idxs = byNamePhone.get(r.name + '|' + r.phone.slice(-8)) || null;
      if (!idxs && r.name && r.addr) idxs = byNameAddr.get(r.name + '|' + r.addr) || null;
      // 같은 사람이 여러 상품을 주문했으면 상품명으로 좁히기
      if (idxs && idxs.length > 1 && r.product) {
        const p = r.product.replace(/\s+/g, '');
        const narrowed = idxs.filter((i) => { const it = src.items[i]; const a = (it.product + it.option).replace(/\s+/g, ''); return a.includes(p) || p.includes((it.option || '').replace(/\s+/g, '')); });
        if (narrowed.length) idxs = narrowed;
      }
      if (!idxs) { unmatched.push(r); continue; }
      matched++;
      for (const i of idxs) assign[i] = { courier: r.courier || '', invoice: r.invoice, file: parsed.fileName };
    }
    // 이 파일이 어느 발주처 것인지: 연결된 주문들의 발주처 중 가장 많은 것
    const cnt = {};
    assign.forEach((a, i) => { if (a?.file === parsed.fileName) { const s = sidOf(src.items[i].key); if (s) cnt[s] = (cnt[s] || 0) + 1; } });
    const sid = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || '';
    return { fileName: parsed.fileName, total: parsed.rows.length, matched, unmatched, hasCourierCol: parsed.hasCourierCol, sid, override: '' };
  }

  // 줄마다 택배사 정하기: ① 파일에서 직접 고른 택배사 ② 파일에 적힌 택배사 ③ 발주처별로 기억한 택배사 ④ 기본 택배사
  const supCourier = (sid) => (sid && normCourier(state.invCourierBySup?.[sid])) || ''; // 예전에 '우체국택배'로 기억해 둔 것도 바로잡음
  function courierFor(a) {
    const f = files.find((x) => x.fileName === a.file);
    if (f?.override) return f.override;
    if (a.courier) return a.courier;
    return supCourier(f?.sid) || defaultCourier();
  }
  function courierCounts(fileName) {
    const c = {};
    assign.forEach((a) => { if (a?.file === fileName) { const k = courierFor(a); c[k] = (c[k] || 0) + 1; } });
    return c;
  }

  async function addFiles(list) {
    if (!src) { toast('먼저 1번에서 원래 딜리버리 파일을 골라 주세요', true); return; }
    for (const f of list) {
      fileErrors = fileErrors.filter((x) => x.fileName !== f.name);
      try {
        const p = await parseInvoiceFile(f);
        files = files.filter((x) => x.fileName !== f.name);
        files.push(matchRows(p));
      } catch (e) { fileErrors.push({ fileName: f.name, msg: e.message }); toast('넣지 못한 파일이 있어요. 아래 빨간 안내를 확인해 주세요', true); }
    }
    render();
  }

  /* ---------- 3. 쿠팡 송장 업로드 파일 ---------- */
  function buildWorkbook(includeAll) {
    const o = src.original || {};
    const header = (o.header || []).slice();
    const nh = header.map((h) => String(h).replace(/\s+/g, ''));
    let ci = nh.indexOf('택배사');
    let ii = nh.findIndex((h) => h === '운송장번호' || h === '송장번호');
    if (ci < 0) { header.push('택배사'); ci = header.length - 1; }
    if (ii < 0) { header.push('운송장번호'); ii = header.length - 1; }
    const w = header.length;
    const back = (v) => {
      const s = String(v ?? '');
      if (/^-?(0|[1-9][\d,]{0,14})(\.\d+)?$/.test(s) && s.replace(/[^\d]/g, '').length <= 12) return Number(s.replace(/,/g, ''));
      return s;
    };
    const rows = [];
    src.items.forEach((it, i) => {
      const a = assign[i];
      if (!a && !includeAll) return;
      const r = (it.row || []).slice(0, w).map(back);
      while (r.length < w) r.push('');
      if (a) { r[ci] = courierFor(a); r[ii] = String(a.invoice); }
      rows.push(r);
    });
    const ws = XLSX.utils.aoa_to_sheet([...(o.top || []), header, ...rows]);
    // 운송장번호는 글자로 (앞자리 0·긴 숫자 보존)
    const hr = (o.top || []).length;
    rows.forEach((_, k) => { const ref = XLSX.utils.encode_cell({ r: hr + 1 + k, c: ii }); if (ws[ref]) { ws[ref].t = 's'; ws[ref].v = String(ws[ref].v); } });
    if (o.cols) ws['!cols'] = o.cols;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, (o.sheetName || 'Delivery').slice(0, 31));
    return { wb, count: rows.length };
  }

  /* ---------- 화면 ---------- */
  function render() {
    const srcEl = $('#inv-source');
    if (!srcEl) return;
    const opts = sourceOptions();
    srcEl.innerHTML = opts.length ? `
      <div class="inline">
        <select id="inv-src-sel">${opts.map((x) => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join('')}</select>
        <button class="btn sm" id="inv-src-load">이 파일로 시작</button>
      </div>
      ${src ? `<p class="alert ok" style="margin-top:10px">✅ 원래 파일: <b>${esc(src.label)}</b> (${mdLabel(src.date)}) · 주문 ${src.items.length}줄</p>` : '<p class="hint small" style="margin-top:8px">업체에 보낸 발주서의 원본 딜리버리 파일을 고르세요. (발주서 나누기에 넣었던 파일이 날짜별로 저장돼 있어요)</p>'}`
      : '<p class="empty-msg">아직 발주서 기록이 없어요. 먼저 <button class="link" data-goto="orders">발주서 나누기</button>에 상품준비중(딜리버리) 엑셀을 넣어 주세요.</p>';

    const sel = $('#inv-courier');
    if (sel && !sel.options.length) sel.innerHTML = COURIERS.map((c) => `<option>${c}</option>`).join('');
    if (sel) sel.value = defaultCourier();

    $('#inv-files').innerHTML = files.length ? files.map((f) => {
      const counts = courierCounts(f.fileName);
      const auto = f.hasCourierCol ? '파일에 적힌 대로' : `파일에 택배사 칸 없음 → ${supCourier(f.sid) || defaultCourier()}`;
      return `
      <div class="log-item"><div><b>${esc(f.fileName)}</b>${f.sid ? ` <span class="pill">${esc(supName(f.sid))}</span>` : ''}
        <span class="muted-txt">송장 ${f.total}줄 중 <b>${f.matched}줄 연결</b>${f.unmatched.length ? ` · <span class="neg">${f.unmatched.length}줄 못 찾음</span>` : ''}</span>
        <div class="inv-couriers">${Object.entries(counts).map(([k, n]) => `<span class="tag ok">${esc(k)} ${n}건</span>`).join(' ')}</div></div>
        <label class="inline inv-fc">택배사
          <select data-fcourier="${esc(f.fileName)}">
            <option value="">${esc(auto)}</option>
            ${COURIERS.map((c) => `<option value="${esc(c)}" ${f.override === c ? 'selected' : ''}>모두 ${esc(c)}</option>`).join('')}
          </select></label></div>
      ${f.unmatched.some((r) => r.broken) ? `<div class="inv-miss">송장번호가 '2.69E+11'처럼 잘려 저장된 줄이 있어요. 업체 사이트에서 파일을 다시 받아 (엑셀에서 열어 저장하지 말고) 그대로 넣어 주세요.</div>` : ''}
      ${f.unmatched.length ? `<div class="inv-miss">못 찾은 줄: ${f.unmatched.slice(0, 8).map((r) => `${r.line}행 ${esc(r.name || '-')} ${esc(r.invoice)}`).join(' · ')}${f.unmatched.length > 8 ? ' …' : ''}</div>` : ''}`;
    }).join('')
      : (fileErrors.length ? '' : '<p class="hint small">아직 넣은 송장 파일이 없어요.</p>');
    if (fileErrors.length) {
      $('#inv-files').innerHTML = fileErrors.map((x) => `<div class="alert bad">❗ ${esc(x.msg)}</div>`).join('') + $('#inv-files').innerHTML;
    }

    const res = $('#inv-result');
    if (!src) { res.innerHTML = '<p class="hint small">1번에서 원래 파일을 고르고 2번에 송장 파일을 넣으면 여기에 결과가 나와요.</p>'; return; }
    const done = assign.filter(Boolean).length;
    const missing = src.items.map((it, i) => ({ it, i })).filter((x) => !assign[x.i]);
    res.innerHTML = `
      <div class="kpis inv-kpis">
        ${kpi('원래 주문', src.items.length + '줄')}
        ${kpi('송장 연결됨', done + '줄', 'pos')}
        ${kpi('아직 송장 없음', missing.length + '줄', missing.length ? 'neg' : '')}
      </div>
      ${missing.length && files.length ? `<details class="board-toggle"><summary>송장이 아직 없는 주문 ${missing.length}줄 보기</summary>
        <div class="table-wrap"><table class="data"><thead><tr><th>주문번호</th><th>수취인</th><th>상품 / 옵션</th><th class="r">수량</th><th>발주처</th></tr></thead>
        <tbody>${missing.slice(0, 200).map(({ it }) => `<tr><td>${esc(it.orderNo)}</td><td>${esc(it.name)}</td><td>${esc(it.product)} <em>${esc(it.option)}</em></td><td class="r">${it.qty}</td><td>${esc(supName(sidOf(it.key)) || '미지정')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      <div class="inline" style="margin-top:14px">
        <button class="btn" id="inv-download" ${done ? '' : 'disabled'}>📥 쿠팡 송장 업로드 파일 받기 (${done}줄)</button>
        <label class="check" style="margin:0"><input type="checkbox" id="inv-all" /><span>송장 없는 주문도 파일에 포함</span></label>
      </div>
      <p class="hint small" style="margin-top:8px">받은 파일을 쿠팡 Wing → 주문/배송 → 상품준비중 → <b>송장 일괄 업로드(엑셀)</b>에 그대로 올리면 돼요.
        원래 딜리버리 파일과 칸이 같고, <b>택배사 · 운송장번호</b>만 채워져 있어요. 택배사가 비어 있던 줄은 위에서 고른 기본 택배사(<b>${esc(defaultCourier())}</b>)로 채워요.</p>`;
  }

  /* ---------- 이벤트 ---------- */
  document.addEventListener('click', async (e) => {
    if (e.target.id === 'inv-src-load') {
      const id = $('#inv-src-sel').value;
      e.target.disabled = true;
      try { await loadSource(id); toast('원래 딜리버리 파일을 불러왔어요. 이제 업체 송장 파일을 넣어 주세요'); }
      catch (err) { toast(err.message, true); }
      e.target.disabled = false;
      render();
    }
    if (e.target.id === 'inv-download') {
      const { wb, count } = buildWorkbook($('#inv-all')?.checked);
      const r = await saveWorkbook(wb, `쿠팡_송장업로드_${String(src.date).replace(/-/g, '')}.xlsx`);
      toast(r === 'folder' ? `📁 ${dirHandle.name}/${orderDate()} 폴더에 송장 업로드 파일(${count}줄)을 저장했어요` : `쿠팡 송장 업로드 파일(${count}줄)을 받았어요`);
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'inv-courier') { state.invCourier = e.target.value; save(); render(); }
    const fc = e.target.closest?.('select[data-fcourier]');
    if (fc) {
      const f = files.find((x) => x.fileName === fc.dataset.fcourier);
      if (!f) return;
      f.override = fc.value;
      // 택배사 칸이 없는 업체는 고른 택배사를 발주처별로 기억 → 다음부터 자동
      if (f.sid && fc.value) {
        state.invCourierBySup = Object.assign({}, state.invCourierBySup, { [f.sid]: fc.value });
        save();
        toast(`${supName(f.sid)}의 택배사를 ${fc.value}(으)로 기억했어요`);
      }
      render();
    }
  });
  const input = $('#file-inv'), drop = $('#drop-inv');
  input.addEventListener('change', () => { if (input.files.length) addFiles([...input.files]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); drop.classList.add('over'); } }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });

  window.renderInvoice = render;
  if (currentTab === 'invoice') render(); // 처음 열었을 때 이 화면이면 바로 그리기
  // 테스트·점검용
  window.__invoice = { loadSource, addFiles, buildWorkbook, get src() { return src; }, get assign() { return assign; }, get files() { return files; } };
})();
