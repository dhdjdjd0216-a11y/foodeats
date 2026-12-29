'use strict';
/* =========================================================
   발주처별 정산표
   - 판매·순이익에 넣은 날짜별 기록(수량 × 원가 = 발주금액)을 발주처별로 한 달씩 모아요.
   - 업체가 보낸 청구 금액을 적으면 차이를 바로 보여 주고, 결제했는지 체크할 수 있어요.
   - 저장: state.settle['YYYY-MM'][sid] = { billed, paid, memo }
   ========================================================= */
(() => {
  let month = new Date(); month.setDate(1);
  let openSid = null; // 상세를 펼친 발주처

  const ym = () => `${month.getFullYear()}-${pad(month.getMonth() + 1)}`;
  const rec = (sid) => (state.settle?.[ym()] || {})[sid] || {};
  const nameOf = (sid) => (sid ? supName(sid) : '') || '발주처 미지정';

  // 이 달의 발주처별 합계 계산
  function compute() {
    const key = ym();
    const fee = (Number(state.feeRate) || 0) / 100;
    const by = {}; // sid → { qty, amount, days:Set, lines:{}, perDay:{}, noCost }
    const daysWithSales = new Set();
    for (const d of Object.keys(state.days || {}).sort()) {
      if (!d.startsWith(key)) continue;
      const items = state.days[d]?.items;
      if (!items) continue;
      for (const [k, v] of Object.entries(items)) {
        const L = calcLine(k, v, fee, d);
        if (!L.qty) continue;
        daysWithSales.add(d);
        const sid = sidOf(k);
        const g = by[sid] || (by[sid] = { sid, qty: 0, amount: 0, days: new Set(), lines: {}, perDay: {}, noCost: 0 });
        g.qty += L.qty;
        g.amount += L.costTotal;
        g.days.add(d);
        if (!(L.cost > 0)) g.noCost += L.qty;
        // 같은 옵션이라도 원가가 바뀌었으면 따로 한 줄
        const lk = k + '|' + L.cost;
        const ln = g.lines[lk] || (g.lines[lk] = { key: k, name: L.name || k, option: L.option || '', cost: L.cost, qty: 0, amount: 0 });
        ln.qty += L.qty; ln.amount += L.costTotal;
        const pd = g.perDay[d] || (g.perDay[d] = { qty: 0, amount: 0, rows: [] });
        pd.qty += L.qty; pd.amount += L.costTotal;
        pd.rows.push({ name: L.name || k, option: L.option || '', qty: L.qty, cost: L.cost, amount: L.costTotal });
      }
    }
    // 발주처 순서: 발주처 설정 순서대로, 미지정은 맨 뒤
    const order = state.suppliers.map((s) => s.id);
    const groups = Object.values(by).sort((a, b) => {
      const ia = a.sid ? order.indexOf(a.sid) : 999, ib = b.sid ? order.indexOf(b.sid) : 999;
      return ia - ib;
    });
    // 발주서는 나눴는데 판매·순이익에 안 넣은 날
    const missingDays = Object.keys(state.orderLog || {}).filter((d) => d.startsWith(key) && !daysWithSales.has(d)).sort();
    return { groups, missingDays };
  }

  function setRec(sid, patch) {
    const key = ym();
    state.settle = state.settle || {};
    const m = state.settle[key] || (state.settle[key] = {});
    m[sid] = Object.assign({}, m[sid], patch);
    save();
  }

  function render() {
    const el = $('#settle-body');
    if (!el) return;
    $('#settle-title').textContent = `${month.getFullYear()}년 ${month.getMonth() + 1}월 발주처 정산`;
    const { groups, missingDays } = compute();
    const total = groups.reduce((s, g) => s + g.amount, 0);
    const billedSum = groups.reduce((s, g) => s + (hasVal(rec(g.sid).billed) ? Number(rec(g.sid).billed) : 0), 0);
    const paidSum = groups.reduce((s, g) => s + (rec(g.sid).paid ? (hasVal(rec(g.sid).billed) ? Number(rec(g.sid).billed) : g.amount) : 0), 0);
    const unpaid = groups.filter((g) => g.sid && !rec(g.sid).paid);
    const noCost = groups.reduce((s, g) => s + g.noCost, 0);

    $('#settle-summary').innerHTML = `
      ${kpi('이번 달 발주금액 (원가 기준)', won(total), '', true)}
      ${kpi('발주처', groups.filter((g) => g.sid).length + '곳')}
      ${kpi('업체 청구 합계', billedSum ? won(billedSum) : '-')}
      ${kpi('결제 완료', won(paidSum), 'pos')}
      ${kpi('미결제', unpaid.length ? `${unpaid.length}곳` : '없음', unpaid.length ? 'neg' : 'pos')}`;

    if (!groups.length) {
      el.innerHTML = `<p class="empty-msg">이 달에는 아직 판매 기록이 없어요. <b>판매·순이익</b>에서 날짜별로 상품준비중 엑셀을 넣으면 여기에 발주처별로 모여요.</p>
        ${missingWarn(missingDays)}`;
      return;
    }

    el.innerHTML = `
      ${missingWarn(missingDays)}
      ${noCost ? `<div class="alert warn">원가가 없는 옵션이 ${noCost.toLocaleString('ko-KR')}개 있어서 그만큼 발주금액이 0원으로 계산됐어요. <b>상품·원가 설정</b>에서 원가를 넣으면 바로 반영돼요.</div>` : ''}
      <div class="table-wrap">
        <table class="data settle">
          <thead><tr>
            <th>발주처</th><th class="r">발주일</th><th class="r">수량</th><th class="r">발주금액<br /><small>수량 × 원가</small></th>
            <th>업체 청구금액</th><th class="r">차이</th><th>결제</th><th>메모</th><th></th>
          </tr></thead>
          <tbody>${groups.map(rowHtml).join('')}</tbody>
          <tfoot><tr>
            <td>합계</td><td></td><td class="r">${groups.reduce((s, g) => s + g.qty, 0).toLocaleString('ko-KR')}</td>
            <td class="r"><b>${won(total)}</b></td><td class="r">${billedSum ? won(billedSum) : ''}</td><td></td><td></td><td></td><td></td>
          </tr></tfoot>
        </table>
      </div>
      <p class="hint small">발주금액은 <b>판매·순이익</b>에 넣은 날짜별 기록의 <b>수량 × 원가(도매가)</b>예요. 업체 청구금액을 적으면 차이가 나오고, 다르면 ▸ 상세에서 날짜별·옵션별로 맞춰 볼 수 있어요.</p>`;
  }

  function missingWarn(days) {
    if (!days.length) return '';
    return `<div class="alert warn">발주서는 나눴지만 <b>판매·순이익</b>에 엑셀을 안 넣은 날이 있어요: ${days.map(mdLabel).join(', ')}
      → 그날은 정산에 빠져 있어요. <button class="link" data-goto="sales">판매·순이익으로 →</button></div>`;
  }

  function rowHtml(g) {
    const r = rec(g.sid);
    const billed = hasVal(r.billed) ? Number(r.billed) : null;
    const diff = billed === null ? null : billed - g.amount;
    const isOpen = openSid === (g.sid || '_');
    const editable = !!g.sid;
    return `<tr class="${r.paid ? 'paid' : ''}" data-sid="${esc(g.sid)}">
      <td><b>${esc(nameOf(g.sid))}</b></td>
      <td class="r">${g.days.size}일</td>
      <td class="r">${g.qty.toLocaleString('ko-KR')}</td>
      <td class="r"><b>${won(g.amount)}</b>${g.noCost ? `<br /><small class="neg">원가 없음 ${g.noCost}개</small>` : ''}</td>
      <td>${editable ? `<input type="number" class="cell-in" data-sf="billed" value="${billed ?? ''}" placeholder="청구서 금액" step="10" />` : ''}</td>
      <td class="r ${diff === null ? '' : Math.abs(diff) < 1 ? 'pos' : 'neg'}">${diff === null ? '' : Math.abs(diff) < 1 ? '✓ 일치' : (diff > 0 ? '+' : '−') + won(Math.abs(diff))}</td>
      <td>${editable ? `<label class="check-in"><input type="checkbox" data-sf="paid" ${r.paid ? 'checked' : ''} /> ${r.paid ? '완료' : '미결제'}</label>` : ''}</td>
      <td>${editable ? `<input type="text" class="cell-in memo" data-sf="memo" value="${esc(r.memo || '')}" placeholder="예: 11/30 입금" />` : ''}</td>
      <td><button class="btn ghost sm" data-sopen="${esc(g.sid || '_')}">${isOpen ? '▾ 닫기' : '▸ 상세'}</button></td>
    </tr>${isOpen ? `<tr class="settle-detail"><td colspan="9">${detailHtml(g)}</td></tr>` : ''}`;
  }

  function detailHtml(g) {
    const lines = Object.values(g.lines).sort((a, b) => byKo(a.name + a.option, b.name + b.option));
    const days = Object.keys(g.perDay).sort();
    return `<div class="settle-grid">
      <div><h3>옵션별</h3>
        <table class="data mini"><thead><tr><th>상품 · 옵션</th><th class="r">원가</th><th class="r">수량</th><th class="r">금액</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td>${esc(l.name)} <em>${esc(l.option)}</em></td><td class="r ${l.cost > 0 ? '' : 'neg'}">${l.cost > 0 ? won(l.cost) : '원가 없음'}</td><td class="r">${l.qty}</td><td class="r">${won(l.amount)}</td></tr>`).join('')}</tbody></table></div>
      <div><h3>날짜별</h3>
        <table class="data mini"><thead><tr><th>날짜</th><th class="r">수량</th><th class="r">금액</th></tr></thead>
        <tbody>${days.map((d) => { const x = new Date(d + 'T00:00'); return `<tr><td>${mdLabel(d)} (${'일월화수목금토'[x.getDay()]})</td><td class="r">${g.perDay[d].qty}</td><td class="r">${won(g.perDay[d].amount)}</td></tr>`; }).join('')}</tbody></table></div>
    </div>`;
  }

  /* ---------- 엑셀 받기: 요약 시트 + 발주처마다 시트 1개 ---------- */
  function download() {
    const { groups } = compute();
    if (!groups.length) { toast('이 달에는 정산할 기록이 없어요', true); return; }
    const wb = XLSX.utils.book_new();
    const sum = [['발주처', '발주일수', '수량', '발주금액(원가)', '업체 청구금액', '차이(청구−발주)', '결제', '메모']];
    for (const g of groups) {
      const r = rec(g.sid);
      const billed = hasVal(r.billed) ? Number(r.billed) : '';
      sum.push([nameOf(g.sid), g.days.size, g.qty, Math.round(g.amount), billed, billed === '' ? '' : Math.round(billed - g.amount), r.paid ? '완료' : '미결제', r.memo || '']);
    }
    sum.push(['합계', '', groups.reduce((s, g) => s + g.qty, 0), Math.round(groups.reduce((s, g) => s + g.amount, 0)), '', '', '', '']);
    const ws = XLSX.utils.aoa_to_sheet([[`${month.getFullYear()}년 ${month.getMonth() + 1}월 발주처 정산`], [], ...sum]);
    ws['!cols'] = [{ wch: 22 }, { wch: 9 }, { wch: 8 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 8 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, ws, '요약');
    const used = new Set(['요약']);
    for (const g of groups) {
      const aoa = [[`${nameOf(g.sid)} · ${month.getMonth() + 1}월 발주 내역`], [], ['날짜', '상품명', '옵션', '수량', '원가(단가)', '금액']];
      for (const d of Object.keys(g.perDay).sort()) {
        for (const r of g.perDay[d].rows) aoa.push([d, r.name, r.option, r.qty, Math.round(r.cost), Math.round(r.amount)]);
        aoa.push(['', `${mdLabel(d)} 소계`, '', g.perDay[d].qty, '', Math.round(g.perDay[d].amount)]);
      }
      aoa.push([], ['합계', '', '', g.qty, '', Math.round(g.amount)]);
      const s = XLSX.utils.aoa_to_sheet(aoa);
      s['!cols'] = [{ wch: 12 }, { wch: 30 }, { wch: 22 }, { wch: 7 }, { wch: 11 }, { wch: 13 }];
      let nm = nameOf(g.sid).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || '발주처';
      let base = nm, i = 2;
      while (used.has(nm)) nm = base.slice(0, 26) + ' ' + i++;
      used.add(nm);
      XLSX.utils.book_append_sheet(wb, s, nm);
    }
    XLSX.writeFile(wb, `발주처정산_${ym()}.xlsx`);
    toast(`${month.getMonth() + 1}월 발주처 정산표를 받았어요`);
  }

  /* ---------- 이벤트 ---------- */
  $('#settle-prev').addEventListener('click', () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); openSid = null; render(); });
  $('#settle-next').addEventListener('click', () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); openSid = null; render(); });
  $('#settle-dl').addEventListener('click', download);
  $('#settle-body').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sopen]');
    if (!b) return;
    openSid = openSid === b.dataset.sopen ? null : b.dataset.sopen;
    render();
  });
  $('#settle-body').addEventListener('change', (e) => {
    const f = e.target.dataset.sf;
    const tr = e.target.closest('tr[data-sid]');
    if (!f || !tr || !tr.dataset.sid) return;
    const sid = tr.dataset.sid;
    if (f === 'billed') setRec(sid, { billed: e.target.value === '' ? null : num(e.target.value) });
    if (f === 'paid') { setRec(sid, { paid: e.target.checked }); toast(`${supName(sid)} ${e.target.checked ? '결제 완료로 표시했어요' : '미결제로 바꿨어요'}`); }
    if (f === 'memo') setRec(sid, { memo: e.target.value.trim() });
    render();
  });

  window.renderSettle = render;
  if (currentTab === 'settle') render();
})();
