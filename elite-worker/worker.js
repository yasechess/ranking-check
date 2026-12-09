// Check! Academy · Candado de la clase Elite
// Cloudflare Worker. Necesita un KV namespace enlazado con el nombre ELITE.
// GET    /elite        -> dice si el alumno (por su login de Lichess) ganó el reto y, si ganó, le da el link
// POST   /elite/link   -> el entrenador guarda el link de esta semana  {link}
// DELETE /elite/link   -> el entrenador borra el link
// GET    /puzzles/yo   -> (alumno con login) calcula sus puzzles de la semana por dificultad y guarda su permiso
// GET    /puzzles      -> (público) resumen de la semana de todos los alumnos con permiso; refresca algunos viejos
// GET    /avisos       -> (entrenador) vista previa del aviso del viernes
// POST   /avisos/enviar-> (entrenador) envía ahora los avisos pendientes
// Cron (viernes): envía por mensaje privado de Lichess un aviso a quien va entre 60% y 99% del reto.
//   Necesita el secreto LICHESS_TOKEN (token de YasseQuesada con permiso msg:write).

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

function lunesUTC(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() || 7) - 1));
  return t.getTime();
}

// Dificultad elegida en Lichess ≈ rating del puzzle − tu rating de puzzles.
// Más fácil (-600) ×0.5 · fácil (-300) ×0.75 · normal ×1 · difícil (+300) ×1.5 · más difícil (+600) ×2
const NIVELES = [
  { k: 'm600', max: -450, x: 0.5 },
  { k: 'm300', max: -150, x: 0.75 },
  { k: 'n', max: 150, x: 1 },
  { k: 'p300', max: 450, x: 1.5 },
  { k: 'p600', max: Infinity, x: 2 },
];
const nivel = diff => NIVELES.find(n => diff < n.max) || NIVELES[2];
const UA = { 'User-Agent': 'CheckAcademyElite/1.0' };

async function calcularPuzzles(id, token, desde) {
  const r = await fetch(`https://lichess.org/api/puzzle/activity?since=${desde}&max=2000`, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/x-ndjson', ...UA },
  });
  if (r.status === 401 || r.status === 403) return { sinPermiso: true };
  if (!r.ok) throw new Error('lichess ' + r.status);
  const lineas = (await r.text()).split('\n').filter(l => l.trim());
  // rating de puzzles de cada día (actividad pública: rp.before del día)
  const act = await fetch(`https://lichess.org/api/user/${encodeURIComponent(id)}/activity`, { headers: UA })
    .then(x => (x.ok ? x.json() : []))
    .catch(() => []);
  const dias = (act || [])
    .filter(a => a.puzzles && a.puzzles.score && a.puzzles.score.rp)
    .map(a => ({ s: a.interval.start, e: a.interval.end, r: a.puzzles.score.rp.before }));
  const res = { ok: 0, mal: 0, pond: 0, niveles: { m600: 0, m300: 0, n: 0, p300: 0, p600: 0 }, t: Date.now() };
  let ultimo = dias.length ? dias[dias.length - 1].r : 1500;
  for (const l of lineas) {
    let e;
    try { e = JSON.parse(l); } catch (_) { continue; }
    if (!e || !e.puzzle || e.date < desde) continue;
    const d = dias.find(x => x.s <= e.date && e.date < x.e);
    const ru = d ? d.r : ultimo;
    if (d) ultimo = d.r;
    const n = nivel((e.puzzle.rating || ru) - ru);
    if (e.win) {
      res.ok++;
      res.niveles[n.k]++;
      res.pond += n.x;
    } else res.mal++;
  }
  res.pond = Math.round(res.pond * 100) / 100;
  return res;
}

