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


// ---------- Automile ----------
// Hämtar företagsbilens resor från Automile och lägger dem som loggar (source = 'automile').
// Hemligheter: AUTOMILE_CLIENT_ID, AUTOMILE_CLIENT_SECRET, AUTOMILE_USERNAME, AUTOMILE_PASSWORD.
const AM = 'https://api.automile.com';
async function kvGet(env, k) { const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); return r && r.v ? JSON.parse(r.v) : null; }
async function kvSet(env, k, v) { await env.DB.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').bind(k, JSON.stringify(v), Date.now()).run(); }
async function amToken(env) {
  const saved = await kvGet(env, 'automile_token');
  if (saved && saved.access_token && saved.expires_at > Date.now() + 60000) return saved.access_token;
  const tryGrant = async fields => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ client_id: env.AUTOMILE_CLIENT_ID, client_secret: env.AUTOMILE_CLIENT_SECRET, ...fields })) f.append(k, v);
    const r = await fetch(AM + '/OAuth2/Token', { method: 'POST', body: f });
    const t = await r.text(); let j = null; try { j = JSON.parse(t) } catch (e) {}
    if (!r.ok || !j || !j.access_token) throw new Error('Automile-inloggning misslyckades (' + r.status + '): ' + (j && (j.error_description || j.error) || t.slice(0, 150)));
    return j;
  };
  let j = null;
  if (saved && saved.refresh_token) { try { j = await tryGrant({ grant_type: 'refresh_token', refresh_token: saved.refresh_token }) } catch (e) { j = null } }
  if (!j) j = await tryGrant({ grant_type: 'password', username: env.AUTOMILE_USERNAME, password: env.AUTOMILE_PASSWORD, scope: 'read' });
  await kvSet(env, 'automile_token', { access_token: j.access_token, refresh_token: j.refresh_token || (saved && saved.refresh_token) || null, expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}
async function amGet(env, token, path) {
  const r = await fetch(AM + path, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!r.ok) throw new Error('Automile ' + path.split('?')[0] + ' svarade ' + r.status);
  return r.json();
}
async function automileSync(env, force) {
  if (!env.AUTOMILE_CLIENT_ID || !env.AUTOMILE_CLIENT_SECRET || !env.AUTOMILE_USERNAME || !env.AUTOMILE_PASSWORD) {
    await kvSet(env, 'automile_status', { ok: false, at: Date.now(), msg: 'Inloggningsuppgifterna för Automile saknas på servern.' }); return;
  }
  const st = (await kvGet(env, 'automile_status')) || {};
  const req = await kvGet(env, 'automile_req');
  const due = force || !st.at || Date.now() - st.at > 15 * 60000 || (req && req.at > (st.at || 0));
  if (!due) {
    // Mellan hämtningarna: fyll på vägar (GPS-punkter) för resor som saknar dem.
    const pending = await env.DB.prepare("SELECT count(*) n FROM logs WHERE source='automile' AND route IS NULL AND deleted=0").first();
    if (pending && pending.n) { try { const token = await amToken(env); const g = await automileGeo(env, token, 40); await kvSet(env, 'automile_status', { ...st, msg: (st.msg || '').replace(/ Hämtar vägar: \d+ kvar\./, '') + (g.left ? ` Hämtar vägar: ${g.left} kvar.` : '') }); } catch (e) {} }
    return;
  }
  try {
    const token = await amToken(env);
    const from = st.last_trip_end ? new Date(st.last_trip_end - 2 * 86400000) : null;
    const q = from ? `fromUtc=${encodeURIComponent(from.toISOString())}&toUtc=${encodeURIComponent(new Date(Date.now() + 86400000).toISOString())}` : 'lastNumberOfDays=60';
    const trips = await amGet(env, token, '/v1/resourceowner/trips?' + q);
    let added = 0, lastEnd = st.last_trip_end || 0;
    for (const t of (Array.isArray(trips) ? trips : [])) {
      if (!t.TripId || !t.TripStartDateTime) continue;
      const id = 'am-' + t.TripId;
      const end = t.TripEndDateTime || t.TripStartDateTime;
      const endMs = Date.parse(end.endsWith('Z') ? end : end + 'Z') || 0; if (endMs > lastEnd) lastEnd = endMs;
      const exists = await env.DB.prepare('SELECT 1 FROM logs WHERE id = ?').bind(id).first();
      if (exists) continue;
      const iso = s => s ? new Date(s.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z').toISOString() : null;
      const sTs = iso(t.TripStartDateTime), eTs = iso(end);
      const row = {
        id, type: 'resa', start_ts: sTs, end_ts: eTs,
        start_lat: null, start_lng: null, end_lat: null, end_lng: null,
        start_addr: t.TripStartCustomAddress || t.TripStartFormattedAddress || null, end_addr: t.TripEndCustomAddress || t.TripEndFormattedAddress || null,
        route_km: t.DistanceKilometers != null ? Math.round(t.DistanceKilometers * 10) / 10 : null,
        route_min: sTs && eTs ? Math.round((Date.parse(eTs) - Date.parse(sTs)) / 60000) : null,
        route: null, note: t.CustomCategory ? 'Automile: ' + t.CustomCategory : 'Automile', order_id: null, order_no: null, row_ref: null,
        source: 'automile', deleted: 0, updated_at: Date.now()
      };
      await env.DB.prepare(UPSERT).bind(...COLS.map(c => row[c])).run();
      added++;
    }
    const geo = await automileGeo(env, token, 35);
    await kvSet(env, 'automile_status', { ok: true, at: Date.now(), msg: `Hämtade ${Array.isArray(trips) ? trips.length : 0} resor, ${added} nya.${geo.left ? ` Hämtar vägar: ${geo.left} kvar.` : ''}`, last_trip_end: lastEnd });
  } catch (e) {
    await kvSet(env, 'automile_status', { ok: false, at: Date.now(), msg: String(e && e.message || e).slice(0, 300), last_trip_end: st.last_trip_end || 0 });
  }
}


// Hämtar GPS-punkterna för upp till `max` Automile-resor som saknar väg (Cloudflare tillåter 50 anrop per körning).
async function automileGeo(env, token, max) {
  const { results } = await env.DB.prepare("SELECT id FROM logs WHERE source='automile' AND route IS NULL AND deleted=0 ORDER BY start_ts DESC LIMIT ?").bind(max).all();
  for (const r of results) {
    const tripId = r.id.replace(/^am-/, '');
    let pts = [];
    try { const g = await amGet(env, token, `/v1/resourceowner/trips/${tripId}/geo?everyNthRecord=1&snapToRoad=true`); pts = (Array.isArray(g) ? g : []).filter(p => p.Latitude && p.Longitude).map(p => [+(+p.Latitude).toFixed(5), +(+p.Longitude).toFixed(5)]); } catch (e) { if (/ 429$/.test(e.message)) break; }
    const step = Math.max(1, Math.ceil(pts.length / 150)), simp = pts.filter((p, i) => i % step === 0 || i === pts.length - 1);
    const a = simp[0], b = simp[simp.length - 1];
    await env.DB.prepare(`UPDATE logs SET route = ?, start_lat = COALESCE(start_lat, ?), start_lng = COALESCE(start_lng, ?), end_lat = COALESCE(end_lat, ?), end_lng = COALESCE(end_lng, ?),
      updated_at = MAX(updated_at, ?), synced_at = ${NOW} WHERE id = ?`)
      .bind(JSON.stringify(simp), a ? a[0] : null, a ? a[1] : null, b ? b[0] : null, b ? b[1] : null, Date.now(), r.id).run();
  }
  const left = await env.DB.prepare("SELECT count(*) n FROM logs WHERE source='automile' AND route IS NULL AND deleted=0").first();
  return { done: results.length, left: left ? left.n : 0 };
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
  async scheduled(event, env, ctx) { ctx.waitUntil(automileSync(env, false)); },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return staticFile(req, env, ctx);
    if (!env.APP_KEY || !safeEqual(req.headers.get('x-key') || '', env.APP_KEY)) return json({ error: 'Fel nyckel' }, 401);

    try {
      if (url.pathname === '/api/config' && req.method === 'GET') {
        return json({ mapboxToken: env.MAPBOX_TOKEN || '' });
      }
      if (url.pathname === '/api/automile' && req.method === 'POST') {
        await automileSync(env, true);
        return json({ status: await kvGet(env, 'automile_status') });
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
