// Dalvolt Timer – API för synk mellan mobilappen och Order & Offert.
// Alla /api-anrop kräver huvudet  x-key: <APP_KEY>.

const COLS = ['id','type','start_ts','end_ts','start_lat','start_lng','end_lat','end_lng',
  'start_addr','end_addr','route_km','route_min','route','note','order_id','order_no',
  'row_ref','source','deleted','updated_at'];

const UPSERT = `INSERT INTO logs (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})
  ON CONFLICT(id) DO UPDATE SET ${COLS.filter(c => c !== 'id').map(c => `${c}=excluded.${c}`).join(',')}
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
  const { results } = await env.DB.prepare('SELECT * FROM logs WHERE updated_at > ? ORDER BY updated_at LIMIT 2000')
    .bind(since).all();
  const active = await env.DB.prepare("SELECT v, updated_at FROM kv WHERE k = 'active'").first();
  return { logs: results, active: active ? { value: active.v ? JSON.parse(active.v) : null, updated_at: active.updated_at } : null, now: Date.now() };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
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
