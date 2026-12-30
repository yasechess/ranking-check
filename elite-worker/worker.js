// Check! Academy · Candado de la clase Elite
// Cloudflare Worker. Necesita un KV namespace enlazado con el nombre ELITE.
// GET    /elite        -> dice si el alumno (por su login de Lichess) ganó el reto y, si ganó, le da el link
// POST   /elite/link   -> el entrenador guarda el link de esta semana  {link}
// DELETE /elite/link   -> el entrenador borra el link
// GET    /puzzles/yo   -> (alumno con login) calcula sus puzzles de la semana por dificultad y guarda su permiso
// GET    /puzzles      -> (público) resumen de la semana de todos los alumnos con permiso; refresca algunos viejos
// GET    /avisos       -> (entrenador) vista previa del aviso del viernes
// POST   /avisos/enviar-> (entrenador) envía ahora los avisos pendientes
// Análisis de mi juego (de pago): ver el bloque ANÁLISIS DE MI JUEGO más abajo.
// Cron (viernes): envía por mensaje privado de Lichess un aviso a quien va entre 60% y 99% del reto.
//   Necesita el secreto LICHESS_TOKEN (token de YasseQuesada con permiso msg:write).

const SITE = 'https://academiacheck.com/';                 // links que reciben los alumnos
const DATA = 'https://yasechess.github.io/ranking-check/'; // datos de la web (GitHub redirige al dominio si ya está conectado)
const ORIGINS = ['https://academiacheck.com', 'https://www.academiacheck.com', 'https://yasechess.github.io'];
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
  const ind = await fetch(`${DATA}data/indice.json?${bust}`, { cf: { cacheTtl: 60 } }).then(r => (r.ok ? r.json() : null));
  const ent = ind && ind.semanas && ind.semanas[semana];
  if (!ent || !ent.sem) return { ganadores: [], filas: [], ceros: [] };
  const url = DATA + ent.sem.replace(/^\/+/, '');
  const d = await fetch(url, { cf: { cacheTtl: 60 } }).then(r => (r.ok ? r.json() : null));
  return d || { ganadores: [], filas: [], ceros: [] };
}

const AVISO_MIN = 60, AVISO_MAX_POR_ENVIO = 40;

