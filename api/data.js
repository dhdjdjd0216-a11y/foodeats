// 개인 링크 저장소 (Vercel Blob)
// - 요청 헤더 x-key 의 '링크 열쇠'로 저장 위치를 정해요. 열쇠를 모르면 읽을 수도 쓸 수도 없어요.
// - 저장할 때마다 번호를 하나씩 올린 새 파일(n/1.json, n/2.json …)로 저장해요. 파일을 덮어쓰지 않아서
//   CDN에 남은 예전 내용을 읽을 일이 없어요. 최근 KEEP개만 남기고 오래된 번호는 지워요.
// - '바뀐 게 있나?' 확인은 다음 번호 파일이 있는지 head 한 번(가벼운 읽기 작업)으로 끝나요.
//   무료 플랜의 '저장 작업'(월 2,000회)은 저장할 때 put 1회만 써요. (list 는 새 컴퓨터 처음 열 때 등 드물게만)
// - x-base(마지막으로 받은 버전 n:번호)보다 새 번호가 이미 있으면 409 → 다른 컴퓨터의 최신 내용을 덮어쓰지 않게 막아요.
// - 예전 방식으로 저장된 데이터(타임스탬프 파일들, latest.json)는 처음 한 번 읽고, 다음 저장부터 새 방식으로 옮겨요.
import { put, list, del, head } from '@vercel/blob';
import { createHash } from 'node:crypto';

const KEEP = 30;

const isNotFound = (e) => e?.name === 'BlobNotFoundError' || /not.?found|does not exist/i.test(String(e?.message || ''));
const isExists = (e) => /already exists|BlobAlreadyExists/i.test(String(e?.name || '') + ' ' + String(e?.message || ''));

async function headOrNull(pathname) {
  try { return await head(pathname); } catch (e) { if (isNotFound(e)) return null; throw e; }
}
async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}

const P = (prefix, n) => `${prefix}n/${n}.json`;
const iso = (d) => new Date(d || Date.now()).toISOString();

// lo 번이 있다는 걸 알 때, 가장 큰 번호 찾기 (head 몇 번)
async function gallop(prefix, lo, loHead) {
  let step = 1, hi;
  for (;;) {
    hi = lo + step;
    const h = await headOrNull(P(prefix, hi));
    if (!h) break;
    lo = hi; loHead = h; step *= 2;
  }
  while (hi - lo > 1) {
    const m = Math.floor((lo + hi) / 2);
    const h = await headOrNull(P(prefix, m));
    if (h) { lo = m; loHead = h; } else hi = m;
  }
  return { n: lo, url: loHead.url, savedAt: iso(loHead.uploadedAt) };
}

// 새 방식 최신 번호: { n, url, savedAt } 또는 null
async function latestN(prefix, hint, extra) {
  if (hint > 0) {
    const h = await headOrNull(P(prefix, hint));
    if (h) return gallop(prefix, hint, h);
  }
  const h1 = await headOrNull(P(prefix, 1));
  if (h1) return gallop(prefix, 1, h1);
  if (extra) return null; // 따로 저장 칸(발주서 기록 등)은 지우지 않으니 1번이 없으면 비어 있음
  const bl = await listAll(`${prefix}n/`); // 오래된 번호가 지워진 경우 (드묾)
  let best = null;
  for (const b of bl) {
    const n = parseInt(b.pathname.slice(`${prefix}n/`.length), 10);
    if (n > 0 && (!best || n > best.n)) best = { n, url: b.url, savedAt: iso(b.uploadedAt) };
  }
  return best;
}

