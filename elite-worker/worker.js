// Check! Academy · Candado de la clase Elite
// Cloudflare Worker. Necesita un KV namespace enlazado con el nombre ELITE.
// GET    /elite        -> dice si el alumno (por su login de Lichess) ganó el reto y, si ganó, le da el link
// POST   /elite/link   -> el entrenador guarda el link de esta semana  {link}
// DELETE /elite/link   -> el entrenador borra el link

const SITE = 'https://yasechess.github.io/ranking-check/';
const ORIGINS = ['https://yasechess.github.io'];
const ADMINS = ['yassequesada']; // ids de Lichess en minúscula

function wkId(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

function cors(req) {
  const o = req.headers.get('Origin') || '';
  const ok = ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

const json = (req, data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req) },
  });

async function quienEs(req) {
  const auth = req.headers.get('Authorization') || '';
  if (!/^Bearer [A-Za-z0-9_\-]{10,200}$/.test(auth)) return null;
  const r = await fetch('https://lichess.org/api/account', {
    headers: { Authorization: auth, 'User-Agent': 'CheckAcademyElite/1.0' },
  });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? { id: String(u.id).toLowerCase(), nombre: u.username || u.id } : null;
}

async function datosSemana(semana) {
  const bust = `v=${Math.floor(Date.now() / 60000)}`;
  const ind = await fetch(`${SITE}data/indice.json?${bust}`, { cf: { cacheTtl: 60 } }).then(r => (r.ok ? r.json() : null));
  const ent = ind && ind.semanas && ind.semanas[semana];
  if (!ent || !ent.sem) return { ganadores: [], filas: [], ceros: [] };
  const url = SITE + ent.sem.replace(/^\/+/, '');
  const d = await fetch(url, { cf: { cacheTtl: 60 } }).then(r => (r.ok ? r.json() : null));
  return d || { ganadores: [], filas: [], ceros: [] };
}

function urlValida(s) {
  try {
    const u = new URL(String(s).trim());
    return u.protocol === 'https:' && String(s).length <= 600 ? u.toString() : null;
  } catch (_) {
    return null;
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    const semana = wkId(new Date());

    if (path === '' || path === '/') return json(req, { ok: true, servicio: 'Check! Elite', semana });

    const yo = await quienEs(req);
    if (!yo) return json(req, { error: 'login' }, 401);
    const admin = ADMINS.includes(yo.id);
    const guardado = JSON.parse((await env.ELITE.get('link')) || 'null');
    const linkVigente = guardado && guardado.semana === semana ? guardado : null;

    if (path === '/elite' && req.method === 'GET') {
      const d = await datosSemana(semana);
      const ganadores = (d.ganadores || []).map(n => String(n).toLowerCase());
      const gano = ganadores.includes(yo.id);
      const fila = (d.filas || []).find(f => String(f.nick).toLowerCase() === yo.id);
      const res = {
        nick: yo.nombre,
        semana,
        admin,
        gano,
        cumplimiento: fila ? fila.cumplimiento || 0 : 0,
        actualizado: d.actualizado || null,
        hayLink: !!linkVigente,
      };
      if (gano || admin) {
        res.link = linkVigente ? linkVigente.link : null;
        res.publicado = linkVigente ? linkVigente.fecha : null;
      }
      if (admin) {
        res.ganadores = d.ganadores || [];
        res.linkAnterior = guardado && !linkVigente ? guardado : null;
      }
      return json(req, res);
    }

    if (path === '/elite/link' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
      if (req.method === 'DELETE') {
        await env.ELITE.delete('link');
        return json(req, { ok: true, link: null });
      }
      let body = {};
      try {
        body = await req.json();
      } catch (_) {}
      const link = urlValida(body.link);
      if (!link) return json(req, { error: 'El link debe empezar por https://' }, 400);
      const val = { link, semana, fecha: Date.now(), por: yo.nombre };
      await env.ELITE.put('link', JSON.stringify(val));
      return json(req, { ok: true, ...val });
    }

    return json(req, { error: 'no encontrado' }, 404);
  },
};