async function nombresWeb() {
  const c = await fetch(`${DATA}data/config.json?v=${Math.floor(Date.now() / 60000)}`).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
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
    if (f.noAlumno) continue;   // ranking abierto: el aviso es solo para alumnos de Check!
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

// mensaje manual del entrenador a una lista de nicks (campaña). Envía en tandas para no pasar los límites de Cloudflare y Lichess.
async function enviarMensajes(env, body) {
  const TOK = tokenAvisos(env);
  if (!TOK) return { error: 'Falta el secreto LICHESS_TOKEN en Cloudflare' };
  const campana = String(body.campana || '').replace(/[^\w-]/g, '').slice(0, 40);
  const texto = String(body.texto || '').trim().slice(0, 1500);
  const nicks = [...new Set((body.nicks || []).map(n => String(n).trim()).filter(n => /^[A-Za-z0-9_-]{2,30}$/.test(n)))].slice(0, 600);
  if (!campana || texto.length < 10 || !nicks.length) return { error: 'Faltan la campaña, el texto o los nicks' };
  const enviados = [], fallidos = [];
  let pendientes = 0;
  for (const nick of nicks) {
    const id = nick.toLowerCase();
    if (await env.ELITE.get(`msg:${campana}:${id}`)) continue;
    if (enviados.length + fallidos.length >= 35) { pendientes++; continue; }
    const r = await fetch(`https://lichess.org/inbox/${encodeURIComponent(nick)}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + TOK, 'Content-Type': 'application/x-www-form-urlencoded', ...UA },
      body: new URLSearchParams({ text: texto.replaceAll('{nick}', nick) }),
    });
    if (r.ok) {
      await env.ELITE.put(`msg:${campana}:${id}`, String(Date.now()), { expirationTtl: 60 * 60 * 24 * 60 });
      enviados.push(nick);
    } else {
      fallidos.push({ nick, status: r.status });
      if (r.status === 429) { pendientes += nicks.length; break; }
      if (r.status !== 429) await env.ELITE.put(`msg:${campana}:${id}`, 'fallo:' + r.status, { expirationTtl: 60 * 60 * 24 * 60 });
    }
    await new Promise(z => setTimeout(z, 1500));
  }
  return { enviados, fallidos, pendientes };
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


// ================== ANÁLISIS DE MI JUEGO (de pago) ==================
// Un pago ($4.99 con Stripe) = 3 informes, uno cada 3 meses (el 1º con video del GM), válidos 9 meses desde el pago.
// Secretos/variables en Cloudflare: STRIPE_WEBHOOK_SECRET (whsec_...), COLA_KEY (clave del proceso que hace los informes).
// KV: an:<id> = plan del alumno · cola:<pedido>:<id>:<n> = pedidos pendientes · inf:<k> = HTML del informe
//     stripe:<sesion> = pago ya procesado · huerfano:<sesion> = pago sin nick de Lichess
// POST /stripe/webhook            (Stripe) checkout.session.completed -> activa el plan (client_reference_id = nick de Lichess)
// GET  /analisis/informe?k=...    (público con el código) el informe en HTML
// GET  /analisis/yo               (alumno) estado de su plan
// POST /analisis/pedir            (alumno) pide su siguiente análisis de seguimiento
// GET  /analisis/admin            (entrenador) planes, cola y pagos sin nick
// POST /analisis/activar {nick}   (entrenador o COLA_KEY) regala/activa un plan a mano
// GET  /analisis/cola             (COLA_KEY) pedidos pendientes para el proceso
// POST /analisis/entregar         (COLA_KEY) {id,n,html,resumen} guarda el informe y avisa al alumno por Lichess
const AN_DIAS = 270;            // 9 meses (3 informes cada 3 meses, con margen)
const AN_TOTAL = 3;             // 3 informes (1º con video del GM)
const AN_MIN_DIAS = 45;         // mínimo entre análisis (para que haya partidas que comparar)
const AN_RECO_DIAS = 90;        // recomendado: cada 3 meses
const DIA = 864e5;

const nickOk = s => /^[A-Za-z0-9_-]{2,30}$/.test(String(s || ''));
const aleatorio = (n = 18) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');

async function anLeer(env, id) {
  return JSON.parse((await env.ELITE.get('an:' + id)) || 'null');
}
async function anGuardar(env, id, p) {
  await env.ELITE.put('an:' + id, JSON.stringify(p), { metadata: { nick: p.nick, ciclos: p.ciclos.length } });
}
const cicloActual = p => (p && p.ciclos.length ? p.ciclos[p.ciclos.length - 1] : null);

async function anEncolar(env, id, nick, ciclo, tipo) {
  const n = ciclo.informes.length + 1;
  const prev = ciclo.informes[ciclo.informes.length - 1] || null;
  const inf = { n, tipo, estado: 'pendiente', pedido: Date.now(), desde: prev ? prev.entregado || prev.pedido : null, previo: prev ? prev.k : null };
  ciclo.informes.push(inf);
  await env.ELITE.put(`cola:${inf.pedido}:${id}:${n}`, JSON.stringify({ id, nick, n, tipo, ciclo: ciclo.inicio }));
  return inf;
}

// Activa un plan nuevo (pago o regalo) y pide el análisis inicial
async function anActivar(env, nick, origen, ref) {
  const id = nick.toLowerCase();
  const p = (await anLeer(env, id)) || { nick, ciclos: [] };
  p.nick = nick;
  const now = Date.now();
  const ciclo = { inicio: now, vence: now + AN_DIAS * DIA, origen, ref: ref || null, informes: [] };
  p.ciclos.push(ciclo);
  await anEncolar(env, id, nick, ciclo, 'inicial');
  await anGuardar(env, id, p);
  return p;
}

// Lo que ve el alumno (y la web) de su plan
function anEstado(p) {
  const c = cicloActual(p);
  if (!c) return { activo: false };
  const now = Date.now();
  const ultimo = c.informes[c.informes.length - 1];
  const pendiente = c.informes.some(i => i.estado === 'pendiente');
  const usados = c.informes.length;
  const vigente = now < c.vence;
  const base = ultimo ? ultimo.entregado || ultimo.pedido : c.inicio;
  const desdeCuando = base + AN_MIN_DIAS * DIA;
  let puedePedir = vigente && !pendiente && usados < AN_TOTAL && now >= desdeCuando;
  let motivo = '';
  if (!vigente) motivo = 'vencido';
  else if (usados >= AN_TOTAL) motivo = 'completo';
  else if (pendiente) motivo = 'en_proceso';
  else if (now < desdeCuando) motivo = 'muy_pronto';
  return {
    activo: vigente && (usados < AN_TOTAL || pendiente),
    inicio: c.inicio,
    vence: c.vence,
    usados,
    restantes: Math.max(0, AN_TOTAL - usados),
    pendiente,
    puedePedir,
    motivo,
    desdeCuando,
    recomendado: base + AN_RECO_DIAS * DIA,
    informes: c.informes.map(i => ({ n: i.n, tipo: i.tipo, estado: i.estado, pedido: i.pedido, entregado: i.entregado || null, k: i.k || null, resumen: i.resumen || '' })),
    anteriores: p.ciclos.slice(0, -1).flatMap(x => x.informes.filter(i => i.k).map(i => ({ n: i.n, tipo: i.tipo, entregado: i.entregado, k: i.k }))),
  };
}

// Firma de Stripe: cabecera "t=...,v1=..." ; HMAC-SHA256 de "t.cuerpo" con el secreto whsec_...
async function firmaStripeOk(cuerpo, cabecera, secreto) {
  if (!cabecera || !secreto) return false;
  let t = null;
  const v1 = [];
  for (const parte of cabecera.split(',')) {
    const i = parte.indexOf('=');
    const k = parte.slice(0, i).trim(), v = parte.slice(i + 1).trim();
    if (k === 't') t = v;
    if (k === 'v1') v1.push(v);
  }
  if (!t || !v1.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${cuerpo}`));
  const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
  return v1.some(x => x.length === hex.length && [...x].reduce((a, c, i) => a | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}

async function stripeWebhook(req, env) {
  const cuerpo = await req.text();
  const secreto = String(env.STRIPE_WEBHOOK_SECRET || '').trim();
  const cab = req.headers.get('Stripe-Signature') || '';
  const ok = await firmaStripeOk(cuerpo, cab, secreto);
  if (!ok) {
    // diagnóstico sin revelar el secreto
    const t = Number((cab.match(/t=(\d+)/) || [])[1] || 0);
    const diag = !secreto ? 'falta STRIPE_WEBHOOK_SECRET' : !secreto.startsWith('whsec_') ? `el secreto no empieza por whsec_ (empieza por ${secreto.slice(0, 3)}…)` : `secreto whsec_ de ${secreto.length} caracteres`;
    return new Response(`firma no válida · ${diag} · cabecera ${cab ? 'sí' : 'no'} · desfase ${t ? Math.round(Date.now() / 1000 - t) : '?'} s`, { status: 400 });
  }
  const ev = JSON.parse(cuerpo);
  if (ev.type !== 'checkout.session.completed' && ev.type !== 'checkout.session.async_payment_succeeded') return new Response('ignorado');
  const s = ev.data.object;
  if (s.payment_status !== 'paid') return new Response('sin pagar todavía');
  if (await env.ELITE.get('stripe:' + s.id)) return new Response('ya procesado');
  let nick = s.client_reference_id;
  if (!nickOk(nick)) {
    const campo = (s.custom_fields || []).find(f => /lichess/i.test(f.key || '') || /lichess/i.test((f.label && f.label.custom) || ''));
    nick = campo && campo.text && String(campo.text.value || '').trim().replace(/^@/, '').replace(/^https?:\/\/lichess\.org\/@\//, '');
  }
  const pago = { sesion: s.id, monto: s.amount_total, moneda: s.currency, email: (s.customer_details || {}).email || null, t: Date.now() };
  if (!nickOk(nick)) {
    await env.ELITE.put('huerfano:' + s.id, JSON.stringify(pago));
    await env.ELITE.put('stripe:' + s.id, 'huerfano');
    return new Response('pago sin nick: queda para el entrenador');
  }
  // comprobar que el nick existe en Lichess y usar su forma exacta
  // solo un 404 claro de Lichess descarta el nick; si Lichess falla o limita, se acepta el nick tal cual
  let u = await fetch(`https://lichess.org/api/user/${encodeURIComponent(nick)}`, { headers: { ...UA, Accept: 'application/json' } })
    .then(async r => (r.ok ? r.json() : r.status === 404 ? null : { id: nick.toLowerCase(), username: nick }))
    .catch(() => ({ id: nick.toLowerCase(), username: nick }));
  if (!u || !u.id) {
    await env.ELITE.put('huerfano:' + s.id, JSON.stringify({ ...pago, nick }));
    await env.ELITE.put('stripe:' + s.id, 'huerfano');
    return new Response('nick no encontrado: queda para el entrenador');
  }
  await anActivar(env, u.username || nick, 'stripe', s.id);
  await env.ELITE.put('stripe:' + s.id, u.id);
  await env.ELITE.put(`pago:${Date.now()}:${u.id}`, JSON.stringify({ ...pago, nick: u.username }));
  return new Response('ok');
}

async function avisarInforme(env, nick, n, k) {
  const TOK = tokenAvisos(env);
  if (!TOK) return false;
  const url = `${SITE}#analisis`;
  const texto = n === 1
    ? `¡Hola ${nick}! Tu análisis de juego de Check! ya está listo, con tu plan de entrenamiento de 1 mes. Lo tienes aquí: ${url} (entra con tu cuenta de Lichess). ¡A entrenar! ♟️ GM Yasser Quesada`
    : `¡Hola ${nick}! Tu informe de progreso n.º ${n - 1} ya está listo: mira cuánto ha cambiado tu juego. Lo tienes aquí: ${url} (entra con tu cuenta de Lichess). ♟️ GM Yasser Quesada`;
  const r = await fetch(`https://lichess.org/inbox/${encodeURIComponent(nick)}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOK, 'Content-Type': 'application/x-www-form-urlencoded', ...UA },
    body: new URLSearchParams({ text: texto }),
  }).catch(() => null);
  return !!(r && r.ok);
}

async function listarTodo(env, prefix) {
  const out = [];
  let cursor;
  do {
    const l = await env.ELITE.list({ prefix, cursor });
    out.push(...l.keys);
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return out;
}

const colaOk = (req, env) => !!env.COLA_KEY && req.headers.get('X-Cola-Key') === env.COLA_KEY;

// Rutas que no necesitan login de Lichess. Devuelve Response o null.
async function rutasAnalisisPublicas(req, env, path) {
  if (path === '/stripe/webhook' && req.method === 'POST') return stripeWebhook(req, env);

  if (path === '/analisis/informe' && req.method === 'GET') {
    const k = new URL(req.url).searchParams.get('k') || '';
    if (!/^[a-f0-9]{24,64}$/.test(k)) return new Response('No encontrado', { status: 404 });
    const html = await env.ELITE.get('inf:' + k);
    if (!html) return new Response('Informe no encontrado', { status: 404 });
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, max-age=300', 'X-Robots-Tag': 'noindex' } });
  }

  if (path === '/analisis/cola' && req.method === 'GET') {
    if (!colaOk(req, env)) return json(req, { error: 'clave' }, 403);
    const keys = await listarTodo(env, 'cola:');
    const pedidos = [];
    for (const k of keys) {
      const c = JSON.parse((await env.ELITE.get(k.name)) || 'null');
      if (!c) continue;
      const p = await anLeer(env, c.id);
      const ciclo = p && p.ciclos.find(x => x.inicio === c.ciclo);
      const inf = ciclo && ciclo.informes.find(i => i.n === c.n);
      if (!inf || inf.estado !== 'pendiente') { await env.ELITE.delete(k.name); continue; }
      const prev = ciclo.informes.filter(i => i.n < c.n && i.estado === 'listo');
      pedidos.push({ ...c, pedido: inf.pedido, desde: inf.desde, inicioPlan: ciclo.inicio, anteriores: prev.map(i => ({ n: i.n, entregado: i.entregado, k: i.k, resumen: i.resumen || '' })) });
    }
    return json(req, { pedidos });
  }

  if (path === '/analisis/entregar' && req.method === 'POST') {
    if (!colaOk(req, env)) return json(req, { error: 'clave' }, 403);
    let b = {};
    try { b = await req.json(); } catch (_) {}
    const id = String(b.id || '').toLowerCase();
    const p = await anLeer(env, id);
    if (!p) return json(req, { error: 'sin plan' }, 404);
    let inf = null;
    for (const c of p.ciclos) for (const i of c.informes) if (i.n === Number(b.n) && i.estado === 'pendiente') inf = i;
    if (!inf) return json(req, { error: 'no hay ese pedido pendiente' }, 404);
    const html = String(b.html || '');
    if (html.length < 500 || html.length > 3e6) return json(req, { error: 'html' }, 400);
    inf.k = aleatorio(16);
    inf.estado = 'listo';
    inf.entregado = Date.now();
    inf.resumen = String(b.resumen || '').slice(0, 400);
    await env.ELITE.put('inf:' + inf.k, html);
    await anGuardar(env, id, p);
    for (const k of await listarTodo(env, 'cola:')) if (k.name.endsWith(`:${id}:${inf.n}`)) await env.ELITE.delete(k.name);
    const avisado = b.avisar === false ? false : await avisarInforme(env, p.nick, inf.n, inf.k);
    return json(req, { ok: true, k: inf.k, url: `${new URL(req.url).origin}/analisis/informe?k=${inf.k}`, avisado });
  }

  if (path === '/analisis/activar' && req.method === 'POST' && colaOk(req, env)) {
    let b = {};
    try { b = await req.json(); } catch (_) {}
    if (!nickOk(b.nick)) return json(req, { error: 'nick' }, 400);
    const p = await anActivar(env, b.nick, 'manual', b.ref || 'proceso');
    return json(req, { ok: true, estado: anEstado(p) });
  }
  return null;
}

// Rutas con login de Lichess (yo = {id, nombre}). Devuelve Response o null.
async function rutasAnalisis(req, env, path, yo, admin) {
  if (path === '/analisis/yo' && req.method === 'GET') {
    const p = await anLeer(env, yo.id);
    return json(req, { nick: yo.nombre, admin, ...(p ? anEstado(p) : { activo: false }), tuvoPlan: !!(p && p.ciclos.length) });
  }

  if (path === '/analisis/pedir' && req.method === 'POST') {
    const p = await anLeer(env, yo.id);
    if (!p) return json(req, { error: 'Todavía no tienes un análisis comprado.' }, 403);
    const e = anEstado(p);
    if (!e.puedePedir) {
      const msg = { vencido: 'Tu plan ya venció.', completo: 'Ya recibiste tus 3 informes.', en_proceso: 'Ya tienes un análisis en preparación.', muy_pronto: `Espera al menos ${AN_MIN_DIAS} días desde tu último análisis.` }[e.motivo];
      return json(req, { error: msg || 'No disponible' }, 400);
    }
    await anEncolar(env, yo.id, p.nick, cicloActual(p), 'seguimiento');
    await anGuardar(env, yo.id, p);
    return json(req, { ok: true, nick: yo.nombre, ...anEstado(p) });
  }

  if (path === '/analisis/admin' && req.method === 'GET') {
    if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
    const planes = [];
    for (const k of await listarTodo(env, 'an:')) {
      const p = await anLeer(env, k.name.slice(3));
      if (p) planes.push({ nick: p.nick, ciclos: p.ciclos.length, ...anEstado(p) });
    }
    planes.sort((a, b) => (b.informes.at(-1)?.pedido || 0) - (a.informes.at(-1)?.pedido || 0));
    const huerfanos = [];
    for (const k of await listarTodo(env, 'huerfano:')) huerfanos.push(JSON.parse((await env.ELITE.get(k.name)) || '{}'));
    const pagos = (await listarTodo(env, 'pago:')).length;
    return json(req, { planes, huerfanos, pagos, cola: (await listarTodo(env, 'cola:')).length, stripe: !!env.STRIPE_WEBHOOK_SECRET, proceso: !!env.COLA_KEY });
  }

  if (path === '/analisis/activar' && req.method === 'POST') {
    if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
    let b = {};
    try { b = await req.json(); } catch (_) {}
    const nick = String(b.nick || '').trim().replace(/^@/, '').replace(/^https?:\/\/lichess\.org\/@\//, '');
    if (!nickOk(nick)) return json(req, { error: 'nick no válido' }, 400);
    const u = await fetch(`https://lichess.org/api/user/${encodeURIComponent(nick)}`, { headers: UA }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!u || !u.id) return json(req, { error: 'Ese nick no existe en Lichess' }, 404);
    const ya = await anLeer(env, u.id);
    if (ya && anEstado(ya).activo && !b.forzar) return json(req, { error: `${u.username} ya tiene un plan activo` }, 409);
    if (b.sesion) await env.ELITE.delete('huerfano:' + b.sesion);
    const p = await anActivar(env, u.username, 'manual', b.sesion || ('regalo:' + yo.id));
    return json(req, { ok: true, nick: u.username, ...anEstado(p) });
  }
  return null;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(enviarAvisos(env, wkId(new Date())));
  },

  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    const semana = wkId(new Date());

    if (path === '' || path === '/') return json(req, { ok: true, servicio: 'Check! Elite', semana });

    const rPub = await rutasAnalisisPublicas(req, env, path);
    if (rPub) return rPub;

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

    // alumnos que el entrenador añadió a mano a la Clase Elite de esta semana (lista pública de nicks)
    const manuales = JSON.parse((await env.ELITE.get(`manual:${semana}`)) || '[]');
    if (path === '/elite/manuales' && req.method === 'GET') return json(req, { semana, manuales });

    const yo = await quienEs(req);
    if (!yo) return json(req, { error: 'login' }, 401);
    const admin = ADMINS.includes(yo.id);
    if (path.startsWith('/analisis/')) {
      const rA = await rutasAnalisis(req, env, path, yo, admin);
      if (rA) return rA;
    }
    const guardado = JSON.parse((await env.ELITE.get('link')) || 'null');
    const linkVigente = guardado && guardado.semana === semana ? guardado : null;

    if (path === '/elite' && req.method === 'GET') {
      const d = await datosSemana(semana);
      const ganadores = (d.ganadores || []).map(n => String(n).toLowerCase());
      const manual = manuales.some(n => n.toLowerCase() === yo.id);
      const gano = ganadores.includes(yo.id) || manual;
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
        res.manuales = manuales;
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

    if (path === '/elite/manual' && req.method === 'POST') {
      if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
      let body = {};
      try { body = await req.json(); } catch (_) {}
      const nick = String(body.nick || '').trim().replace(/^@/, '');
      if (!/^[A-Za-z0-9_-]{2,30}$/.test(nick)) return json(req, { error: 'nick no válido' }, 400);
      let lista = manuales.filter(n => n.toLowerCase() !== nick.toLowerCase());
      if (!body.quitar) lista.push(nick);
      lista = lista.slice(-200);
      await env.ELITE.put(`manual:${semana}`, JSON.stringify(lista), { expirationTtl: 60 * 60 * 24 * 30 });
      return json(req, { ok: true, semana, manuales: lista });
    }

    if (path === '/mensajes' && req.method === 'POST') {
      if (!admin) return json(req, { error: 'solo el entrenador' }, 403);
      let body = {};
      try { body = await req.json(); } catch (_) {}
      return json(req, await enviarMensajes(env, body));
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