async function guardarPuzzles(env, semana, id, nick, datos) {
  const meta = { nick, ...datos };
  await env.ELITE.put(`pz:${semana}:${id}`, '1', { metadata: meta, expirationTtl: 60 * 60 * 24 * 40 });
  return meta;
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
  return u && u.id ? { id: String(u.id).toLowerCase(), nombre: u.username || u.id, token: auth.slice(7) } : null;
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

const AVISO_MIN = 60, AVISO_MAX_POR_ENVIO = 40;

async function nombresWeb() {
  const c = await fetch(`${SITE}data/config.json?v=${Math.floor(Date.now() / 60000)}`).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
  return (c && c.nombres) || {};
}

function textoAviso(f, pesos, nombres) {
  const p = Object.assign({ metaReto: 200, retoMinPuzzles: 30, retoMinPartidas: 5 }, pesos || {});
  const r = f.reto || { pts: f.pts || 0, puzzles: (f.puzzles || {}).ok || 0, partidas: (f.partidas || {}).total || 0 };
  const falta = [];
  if (r.pts < p.metaReto) falta.push(`${p.metaReto - r.pts} puntos`);
  if (r.puzzles < p.retoMinPuzzles) falta.push(`${p.retoMinPuzzles - r.puzzles} puzzles bien`);
  if (r.partidas < p.retoMinPartidas) falta.push(`${p.retoMinPartidas - r.partidas} partida${p.retoMinPartidas - r.partidas === 1 ? '' : 's'}`);
  const nom = String(nombres[String(f.nick).toLowerCase()] || '').split(' ')[0] || f.nick;
  return `¡Hola ${nom}! Vas al ${f.cumplimiento}% del reto semanal de Check! Academy. Solo necesitas ${falta.join(' y ').replace(/ y (?=[^y]* y )/, ', ')} más. ` +
    `Si lo completas antes del sábado por la noche, entras a la clase Elite del domingo con Yuri González. ¡Tú puedes! ` +
    `Mira tu progreso: ${SITE}#progreso — GM Yasser Quesada`;
}

async function avisosPendientes(env, semana) {
  const d = await datosSemana(semana);
  const nombres = await nombresWeb();
  const lista = [];
  for (const f of d.filas || []) {
    if (f.estado !== 'ok' || f.cumplimiento == null || f.cumplimiento < AVISO_MIN || f.cumplimiento >= 100) continue;
    const id = String(f.nick).toLowerCase();
    const enviado = !!(await env.ELITE.get(`aviso:${semana}:${id}`));
    lista.push({ nick: f.nick, id, cumplimiento: f.cumplimiento, enviado, texto: textoAviso(f, d.pesos, nombres) });
  }
  return { lista, actualizado: d.actualizado || null };
}

async function enviarAvisos(env, semana) {
  const TOK = tokenAvisos(env);
  if (!TOK) return { error: 'Falta el secreto LICHESS_TOKEN en Cloudflare', enviados: [] };
  const { lista } = await avisosPendientes(env, semana);
  const enviados = [], fallidos = [];
  for (const a of lista.filter(x => !x.enviado).slice(0, AVISO_MAX_POR_ENVIO)) {
    const r = await fetch(`https://lichess.org/inbox/${encodeURIComponent(a.nick)}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + TOK, 'Content-Type': 'application/x-www-form-urlencoded', ...UA },
      body: new URLSearchParams({ text: a.texto }),
    });
    if (r.ok) {
      await env.ELITE.put(`aviso:${semana}:${a.id}`, String(Date.now()), { expirationTtl: 60 * 60 * 24 * 10 });
      enviados.push(a.nick);
    } else fallidos.push({ nick: a.nick, status: r.status });
    if (r.status === 429) break;
    await new Promise(z => setTimeout(z, 1500));
  }
  await env.ELITE.put(`avisolog:${semana}`, JSON.stringify({ t: Date.now(), enviados, fallidos }), { expirationTtl: 60 * 60 * 24 * 40 });
  return { enviados, fallidos };
}

function urlValida(s) {
  try {
    const u = new URL(String(s).trim());
    return u.protocol === 'https:' && String(s).length <= 600 ? u.toString() : null;
  } catch (_) {
    return null;
  }
}

// acepta el secreto con cualquier mayúscula/minúscula (LICHESS_TOKEN, Lichess_Token...)
const tokenAvisos = env => env.LICHESS_TOKEN || Object.entries(env).find(([k, v]) => k.toLowerCase() === 'lichess_token' && typeof v === 'string')?.[1];

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(enviarAvisos(env, wkId(new Date())));
  },

  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    const semana = wkId(new Date());

    if (path === '' || path === '/') return json(req, { ok: true, servicio: 'Check! Elite', semana });

    if (path === '/puzzles' && req.method === 'GET') {
      const sem = new URL(req.url).searchParams.get('semana') || semana;
      if (!/^\d{4}-W\d{2}$/.test(sem)) return json(req, { error: 'semana' }, 400);
      const alumnos = {};
      let cursor;
      do {
        const l = await env.ELITE.list({ prefix: `pz:${sem}:`, cursor });
        for (const k of l.keys) if (k.metadata) alumnos[k.name.slice(sem.length + 4)] = k.metadata;
        cursor = l.list_complete ? null : l.cursor;
      } while (cursor);
      // refrescar hasta 12 alumnos con permiso (solo la semana actual), los más viejos primero
      let refrescados = 0, pendientes = 0;
      if (sem === semana) {
        const toks = [];
        let c2;
        do {
          const l = await env.ELITE.list({ prefix: 'tok:', cursor: c2 });
          toks.push(...l.keys);
          c2 = l.list_complete ? null : l.cursor;
        } while (c2);
        const viejos = toks
          .map(k => ({ id: k.name.slice(4), nick: (k.metadata || {}).nick, t: (alumnos[k.name.slice(4)] || {}).t || 0 }))
          .filter(x => Date.now() - x.t > 2 * 3600e3)
          .sort((a, b) => a.t - b.t);
        pendientes = Math.max(0, viejos.length - 12);
        for (const v of viejos.slice(0, 12)) {
          const tok = await env.ELITE.get('tok:' + v.id);
          if (!tok) continue;
          try {
            const d = await calcularPuzzles(v.id, tok, lunesUTC(new Date()));
            if (d.sinPermiso) { await env.ELITE.delete('tok:' + v.id); continue; }
            alumnos[v.id] = await guardarPuzzles(env, semana, v.id, v.nick || v.id, d);
            refrescados++;
          } catch (_) { pendientes++; }
        }
      }
      return json(req, { semana: sem, alumnos, refrescados, pendientes });
    }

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

    if (path === '/puzzles/yo' && req.method === 'GET') {
      const d = await calcularPuzzles(yo.id, yo.token, lunesUTC(new Date()));
      if (d.sinPermiso) return json(req, { sinPermiso: true, nick: yo.nombre });
      await env.ELITE.put('tok:' + yo.id, yo.token, { metadata: { nick: yo.nombre } });
      return json(req, { semana, nick: yo.nombre, ...(await guardarPuzzles(env, semana, yo.id, yo.nombre, d)) });
    }

    if (path === '/avisos' && req.method === 'GET') {
      if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
      const { lista, actualizado } = await avisosPendientes(env, semana);
      const log = JSON.parse((await env.ELITE.get(`avisolog:${semana}`)) || 'null');
      return json(req, { semana, activo: !!tokenAvisos(env), actualizado, lista, ultimoEnvio: log });
    }

    if (path === '/avisos/enviar' && req.method === 'POST') {
      if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
      return json(req, await enviarAvisos(env, semana));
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