// 예전 방식 데이터: { url, version, savedAt } 또는 null
async function legacy(prefix) {
  const h = await headOrNull(`${prefix}latest.json`);
  if (h) return { url: h.url, version: 'v:' + iso(h.uploadedAt), savedAt: iso(h.uploadedAt) };
  const vs = (await listAll(prefix))
    .filter((b) => !/\/(n|h)\//.test(b.pathname.slice(prefix.length - 1)) && !b.pathname.endsWith('/latest.json'))
    .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  if (!vs.length) return null;
  return { url: vs[0].url, version: vs[0].pathname, savedAt: iso(vs[0].uploadedAt) };
}

const readJson = async (url) => { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error('읽기 실패 ' + r.status); return r.json(); };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const key = String(req.headers['x-key'] || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) return res.status(401).json({ error: '링크 열쇠가 올바르지 않아요' });
  const id = createHash('sha256').update('foodeats:' + key).digest('hex').slice(0, 40);
  const prefix = `foodeats/${id}/`;
  const base = String(req.headers['x-base'] || '');
  const hint = /^n:\d+$/.test(base) ? parseInt(base.slice(2), 10) : 0;
  const extra = req.headers['x-extra'] === '1' || req.headers['x-nohist'] === '1';

  try {
    if (req.method === 'GET') {
      // 빠른 확인: 내가 가진 번호 다음 파일이 없으면 바뀐 것 없음 (head 1번)
      if (req.query.meta && hint > 0) {
        const nx = await headOrNull(P(prefix, hint + 1));
        if (!nx) return res.status(200).json({ version: base });
        const cur = await gallop(prefix, hint + 1, nx);
        return res.status(200).json({ version: 'n:' + cur.n, savedAt: cur.savedAt });
      }
      const cur = await latestN(prefix, hint, extra);
      if (cur) {
        const version = 'n:' + cur.n;
        if (req.query.meta) return res.status(200).json({ version, savedAt: cur.savedAt });
        return res.status(200).json({ version, savedAt: cur.savedAt, state: await readJson(cur.url) });
      }
      const old = await legacy(prefix);
      if (!old) return res.status(404).json({ error: 'empty' });
      if (req.query.meta) return res.status(200).json({ version: old.version, savedAt: old.savedAt });
      const state = await readJson(old.url);
      if (extra) { // 따로 저장 칸은 읽을 때 새 방식으로 옮겨 두기 (다음부터 list 안 씀)
        try { await put(P(prefix, 1), JSON.stringify(state), { access: 'public', addRandomSuffix: false, contentType: 'application/json' }); } catch (e) {}
      }
      return res.status(200).json({ version: old.version, savedAt: old.savedAt, state });
    }

    if (req.method === 'PUT') {
      const force = req.headers['x-force'] === '1';
      const body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
      if (body.length > 4_000_000) return res.status(413).json({ error: '데이터가 너무 커요' });

      let n; // 이번에 쓸 번호
      if (hint > 0 && !force) {
        const nx = await headOrNull(P(prefix, hint + 1));
        if (nx) {
          const cur = await gallop(prefix, hint + 1, nx);
          return res.status(409).json({ error: 'conflict', version: 'n:' + cur.n, savedAt: cur.savedAt });
        }
        n = hint + 1;
      } else {
        const cur = await latestN(prefix, hint, extra);
        if (cur) {
          if (!force) return res.status(409).json({ error: 'conflict', version: 'n:' + cur.n, savedAt: cur.savedAt });
          n = cur.n + 1;
        } else {
          if (!force) { // 예전 방식에서 처음 옮길 때: 예전 최신 버전과 같아야 저장
            const old = await legacy(prefix);
            if (old && base !== old.version) return res.status(409).json({ error: 'conflict', version: old.version, savedAt: old.savedAt });
          }
          n = 1;
        }
      }

      let b;
      try {
        b = await put(P(prefix, n), body, { access: 'public', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json' });
      } catch (e) {
        if (isExists(e)) return res.status(409).json({ error: 'conflict', version: 'n:' + n, savedAt: iso() }); // 거의 동시에 다른 컴퓨터가 저장
        throw e;
      }
      // 오래된 번호 정리 (지우기는 무료)
      if (n > KEEP && !extra) {
        try { await del(b.url.replace(/\/n\/\d+\.json(\?.*)?$/, `/n/${n - KEEP}.json`)); } catch (e) {}
      }
      return res.status(200).json({ version: 'n:' + n, savedAt: iso() });
    }

    return res.status(405).json({ error: 'method' });
  } catch (e) {
    return res.status(500).json({ error: String(e?.message || e) });
  }
}
