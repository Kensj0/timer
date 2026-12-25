// Dalvolt Timer – API för synk mellan mobilappen och Order & Offert.
// Alla /api-anrop kräver huvudet  x-key: <APP_KEY>.

const COLS = ['id','type','start_ts','end_ts','start_lat','start_lng','end_lat','end_lng',
  'start_addr','end_addr','route_km','route_min','route','note','order_id','order_no',
  'row_ref','source','deleted','updated_at'];

// synced_at sätts av databasen vid varje skrivning, så att synken hittar även gamla rader som kommer in sent.
const NOW = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const UPSERT = `INSERT INTO logs (${COLS.join(',')},synced_at) VALUES (${COLS.map(() => '?').join(',')},${NOW})
  ON CONFLICT(id) DO UPDATE SET ${COLS.filter(c => c !== 'id').map(c => `${c}=excluded.${c}`).join(',')},synced_at=excluded.synced_at
  WHERE excluded.updated_at > logs.updated_at`;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function clean(row) {
  const out = {};
  for (const c of COLS) {
    let v = row[c];
    if (v === undefined || v === '') v = null;
    if ((c === 'route' || c === 'row_ref') && v !== null && typeof v !== 'string') v = JSON.stringify(v);
    out[c] = v;
  }
  if (!out.id || !out.type || !out.start_ts) return null;
  out.deleted = out.deleted ? 1 : 0;
  out.updated_at = Number(out.updated_at) || Date.now();
  return out;
}

async function pull(env, since) {
  const { results } = await env.DB.prepare('SELECT * FROM logs WHERE synced_at > ? ORDER BY synced_at LIMIT 2000')
    .bind(since).all();
  const active = await env.DB.prepare("SELECT v, updated_at FROM kv WHERE k = 'active'").first();
  return { logs: results, active: active ? { value: active.v ? JSON.parse(active.v) : null, updated_at: active.updated_at } : null, now: Date.now() };
}

// Appens filer: från [assets] om de är uppladdade med wrangler, annars direkt från GitHub-repot.
const REPO = 'https://raw.githubusercontent.com/Kensj0/timer/main/public';
const TYPES = { html: 'text/html; charset=utf-8', js: 'application/javascript; charset=utf-8', webmanifest: 'application/manifest+json', png: 'image/png', svg: 'image/svg+xml', json: 'application/json' };
async function staticFile(req, env, ctx) {
  if (env.ASSETS) return env.ASSETS.fetch(req);
  const url = new URL(req.url);
  let path = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!/^\/[\w.-]+$/.test(path)) path = '/index.html';
  const cache = caches.default, key = new Request(url.origin + path);
  let res = await cache.match(key);
  if (!res) {
    const r = await fetch(REPO + path);
    if (!r.ok) return new Response('Hittades inte', { status: 404 });
    const ext = path.split('.').pop();
    res = new Response(r.body, { headers: { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'public, max-age=300' } });
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  return res;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return staticFile(req, env, ctx);
    if (!env.APP_KEY || !safeEqual(req.headers.get('x-key') || '', env.APP_KEY)) return json({ error: 'Fel nyckel' }, 401);

    try {
      if (url.pathname === '/api/config' && req.method === 'GET') {
        return json({ mapboxToken: env.MAPBOX_TOKEN || '' });
      }
      if (url.pathname === '/api/sync') {
        const since = Number(url.searchParams.get('since')) || 0;
        if (req.method === 'POST') {
          const body = await req.json();
          const rows = (Array.isArray(body.logs) ? body.logs : []).map(clean).filter(Boolean).slice(0, 500);
          if (rows.length) await env.DB.batch(rows.map(r => env.DB.prepare(UPSERT).bind(...COLS.map(c => r[c]))));
          if (body.active && Number(body.active.updated_at)) {
            await env.DB.prepare(`INSERT INTO kv (k, v, updated_at) VALUES ('active', ?, ?)
              ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at WHERE excluded.updated_at > kv.updated_at`)
              .bind(body.active.value ? JSON.stringify(body.active.value) : null, Number(body.active.updated_at)).run();
          }
        }
        return json(await pull(env, since));
      }
      return json({ error: 'Okänd adress' }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  }
};
