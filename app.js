'use strict';

const DATA_URL = 'https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/gamemaster.min.json';
const RANK_BASE = 'https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/rankings/';
const DATA_KEY = 'fc-data', STATE_KEY = 'fc-state';
// Zygarden's API only lets zygarden.gg itself read it from a browser, so reach it through a small relay
// (see relay-worker.js). Put the relay's address here once it's deployed, e.g. 'https://streamassist-relay.your-name.workers.dev'
const RELAY = 'https://streamassist-relay.aaronole.workers.dev';
const ZG_ORIGIN = RELAY.trim().replace(/\/$/, '').replace(/^(?!https?:\/\/)(?=.)/, 'https://') || 'https://api.zygarden.gg';
const DEFAULT_META = { cup: 'all', cp: 1500 }; // Great League
const SPRITE_BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';
const SPRITE_FILL = 0.88; // how much of the square a backup icon (border included) should fill
const SPRITE_OUTLINE = 2.1; // thickness of its dark border, in pixels of a 128px image (about 0.7px at the usual size)
const SHADOW_STYLE = 'c'; // purple haze on Shadow Pokémon: 'a' tight glow, 'b' soft haze, 'c' purple line + haze, 'd' deep aura
const SPRITE_DIRS = {
  s: 'versions/generation-ix/scarlet-violet/icons/', c: 'versions/generation-ix/champions/icons/',
  b: 'versions/generation-viii/brilliant-diamond-shining-pearl/icons/', h: 'other/home/', d: '',
};
const SPRITE_ORDER = 'scbh'; // Scarlet/Violet, then Champions, then Brilliant Diamond/Shining Pearl, then HOME (the only one that needs a drawn border)
const THEME_KEY = 'fc-theme';
const NO_RANKINGS = ['championshipseries', 'custom']; // formats PvPoke publishes no rankings for
const COLORS = { normal:'#8f979d', fire:'#d9814a', water:'#4f86c6', electric:'#d6b23a', grass:'#5d9f60', ice:'#62b8b2', fighting:'#c0566c',
  poison:'#9262b0', ground:'#b98258', flying:'#8ea3d4', psychic:'#d9737d', bug:'#93ab4a', rock:'#aa9c6e', ghost:'#6a72a8',
  dragon:'#3f7cb8', dark:'#5d5a66', steel:'#6b97a8', fairy:'#d68ccb' };

const $app = document.getElementById('app'), $modal = document.getElementById('modal');
let MOVES = {}, MONS = [], BY_ID = {}, FORMATS = [];
let RECS = {};          // current meta: speciesId -> PvPoke recommended [fast, charged, charged]
let ORDER = new Map();  // current meta: speciesId -> rank (0 = best)
let metaLoading = false, metaFailed = false;
let notice = ''; // one-line message on the setup screen
let state = load(STATE_KEY) || freshState();
let modal = null; // {type, ...} for user-opened dialogs
state.history ||= []; // saves from before line history existed
if (state.screen === 'prep' && !state.history.length) state.screen = 'lead';

/* ---------- appearance ---------- */
const themeMode = () => { try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; } };
const THEME_LABEL = { auto: 'Auto', light: 'Light', dark: 'Dark' };
function applyTheme() {
  const mode = themeMode(), root = document.documentElement;
  if (mode === 'auto') root.removeAttribute('data-theme'); else root.dataset.theme = mode;
  const dark = mode === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = dark ? '#0d1a22' : '#eef4f8';
}
function cycleTheme() {
  const next = { auto: 'light', light: 'dark', dark: 'auto' }[themeMode()];
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  applyTheme();
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

/* Portrait only on phones. Where the browser allows it (installed Android apps) the screen is really locked; iPhones
   ignore that, so when one is turned sideways the whole page is turned back so it stays upright on the phone itself. */
try { screen.orientation.lock('portrait').catch(() => {}); } catch {}
const IS_PHONE = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 700;
function updateTilt() {
  let a = typeof window.orientation === 'number' ? window.orientation : screen.orientation ? screen.orientation.angle : 0;
  a = ((a % 360) + 360) % 360; if (a === 270) a = -90;
  const sideways = IS_PHONE && (a === 90 || a === -90), root = document.documentElement;
  root.classList.toggle('tilt', sideways);
  if (sideways) root.dataset.tilt = a === 90 ? 'ccw' : 'cw'; else delete root.dataset.tilt;
}
updateTilt();
addEventListener('orientationchange', updateTilt);
addEventListener('resize', updateTilt);
if (screen.orientation) screen.orientation.addEventListener('change', updateTilt);

function freshState(meta = DEFAULT_META) {
  return { meta: { ...meta }, screen: 'setup', team: [null, null, null, null, null, null], known: {}, battle: null, undo: [], history: [] };
}
function freshBattle(lead) { return { active: lead, seen: [lead], fainted: [], log: {}, picking: false }; }

function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));

/* ---------- data ---------- */
function useData(data) {
  MOVES = Object.fromEntries(data.moves.map(m => [m.moveId, m]));
  MONS = data.pokemon.filter(p => p.released !== false);
  BY_ID = Object.fromEntries(MONS.map(p => [p.speciesId, p]));
  FORMATS = data.formats || [];
}

const isMega = id => /_(mega|primal)/.test(id);
const metaKey = m => `${m.cup}:${m.cp}`;

/* Meta dropdown: the three open leagues, then PvPoke's formats. The "mega" cups are left out because
   the open leagues already use the mega rankings. */
function metaList() {
  const seen = new Set(), list = [];
  const add = (cup, cp, title) => { const k = metaKey({ cup, cp }); if (!seen.has(k)) { seen.add(k); list.push({ cup, cp, title }); } };
  add('all', 1500, 'Great League'); add('all', 2500, 'Ultra League'); add('all', 10000, 'Master League');
  for (const f of FORMATS) if (f.cup !== 'mega' && !NO_RANKINGS.includes(f.cup)) add(f.cup, f.cp, f.title);
  return list;
}

/* Rankings for one meta: the order Pokémon are listed in, and PvPoke's recommended moveset for each.
   Open leagues rank from the mega file (it includes everyone plus the megas); movesets for non-megas
   still come from the "all" file and movesets for megas from the mega file. */
async function fetchMeta(m) {
  const get = url => fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const file = cup => get(`${RANK_BASE}${cup}/overall/rankings-${m.cp}.json`);
  const recs = {};
  const take = (list, keep) => {
    for (const x of list) {
      const moves = x.moveset.filter(id => id !== 'none');
      if (moves.length && keep(x.speciesId)) recs[x.speciesId] = moves;
    }
  };
  let order, complete = true;
  if (m.cup === 'all') {
    const [all, mega] = await Promise.allSettled([file('all'), file('mega')]);
    if (all.status !== 'fulfilled' && mega.status !== 'fulfilled') throw new Error('no rankings');
    complete = all.status === 'fulfilled' && mega.status === 'fulfilled';
    if (all.status === 'fulfilled') take(all.value, id => !isMega(id));
    if (mega.status === 'fulfilled') take(mega.value, isMega);
    order = (mega.status === 'fulfilled' ? mega : all).value.map(x => x.speciesId);
  } else {
    const list = await file(m.cup);
    take(list, () => true);
    order = list.map(x => x.speciesId);
  }
  return { data: { order, recs }, complete };
}

let metaToken = 0;
const applyMeta = d => { RECS = d.recs; ORDER = new Map(d.order.map((id, i) => [id, i])); };

/* Cached rankings are used straight away and refreshed in the background; returns false if there are none */
async function loadMeta(meta) {
  const token = ++metaToken, key = 'fc-rk-' + metaKey(meta), cached = load(key);
  const fetching = fetchMeta(meta).then(r => { if (r.complete) save(key, r.data); return r.data; }).catch(() => null);
  if (cached) {
    applyMeta(cached);
    fetching.then(d => { if (d && token === metaToken) applyMeta(d); });
    return true;
  }
  const d = await fetching;
  if (token !== metaToken) return true; // a newer selection took over
  applyMeta(d || { recs: {}, order: [] });
  return !!d;
}

async function init() {
  if (typeof SPRITE_MAP === 'undefined') await new Promise(done => {
    const el = document.createElement('script'); el.src = 'sprites.js?v=4'; el.onload = el.onerror = done; document.head.appendChild(el);
  });
  try {
    const res = await fetch(DATA_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    useData(data);
    save(DATA_KEY, { moves: data.moves, formats: data.formats, pokemon: data.pokemon.map(({ speciesId, speciesName, dex, types, fastMoves, chargedMoves, tags, released, searchPriority }) =>
      ({ speciesId, speciesName, dex, types, fastMoves, chargedMoves, tags, released, searchPriority })) });
  } catch {
    const cached = load(DATA_KEY);
    if (!cached) {
      $app.innerHTML = '<p class="loading">Couldn’t load PvPoke data.<br>Check your connection and reload.</p>';
      return;
    }
    useData(cached);
  }
  if (!state.meta || !metaList().some(m => metaKey(m) === metaKey(state.meta))) state.meta = { ...DEFAULT_META };
  // Drop anything PvPoke no longer lists
  if (state.team.some(t => t && !BY_ID[t.id])) state = freshState(state.meta);
  // First visit to a meta waits (briefly) for its rankings; later visits start from the cache
  metaFailed = !(await Promise.race([loadMeta(state.meta), new Promise(r => setTimeout(() => r(true), 8000))]));
  render();
}

/* Moves a species can have, plus anything PvPoke recommends (mega moves aren't in the base list).
   Return / Frustration are offered but not pre-selected unless recommended. */
function movePool(p) {
  const extra = p.speciesId.endsWith('_shadow') ? ['FRUSTRATION'] : (p.tags || []).includes('shadoweligible') ? ['RETURN'] : [];
  const rec = (RECS[p.speciesId] || []).filter(id => MOVES[id]);
  const isFast = id => MOVES[id].energy === 0;
  const uniq = list => [...new Set(list)].filter(id => MOVES[id]);
  const recFast = rec.filter(isFast), recCharged = rec.filter(id => !isFast(id));
  return {
    fast: uniq([...p.fastMoves, ...recFast]),
    charged: uniq([...p.chargedMoves, ...extra, ...recCharged]),
    optional: extra,
    recFast, recCharged,
  };
}

/* Default viable moves: PvPoke's recommended set, or everything except Return/Frustration if it has none */
function defaultMoves(pool) {
  if (pool.recFast.length && pool.recCharged.length) return { fast: [...pool.recFast], charged: [...pool.recCharged] };
  const keep = list => list.filter(m => !pool.optional.includes(m));
  return { fast: keep(pool.fast), charged: keep(pool.charged) };
}

/* ---------- battle math ---------- */
const mon = slot => BY_ID[state.team[slot].id];
/* Fast moves that give the same energy make identical counts, so only ask when the options differ */
const needsFast = slot => new Set(state.team[slot].fast.map(id => MOVES[id].energyGain)).size > 1;
function fastMoveFor(slot) {
  const { fast } = state.team[slot], known = state.known[slot];
  if (fast.includes(known)) return known;
  return needsFast(slot) ? null : fast[0];
}
function fastLabel(slot) {
  if (!needsFast(slot)) return state.team[slot].fast.map(id => MOVES[id].name).join(' / ');
  const id = fastMoveFor(slot);
  return id ? MOVES[id].name : null;
}

/* How many fast moves until a charged move: the next one, then double, then how far past double */
function toGo(energy, cost, gain) {
  const moves = e => Math.ceil(e / gain);
  const times = Math.floor(energy / cost);
  if (!times) return `${moves(cost - energy)} away`;
  if (times === 1) return cost * 2 <= 100 ? `${moves(cost * 2 - energy)} to ×2` : 'Ready';
  const over = Math.floor((energy - cost * 2) / gain);
  return over ? `+${over} past ×2` : 'at ×2';
}
/* Energy is replayed from the log, so correcting a fast move fixes the total.
   Log entries: 'f' = one fast move, 'g' = a fast move the app added because a charged move was thrown
   before the count reached its cost, a number = energy spent on a charged move. */
function energyOf(slot) {
  const id = fastMoveFor(slot);
  const gain = id ? MOVES[id].energyGain : 0;
  return (state.battle.log[slot] || []).reduce((e, x) => x === 'f' || x === 'g' ? Math.min(100, e + gain) : Math.max(0, e - x), 0);
}

function snapshot() {
  state.undo.push(JSON.stringify({ battle: state.battle, known: state.known }));
  if (state.undo.length > 40) state.undo.shift();
}
function undo() {
  const prev = state.undo.pop();
  if (prev) Object.assign(state, JSON.parse(prev));
}

/* ---------- rendering ---------- */
const dots = types => `<span class="dots">${types.filter(t => t !== 'none').map(t => `<span class="dot" style="background:${COLORS[t]}"></span>`).join('')}</span>`;
/* Scarlet/Violet menu icons from PokeAPI's sprite repo. Species SV lacks use their Pokémon HOME render (given a dark outline to look like the SV icons),
   then the plain sprite; each <img> steps down that list if a file is missing. */
function spriteUrls(id) {
  const base = id.replace(/_shadow$/, ''), dex = BY_ID[id] ? BY_ID[id].dex : '';
  const code = (typeof SPRITE_MAP !== 'undefined' && (SPRITE_MAP[base] || SPRITE_MAP[id])) || 's' + dex, file = code.slice(1);
  const from = SPRITE_ORDER.indexOf(code[0]);
  const urls = from < 0 ? [] : [...SPRITE_ORDER.slice(from)].map(k => SPRITE_BASE + SPRITE_DIRS[k] + file + '.png');
  urls.push(SPRITE_BASE + file + '.png');
  return urls;
}
/* Icons from Scarlet/Violet, Champions and Brilliant Diamond/Shining Pearl already have the dark border and the right size.
   Anything that has to come from HOME instead is redrawn once into a square: cropped to the visible pixels, scaled to match the size of
   the Scarlet/Violet icons, and given a dark border like theirs. Done in a canvas so it looks the same in every browser. */
const SPRITE_BAKED = new Map(); // original url -> processed image
function bakeSprite(img) {
  const src = img.src;
  if (src.startsWith('data:') || /\/(scarlet-violet|champions|brilliant-diamond-shining-pearl)\//.test(src) || !img.naturalWidth) return;
  if (!SPRITE_BAKED.has(src)) {
    let out = '';
    try {
      const N = 128, edge = SPRITE_OUTLINE;
      const sc = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * sc), h = Math.round(img.naturalHeight * sc);
      const work = document.createElement('canvas'); work.width = w; work.height = h;
      const wg = work.getContext('2d'); wg.drawImage(img, 0, 0, w, h);
      const px = wg.getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 24) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (x1 >= 0) {
        const bw = x1 - x0 + 1, bh = y1 - y0 + 1, k = Math.min(4, (N * SPRITE_FILL - 2 * edge) / Math.max(bw, bh));
        const dw = bw * k, dh = bh * k, dx = (N - dw) / 2, dy = (N - dh) / 2;
        const body = document.createElement('canvas'); body.width = N; body.height = N;
        const bg = body.getContext('2d'); bg.imageSmoothingQuality = 'high'; bg.drawImage(work, x0, y0, bw, bh, dx, dy, dw, dh);
        const ink = document.createElement('canvas'); ink.width = N; ink.height = N;   // the same shape in solid dark
        const ig = ink.getContext('2d'); ig.drawImage(body, 0, 0); ig.globalCompositeOperation = 'source-in'; ig.fillStyle = '#0a141b'; ig.fillRect(0, 0, N, N);
        const res = document.createElement('canvas'); res.width = N; res.height = N;
        const rg = res.getContext('2d');
        for (let a = 0; a < 24; a++) rg.drawImage(ink, Math.cos(a * Math.PI / 12) * edge, Math.sin(a * Math.PI / 12) * edge);
        rg.drawImage(body, 0, 0);
        out = res.toDataURL('image/png');
      }
    } catch {}
    SPRITE_BAKED.set(src, out);
  }
  const done = SPRITE_BAKED.get(src);
  if (done) img.src = done;
}
const sprite = (id, lazy = false) => {
  const [first, ...rest] = spriteUrls(id), baked = SPRITE_BAKED.get(first);
  const cls = `spr${/_shadow$/.test(id) ? ` shd shd-${SHADOW_STYLE}` : ''}`;
  return `<img class="${cls}" src="${baked || first}" crossorigin="anonymous" data-alt="${rest.join('|')}" alt="" draggable="false" ${lazy ? 'loading="lazy"' : ''} decoding="async">`;
};
const moveDot = id => `<span class="dot" style="background:${COLORS[MOVES[id].type]}"></span>`;

function render() {
  save(STATE_KEY, state);
  if (state.screen === 'setup') renderSetup();
  else if (state.screen === 'lead') renderLead();
  else if (state.screen === 'prep') renderPrep();
  else renderBattle();
  renderModal();
}

function renderSetup() {
  const slots = state.team.map((t, i) => {
    if (!t) return `<button class="slot empty" data-act="edit" data-i="${i}" ${metaLoading ? 'disabled' : ''}>+</button>`;
    const p = BY_ID[t.id];
    return `<button class="slot" data-act="edit" data-i="${i}" ${metaLoading ? 'disabled' : ''}><span class="sw md">${sprite(t.id)}</span><span class="name">${esc(p.speciesName)}</span>${dots(p.types)}
      <span class="small">${t.fast.length} fast · ${t.charged.length} charged</span></button>`;
  }).join('');
  const full = state.team.every(Boolean);
  $app.innerHTML = `<button class="corner theme" data-act="theme" aria-label="Appearance: ${THEME_LABEL[themeMode()]}" title="Appearance: ${THEME_LABEL[themeMode()]}">◐</button>
    <div class="brand"><img src="ball.png" alt="" width="32" height="32"><span>StreamAssist</span></div><h1>Opponent’s six</h1><p class="sub">Tap a slot to add a Pokémon or edit its moves.</p>
    ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
    ${state.battle ? '' : '<button class="ghost" data-act="zgOpen">Import from a Zygarden link</button>'}
    <div class="grid">${slots}</div>
    <div class="metabox"><label for="meta">Meta · orders the Pokémon list and sets default moves</label>
      <select id="meta" ${metaLoading ? 'disabled' : ''}>${metaList().map(m => `<option value="${metaKey(m)}" ${metaKey(m) === metaKey(state.meta) ? 'selected' : ''}>${esc(m.title)}</option>`).join('')}</select>
      <span class="small">${metaLoading ? 'Loading rankings…' : metaFailed ? 'Couldn’t load rankings for this meta, so every move is pre-selected.' : ''}</span></div>
    <button class="primary" data-act="ready" ${full ? '' : 'disabled'}>${state.battle ? 'Resume battle' : 'Ready'}</button>`;
}

function renderLead() {
  const slots = state.team.map((t, i) => {
    const p = mon(i), label = fastLabel(i);
    return `<button class="slot" data-act="lead" data-i="${i}"><span class="sw md">${sprite(state.team[i].id)}</span><span class="name">${esc(p.speciesName)}</span>${dots(p.types)}
      <span class="small">${label ? esc(label) : 'fast move unknown'}</span></button>`;
  }).join('');
  $app.innerHTML = `<button class="corner menu" data-act="menu" aria-label="Menu">☰</button>
    <h1>Select Lead</h1><div class="grid">${slots}</div>`;
}

function trayTile(slot, act) {
  const fainted = state.battle.fainted.includes(slot);
  const id = fastMoveFor(slot), energy = energyOf(slot);
  const count = id ? Math.floor(energy / MOVES[id].energyGain) : '–';
  return `<button class="tile ${fainted ? 'fainted' : ''}" ${fainted ? 'disabled' : `data-act="${act}" data-i="${slot}"`}>
    <span class="sw sm">${sprite(state.team[slot].id)}</span><span>${esc(mon(slot).speciesName)}</span>
    <span class="tcount">${count}</span><span class="tlabel">count</span><span class="tenergy">${energy} energy</span></button>`;
}

function chargedButtons(slot, energy, gain) {
  const groups = new Map();
  for (const id of state.team[slot].charged) {
    const cost = MOVES[id].energy;
    if (!groups.has(cost)) groups.set(cost, []);
    groups.get(cost).push(id);
  }
  return [...groups].sort((a, b) => a[0] - b[0]).map(([cost, ids], index) => {
    const pie = shade => {
      const step = 360 / ids.length;
      const stops = ids.map((id, i) => {
        const color = `color-mix(in srgb, ${COLORS[MOVES[id].type]}, var(--shade) ${shade}%)`;
        const end = (i + 1) * step;
        return ids.length > 1 ? `${color} ${i * step}deg ${end - 2}deg, var(--card) ${end - 2}deg ${end}deg` : `${color} 0deg 360deg`;
      });
      return `conic-gradient(${stops.join(',')})`;
    };
    // Layer 1 = first move's worth, layer 2 = second, layer 3 = beyond two
    const layers = [[0, 0], [1, 38], [2, 65]].map(([n, shade]) => {
      const fill = Math.max(0, Math.min(1, energy / cost - n));
      return fill ? `<i style="background:${pie(shade)};clip-path:inset(${(1 - fill) * 100}% 0 0 0)"></i>` : '';
    }).join('');
    const times = Math.floor(energy / cost);
    const togo = toGo(energy, cost, gain);
    return `<button class="move ${times ? 'ready' : ''}" data-act="throw" data-cost="${cost}">
      <span class="cost">${cost}</span><span class="keycap">${index + 1}</span>
      <span class="circle"><i style="background:${pie(0)};opacity:.25"></i>${layers}${times > 1 ? `<span class="times">×${times}</span>` : ''}</span>
      <span class="togo">${togo}</span>
      <span class="mname">${ids.map(id => esc(MOVES[id].name)).join('<br>')}</span></button>`;
  }).join('');
}

/* "Potential Backline" peek: the five they aren't using. Seen ones are highlighted, KO'd ones crossed out,
   and once all three are known the rest are marked as not in this line. */
function peekHtml() {
  const b = state.battle, full = b.seen.length >= 3;
  const rows = [0, 1, 2, 3, 4, 5].filter(s => s !== b.active).map(s => {
    const ko = b.fainted.includes(s), seen = b.seen.includes(s);
    const cls = ko ? 'fainted' : seen ? 'seen' : full ? 'out' : '';
    const tag = ko ? 'fainted' : seen ? 'seen' : full ? 'not in line' : '';
    return `<div class="pk ${cls}"><span class="sw sm">${sprite(state.team[s].id)}</span><span class="nm">${esc(mon(s).speciesName)}</span><span class="tg">${tag}</span></div>`;
  }).join('');
  return `<div class="peek" tabindex="0" role="button" aria-label="What's in the back?"><span class="pl">Potential<br>Backline</span>
    <div class="peekpop"><div class="pkh">What's in the back?</div>${rows}</div></div>`;
}

function renderBattle() {
  const b = state.battle, slot = b.active, p = mon(slot), id = fastMoveFor(slot);
  const move = id && MOVES[id];
  const energy = energyOf(slot);
  const count = move ? Math.floor(energy / move.energyGain) : 0;
  const bench = b.seen.filter(s => s !== slot);
  let tray = bench.map(s => trayTile(s, 'switch')).join('');
  if (b.seen.length < 3) tray += `<button class="tile" data-act="unknown">SWITCH</button>`;
  const solo = needsFast(slot) || state.team[slot].fast.length === 1;
  const tag = needsFast(slot) ? 'button' : 'span';
  const chip = move
    ? `<${tag} class="chip" data-act="fast"><span class="dot" style="background:${solo ? COLORS[move.type] : '#9aa8b1'}"></span>${esc(fastLabel(slot))} · +${move.energyGain}</${tag}>`
    : `<button class="chip pick" data-act="fast">Choose fast move</button>`;

  $app.innerHTML = `
    <button class="corner ko" data-act="ko" ${b.fainted.includes(slot) ? 'disabled' : ''}>KO</button>
    <button class="corner menu" data-act="menu" aria-label="Menu">☰</button>
    <div class="hud"><div class="name"><span class="sw hs">${sprite(state.team[slot].id)}</span>${esc(p.speciesName)}</div>${chip}</div>
    <div class="countrow">
      <button class="minus" data-act="minus" aria-label="Undo last tap" ${(b.log[slot] || []).length ? '' : 'disabled'}>−</button>
      <div class="count">${count}</div>${peekHtml()}
    </div>
    <div class="energy">${energy} / 100 energy</div>
    <div class="bar"><i style="width:${energy}%"></i></div>
    <div class="field">
      <div class="tapzone" data-tap>Tap for each<br>fast move<span class="kbd-hint">or press Space</span></div>
      <div class="tray">${tray}</div>
    </div>
    <div class="charged">${chargedButtons(slot, energy, move ? move.energyGain : 1)}</div>`;
  // Five or more circles wrap onto two rows so the names stay readable
  const row = $app.querySelector('.charged');
  row.classList.toggle('many', row.children.length > 4);
}

/* ---------- line history ---------- */
/* A finished battle is saved as the Pokémon seen (lead first) and which fainted, by species so team edits can't scramble it */
const touched = b => b.seen.length > 1 || b.fainted.length || Object.values(b.log).some(l => l.length);
function archive(result) {
  const b = state.battle, id = s => state.team[s].id;
  state.history.push({ seen: b.seen.map(id), fainted: b.fainted.map(id), result });
}
function histStats() {
  const brought = {}, led = {};
  for (const line of state.history) line.seen.forEach((id, i) => { brought[id] = (brought[id] || 0) + 1; if (!i) led[id] = (led[id] || 0) + 1; });
  return { brought, led };
}
function lineRow(line, n) {
  const cells = [0, 1, 2].map(i => {
    const id = line.seen[i];
    if (!id || !BY_ID[id]) return `<span class="lc unk"><span class="sw md"><span class="q">?</span></span><span class="ln">not seen</span></span>`;
    return `<span class="lc">${i ? '' : '<span class="lead">LEAD</span>'}<span class="sw md">${sprite(id)}</span><span class="ln">${esc(BY_ID[id].speciesName)}</span></span>`;
  }).join('');
  const res = line.result === 'won' ? 'Win' : line.result === 'lost' ? 'Loss' : '';
  return `<div class="line ${line.result || ''}"><span class="gn">Game ${n}${res ? ` · ${res}` : ''}</span><div class="cells">${cells}</div></div>`;
}
function historyHtml() {
  const { brought, led } = histStats();
  const lines = state.history.map((l, i) => lineRow(l, i + 1)).join('') || '<p class="hint">No finished battles yet.</p>';
  const six = state.team.filter(Boolean).map(t => {
    const n = brought[t.id] || 0;
    return `<div class="sx"><span class="sw md">${sprite(t.id)}</span><span class="ln">${esc(BY_ID[t.id].speciesName)}</span>
      <span class="tg">${n ? `brought ${n}×${led[t.id] ? ` · led ${led[t.id]}×` : ''}` : 'not brought yet'}</span></div>`;
  }).join('');
  return `<h3>Line history</h3>${lines}<h3>Their six</h3><div class="sixgrid">${six}</div>`;
}
function renderPrep() {
  $app.innerHTML = `<button class="corner menu" data-act="menu" aria-label="Menu">☰</button>
    <h1>Battle Prep</h1><p class="sub">Game ${state.history.length + 1} next · what they’ve brought so far</p>
    <div class="prepbody">${historyHtml()}</div>
    <button class="primary" data-act="toLead">Next battle</button>
    <button class="link ctr" data-act="movesets">Edit movesets</button>`;
}

/* ---------- dialogs ---------- */
const sheet = (html, tall) => `<div class="sheet ${tall ? 'tall' : ''}">${html}</div>`;
const closeBtn = (label = 'Cancel') => `<button class="link" data-act="close">${label}</button>`;

/* Dialogs the battle state requires come first, then ones the user opened. */
function renderModal() {
  let html = '';
  const b = state.battle;
  if (modal) html = DIALOGS[modal.type]();
  else if (state.screen === 'battle') {
    if (b.fainted.length === 3) {
      html = sheet(`<h2>All three fainted</h2><button class="primary" data-act="newBattle">Next battle</button>
        <button class="link" data-act="undo">Undo last KO</button>`);
    } else if (b.picking || (b.fainted.includes(b.active))) {
      html = DIALOGS.pick();
    } else if (!fastMoveFor(b.active)) {
      html = DIALOGS.fast();
    }
  }
  $modal.innerHTML = html;
  $modal.hidden = !html;
}

const DIALOGS = {
  search() {
    return sheet(`<div class="head"><h2>Add Pokémon</h2>${closeBtn()}</div>
      <input id="q" type="search" placeholder="Type a name…" autocomplete="off" autocorrect="off" spellcheck="false">
      <div class="scroll" id="results">${searchResults('')}</div>`, true);
  },
  moves() {
    const { draft } = modal, p = BY_ID[draft.id], pool = movePool(p);
    const list = kind => pool[kind].map(id => {
      const m = MOVES[id], on = draft[kind].includes(id);
      const info = kind === 'fast' ? `+${m.energyGain} energy · ${m.turns || m.cooldown / 500} turn${(m.turns || m.cooldown / 500) > 1 ? 's' : ''}` : `${m.energy} energy`;
      return `<button class="row ${on ? 'on' : 'off'}" data-act="toggle" data-kind="${kind}" data-id="${id}">${moveDot(id)}${esc(m.name)}<span class="info">${info}</span></button>`;
    }).join('');
    const head = (title, kind) => `<div class="head">${title}<span><button class="link" data-act="all" data-kind="${kind}">All</button><button class="link" data-act="none" data-kind="${kind}">None</button></span></div>`;
    const ok = draft.fast.length && draft.charged.length;
    return sheet(`<div class="head3">${closeBtn()}
        <button class="who" data-act="change" aria-label="Change Pokémon"><span class="sw lg">${sprite(draft.id)}</span><span class="wn">${esc(p.speciesName)}<i>⌄</i></span></button>
        <button class="link save" data-act="saveMoves" ${ok ? '' : 'disabled'}>Save</button></div>
      <div class="scroll" id="movelist">${head('Viable fast moves', 'fast')}${list('fast')}${head('Viable charged moves', 'charged')}${list('charged')}</div>`, true);
  },
  fast() {
    const slot = state.battle.active;
    const rows = state.team[slot].fast.map(id => `<button class="row" data-act="setFast" data-id="${id}">${moveDot(id)}${esc(MOVES[id].name)}<span class="info">+${MOVES[id].energyGain} energy</span></button>`).join('');
    const back = modal ? closeBtn() : state.undo.length ? '<button class="link" data-act="undo">Back</button>' : '<button class="link" data-act="newBattle">Change lead</button>';
    const edit = modal ? '' : '<button class="link" data-act="movesets">Move not listed? Update movesets</button>';
    return sheet(`<h2>${esc(mon(slot).speciesName)}’s fast move?</h2><div class="scroll">${rows}</div>${edit}${back}`);
  },
  pick() {
    const b = state.battle, forced = b.fainted.includes(b.active);
    const known = b.seen.filter(s => s !== b.active && !b.fainted.includes(s));
    // After a KO, offer known survivors; an unseen Pokémon is available until all three are revealed
    const unseen = b.seen.length < 3 ? [0,1,2,3,4,5].filter(s => !b.seen.includes(s)) : [];
    const row = (s, note) => `<button class="row" data-act="switch" data-i="${s}"><span class="sw sm">${sprite(state.team[s].id)}</span>${esc(mon(s).speciesName)}<span class="info">${note}</span></button>`;
    const rows = (forced ? known.map(s => row(s, `seen · ${energyOf(s)} energy`)).join('') : '') +
      (unseen.length && forced && known.length ? '<div class="head">Or someone new</div>' : '') + unseen.map(s => row(s, '')).join('');
    return sheet(`<h2>${forced ? 'Who came in?' : 'Switch to…'}</h2><div class="scroll">${rows}</div>
      <button class="link" data-act="${forced ? 'undo' : 'cancelPick'}">${forced ? 'Undo KO' : 'Cancel'}</button>`);
  },
  menu() {
    const inBattle = state.screen === 'battle';
    const item = (act, label, note, cls = '') => `<button class="row ${cls}" data-act="${act}">${label}<span class="info">${note}</span></button>`;
    return sheet(`<h2>Menu</h2>
      ${inBattle ? item('undo', 'Undo last action', 'tap, switch or KO') : ''}
      ${inBattle ? item('newBattle', 'End battle', 'saves their line') : ''}
      ${state.history.length && state.screen !== 'prep' ? item('showHistory', 'Line history', `${state.history.length} game${state.history.length > 1 ? 's' : ''}`) : ''}
      ${item('movesets', 'Update movesets', '')}
      ${item('theme', 'Appearance', THEME_LABEL[themeMode()])}
      ${item('confirmEnd', 'End set', 'erases everything', 'danger')}
      ${closeBtn('Close')}`);
  },
  zg() {
    const m = modal;
    let api = '';
    try { const i = zgParse(m.url || ''); api = i.ids.length ? `${i.base}/matchup/${i.ids[0]}` : i.api; } catch {}
    const manual = m.manual
      ? `<p class="hint">${api ? `Open <a href="${esc(api)}" target="_blank" rel="noopener">this page</a>, select all, copy, and paste it here.` : 'Paste the matchup link above first, then open the data page it gives you.'}</p>
         <textarea id="zjson" rows="4" placeholder="Paste the page’s text here" spellcheck="false">${esc(m.json || '')}</textarea>
         <button class="primary" data-act="zgJson" ${m.busy ? 'disabled' : ''}>Use pasted data</button>`
      : '<button class="link" data-act="zgManual">Paste the data instead</button>';
    return sheet(`<div class="head"><h2>Import from Zygarden</h2>${closeBtn()}</div>
      <p class="hint">Paste a matchup link from Zygarden. You’ll confirm which side is your opponent, and their six are filled in with PvPoke’s recommended moves.</p>
      <input id="zurl" type="url" placeholder="https://zygarden.gg/matchup/…" value="${esc(m.url || '')}" autocomplete="off" autocorrect="off" spellcheck="false">
      <button class="primary" data-act="zgGo" ${m.busy ? 'disabled' : ''}>${m.busy ? 'Loading…' : 'Find teams'}</button>
      ${m.error ? `<p class="err">${esc(m.error)}</p>` : ''}
      ${m.detail ? `<p class="detail">Details: ${esc(m.detail)}${m.tried ? `<br>Tried: <a href="${esc(m.tried)}" target="_blank" rel="noopener">${esc(m.tried)}</a>` : ''}</p>` : ''}${manual}`);
  },
  zgPick() {
    const many = modal.entries.length > 3;
    return sheet(`<div class="head"><h2>${esc(modal.title || 'Who’s your opponent?')}</h2>${closeBtn()}</div>
      ${many ? '<input id="zq" type="search" placeholder="Search players…" autocomplete="off" autocorrect="off" spellcheck="false">' : ''}
      <div class="scroll" id="zlist">${zgList('')}</div>`, many);
  },
  result() {
    return sheet(`<h2>How did the game end?</h2>
      <button class="primary win" data-act="finish" data-result="won">Win</button>
      <button class="primary lose" data-act="finish" data-result="lost">Loss</button>${closeBtn()}`);
  },
  history() {
    return sheet(`<div class="head"><h2>Line history</h2>${closeBtn('Close')}</div><div class="scroll">${historyHtml()}</div>`, true);
  },
  confirm() {
    return sheet(`<h2>End this set?</h2><p style="text-align:center">The team of six and all known moves will be erased.</p>
      <button class="primary dng" data-act="endSet">End set</button>${closeBtn()}`);
  },
};

function searchResults(query) {
  const q = query.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const rank = p => ORDER.has(p.speciesId) ? ORDER.get(p.speciesId) : 1e6; // unranked go last
  const clean = p => p.speciesName.toLowerCase().replace(/[^a-z0-9 ]/g, '');
  const takenDex = new Set(state.team.filter((t, i) => t && i !== modal.i).map(t => BY_ID[t.id].dex));
  return MONS.filter(p => !takenDex.has(p.dex) && q.split(' ').every(w => clean(p).includes(w)))
    .sort((a, b) => (clean(b).startsWith(q) - clean(a).startsWith(q)) || (rank(a) - rank(b)) || a.speciesName.localeCompare(b.speciesName))
    .slice(0, 50)
    .map(p => `<button class="row" data-act="choose" data-id="${p.speciesId}"><span class="sw sm">${sprite(p.speciesId, true)}</span>${esc(p.speciesName)}<span class="info">${dots(p.types)}</span></button>`).join('')
    || '<p>No match.</p>';
}

/* ---------- actions ---------- */
function openMoves(i, id) {
  const current = state.team[i];
  modal = { type: 'moves', i, draft: current && current.id === id
    ? { id, fast: [...current.fast], charged: [...current.charged] }
    : { id, ...defaultMoves(movePool(BY_ID[id])) } };
}

function switchTo(slot) {
  const b = state.battle;
  snapshot();
  if (!b.seen.includes(slot)) b.seen.push(slot);
  b.active = slot;
  b.picking = false;
}

/* ---------- Zygarden import ---------- */
/* Matchup page link -> the data behind it (same ids on api.zygarden.gg). When the link carries a matchup id
   (the individual game's id comes first in team events) the matchup itself says who is playing whom. */
function zgParse(link) {
  let u;
  try { u = new URL(link.trim()); } catch { throw new Error('Paste the full Zygarden matchup link.'); }
  const m = u.pathname.match(/^\/(?:api\/v2|matchup)\/(player|community)\/([^/]+)\/tournament\/([^/]+)/);
  if (!m || !/(^|\.)zygarden\.gg$/.test(u.hostname)) throw new Error('That doesn’t look like a Zygarden matchup link.');
  const q = u.searchParams, direct = u.pathname.match(/\/matchup\/([^/]+)$/);
  const base = `${ZG_ORIGIN}/api/v2/${m[1]}/${m[2]}/tournament/${m[3]}`;
  return { kind: m[1], id: m[2], base, api: base + u.search, teamId: q.get('teamId'),
    ids: direct ? [direct[1]] : [q.get('subMatchupId'), q.get('matchupId')].filter(Boolean) };
}

/* A matchup has exactly two sides. CP limit isn't included, so infer the league from the highest CP on the team. */
function zgMatchup(j) {
  const league = roster => {
    const top = Math.max(0, ...roster.map(r => r.combatPower || 0));
    return !top ? undefined : top <= 1500 ? 1500 : top <= 2500 ? 2500 : 10000;
  };
  return [j.participant1, j.participant2].filter(p => p && p.roster && p.roster.length)
    .map(p => ({ id: p.id, name: p.name, roster: p.roster, cp: league(p.roster) }));
}

/* Everyone with a registered team: solo players, or team members (skipping your own team when the link names it) */
function zgEntries(t, teamId) {
  const out = [];
  const add = (p, team) => { if (p.roster && p.roster.length) out.push({ name: p.name, team, roster: p.roster, cp: (p.meta || t.meta || {}).cpLimit }); };
  for (const p of t.participants || []) {
    if (p.members) { if (p.id !== teamId) p.members.forEach(m => add(m, p.name)); }
    else add(p, null);
  }
  return out;
}

function zgList(q) {
  q = q.toLowerCase().trim();
  const short = r => (r.isShadow ? 'Shadow ' : '') + r.name.replace(' Form)', ')');
  return modal.entries.map((e, i) => ({ e, i }))
    .filter(({ e }) => !q || e.name.toLowerCase().includes(q) || (e.team || '').toLowerCase().includes(q))
    .sort((a, b) => a.e.name.toLowerCase().localeCompare(b.e.name.toLowerCase()))
    .map(({ e, i }) => `<button class="row" data-act="zgChoose" data-i="${i}"><span class="stack"><span>${esc(e.name)}${e.team ? ` <span class="small">· ${esc(e.team)}</span>` : ''}</span>
      <span class="sub2">${esc(e.roster.map(short).join(', '))}</span></span></button>`).join('') || '<p>No match.</p>';
}

function zgSpecies(r) {
  const shadow = r.id + '_shadow';
  if (r.isShadow && BY_ID[shadow]) return shadow;
  if (BY_ID[r.id]) return r.id;
  const norm = s => s.toLowerCase().replace(' form)', ')').replace(/[^a-z0-9]/g, '');
  const hit = MONS.find(p => norm(p.speciesName) === norm(r.name + (r.isShadow ? ' (Shadow)' : '')));
  return hit ? hit.speciesId : null;
}

/* A failed request (blocked, offline) as opposed to a bug in our own code */
const zgNetwork = e => e instanceof TypeError && /fetch|network|load failed/i.test(e.message);

async function zgRun(fromJson) {
  const m = modal;
  m.error = ''; m.detail = ''; m.busy = true; render();
  let tried = '', cause = null;
  try {
    let info = null;
    try { info = zgParse(m.url || ''); } catch (e) { if (!fromJson) throw e; }
    let data = null;
    if (fromJson) data = JSON.parse(m.json || '');
    else {
      const get = async url => {
        tried = url;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Zygarden answered ${res.status}.`);
        return res.json();
      };
      try {
        for (const mid of info.ids) {
          try {
            const j = await get(`${info.base}/matchup/${mid}`);
            if (j.participant1 && j.participant2) { data = j; break; }
          } catch (e) { if (zgNetwork(e)) throw e; }
        }
        if (!data) data = await get(info.api);
      } catch (e) {
        if (!zgNetwork(e)) throw e;
        cause = e;
        m.manual = true;
        throw new Error(RELAY
          ? 'Couldn’t reach the relay. Check its address in app.js, or use the paste option below.'
          : 'Zygarden only lets its own site read its data from a browser, so this needs a small relay (see relay-worker.js). Until then, use the paste option below.');
      }
    }
    const isMatchup = !!(data.participant1 && data.participant2);
    const entries = isMatchup ? zgMatchup(data) : zgEntries(data, info && info.teamId);
    if (!entries.length) throw new Error('No team lists are visible there yet.');
    if (modal !== m) return;
    if (isMatchup && info && info.kind === 'player') {
      // A player link names one side; the opponent is the other
      const other = entries.filter(e => e.id !== info.id);
      if (other.length === 1 && other.length < entries.length) return zgImport(other[0]);
    }
    if (!isMatchup && entries.length === 1) return zgImport(entries[0]);
    modal = { type: 'zgPick', entries, title: isMatchup ? 'Which side is your opponent?' : 'Who’s your opponent?' };
  } catch (e) {
    console.error('Zygarden import', e);
    m.error = e instanceof SyntaxError ? 'That doesn’t look like the data from the link.' : e.message;
    m.detail = `${(cause || e).name}: ${(cause || e).message}`;
    m.tried = tried;
  }
  m.busy = false; render();
}

/* Fill the six slots from a roster. The meta follows the player's CP limit (unless it already matches),
   and each Pokémon gets that meta's recommended moves. */
async function zgImport(entry) {
  const cp = entry.cp >= 9999 ? 10000 : entry.cp;
  if ([1500, 2500, 10000].includes(cp) && state.meta.cp !== cp) state.meta = { cup: 'all', cp };
  modal = null; metaLoading = true; metaFailed = false; render();
  const ok = await loadMeta(state.meta);
  metaLoading = false; metaFailed = !ok;
  const team = [], missed = [];
  for (const r of entry.roster.slice(0, 6)) {
    const id = zgSpecies(r);
    if (id) team.push({ id, ...defaultMoves(movePool(BY_ID[id])) }); else missed.push(r.name);
  }
  while (team.length < 6) team.push(null);
  state.team = team; state.known = {}; state.undo = []; state.battle = null; state.history = []; state.screen = 'setup';
  notice = `Imported ${entry.name}’s team.` + (missed.length ? ` Couldn’t match ${missed.join(', ')}, so add that one by hand.` : '');
  render();
}

const ACTIONS = {
  zgOpen: () => { modal = { type: 'zg', url: '', json: '', manual: false, error: '', busy: false }; },
  zgGo: () => { zgRun(false); },
  zgJson: () => { zgRun(true); },
  zgManual: () => { modal.manual = true; },
  zgChoose: d => { zgImport(modal.entries[+d.i]); },
  edit: d => { const i = +d.i, t = state.team[i]; if (t) openMoves(i, t.id); else modal = { type: 'search', i }; },
  change: () => { modal = { type: 'search', i: modal.i }; },
  choose: d => openMoves(modal.i, d.id),
  toggle: d => { const list = modal.draft[d.kind], n = list.indexOf(d.id); n < 0 ? list.push(d.id) : list.splice(n, 1); },
  all: d => { modal.draft[d.kind] = movePool(BY_ID[modal.draft.id])[d.kind]; },
  none: d => { modal.draft[d.kind] = []; },
  saveMoves: () => {
    const { i, draft } = modal, old = state.team[i];
    const pool = movePool(BY_ID[draft.id]);
    for (const k of ['fast', 'charged']) draft[k] = pool[k].filter(m => draft[k].includes(m));
    if (old && old.id !== draft.id) {
      delete state.known[i];
      if (state.battle) delete state.battle.log[i];
    }
    // Remember a lone fast move, so widening the list later doesn't forget it
    if (old && old.id === draft.id && old.fast.length === 1) state.known[i] = old.fast[0];
    state.team[i] = draft;
    if (old && old.id !== draft.id) state.undo = [];
    modal = null;
  },
  ready: () => { notice = ''; state.screen = state.battle ? 'battle' : state.history.length ? 'prep' : 'lead'; },
  toLead: () => { state.screen = 'lead'; },
  theme: () => { cycleTheme(); },
  showHistory: () => { modal = { type: 'history' }; },
  lead: d => { state.battle = freshBattle(+d.i); state.undo = []; state.screen = 'battle'; },
  fast: () => { if (needsFast(state.battle.active)) modal = { type: 'fast' }; },
  setFast: d => {
    snapshot();
    state.known[state.battle.active] = d.id;
    modal = null;
  },
  minus: () => {
    snapshot();
    const log = state.battle.log[state.battle.active];
    // Taking back a charged move also takes back the fast moves that were added to reach it
    if (typeof log.pop() === 'number') while (log[log.length - 1] === 'g') log.pop();
  },
  throw: d => {
    const b = state.battle;
    if (b.fainted.includes(b.active)) return;
    snapshot();
    const cost = +d.cost, log = (b.log[b.active] ||= []), id = fastMoveFor(b.active);
    // They can't land on exactly enough energy by luck, so if the count was short, we missed fast moves: add them
    if (id) {
      const gain = MOVES[id].energyGain, have = energyOf(b.active);
      for (let n = have < cost ? Math.ceil((cost - have) / gain) : 0; n > 0; n--) log.push('g');
    }
    log.push(cost);
  },
  unknown: () => { state.battle.picking = true; },
  cancelPick: () => { state.battle.picking = false; },
  switch: d => switchTo(+d.i),
  ko: () => {
    const b = state.battle;
    snapshot();
    b.fainted.push(b.active);
    b.picking = false;
    // All three revealed and only one left standing: no choice to make
    const left = b.seen.filter(s => !b.fainted.includes(s));
    if (b.seen.length === 3 && left.length === 1) b.active = left[0];
  },
  menu: () => { modal = { type: 'menu' }; },
  close: () => { modal = null; },
  undo: () => { undo(); modal = null; },
  // Ending a battle asks who won; one nothing was done in just goes back to picking a lead
  newBattle: () => {
    if (state.battle && touched(state.battle)) { modal = { type: 'result' }; return; }
    state.battle = null; state.undo = []; state.screen = 'lead'; modal = null;
  },
  finish: d => { archive(d.result); state.battle = null; state.undo = []; state.screen = 'prep'; modal = null; },
  movesets: () => { state.screen = 'setup'; modal = null; },
  confirmEnd: () => { modal = { type: 'confirm' }; },
  endSet: () => { state = freshState(state.meta); modal = null; },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const scroller = document.getElementById('movelist'), top = scroller ? scroller.scrollTop : 0;
  ACTIONS[el.dataset.act](el.dataset);
  render();
  if (modal?.type === 'search') document.getElementById('q').focus();
  const after = document.getElementById('movelist');
  if (after) after.scrollTop = top;
});

/* Fast move taps register on touch-down so quick tapping doesn't drop any. */
function tapFast() {
  const b = state.battle, slot = b.active;
  if (!fastMoveFor(slot) || b.fainted.includes(slot) || energyOf(slot) >= 100) return;
  snapshot();
  (b.log[slot] ||= []).push('f');
  render();
}
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('[data-tap]')) return;
  e.preventDefault();
  tapFast();
});

/* Desktop shortcuts: Space = a fast move, 1 2 3 … = the charged move circles from left to right */
const HAS_KEYBOARD = matchMedia('(hover: hover) and (pointer: fine)').matches;
document.addEventListener('keydown', e => {
  if (!HAS_KEYBOARD || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (state.screen !== 'battle' || !state.battle || !$modal.hidden || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (e.key === ' ') { e.preventDefault(); tapFast(); }
  else if (/^[1-9]$/.test(e.key)) {
    const btn = document.querySelectorAll('.move[data-act=throw]')[+e.key - 1];
    if (btn) { e.preventDefault(); btn.click(); }
  }
});

document.addEventListener('change', async e => {
  if (e.target.id !== 'meta') return;
  const [cup, cp] = e.target.value.split(':');
  state.meta = { cup, cp: +cp };
  const mine = metaKey(state.meta);
  metaLoading = true; metaFailed = false; render();
  const ok = await loadMeta(state.meta);
  if (metaKey(state.meta) !== mine) return;
  metaLoading = false; metaFailed = !ok; render();
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') document.getElementById('results').innerHTML = searchResults(e.target.value);
  if (e.target.id === 'zurl' && modal) modal.url = e.target.value;
  if (e.target.id === 'zjson' && modal) modal.json = e.target.value;
  if (e.target.id === 'zq' && modal) document.getElementById('zlist').innerHTML = zgList(e.target.value);
});

document.addEventListener('load', e => { if (e.target instanceof HTMLImageElement && e.target.classList.contains('spr')) bakeSprite(e.target); }, true);

/* Step down the sprite list when an image is missing */
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('spr')) return;
  const next = (img.dataset.alt || '').split('|').filter(Boolean);
  if (next.length) { img.src = next.shift(); img.dataset.alt = next.join('|'); } else img.classList.add('gone');
}, true);

/* "Back" peek: hover with a mouse; press and hold on touch (it disappears the moment you let go) */
let peekHeld = null;
const peekOf = e => e.target.closest && e.target.closest('.peek');
document.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') peekOf(e)?.classList.add('open'); });
document.addEventListener('pointerout', e => {
  const p = peekOf(e);
  if (e.pointerType === 'mouse' && p && !p.contains(e.relatedTarget)) p.classList.remove('open');
});
document.addEventListener('pointerdown', e => {
  const p = peekOf(e);
  if (!p || e.pointerType === 'mouse') return;
  p.classList.add('open'); peekHeld = p;
  try { p.setPointerCapture(e.pointerId); } catch {}
});
const peekEnd = () => { if (peekHeld) { peekHeld.classList.remove('open'); peekHeld = null; } };
document.addEventListener('pointerup', peekEnd);
document.addEventListener('pointercancel', peekEnd);
document.addEventListener('contextmenu', e => { if (peekOf(e)) e.preventDefault(); });
document.addEventListener('focusin', e => { const p = peekOf(e); if (p && e.target.matches(':focus-visible')) p.classList.add('open'); });
document.addEventListener('focusout', e => peekOf(e)?.classList.remove('open'));

/* Keep the screen awake while watching a stream */
async function wake() { try { await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
document.addEventListener('pointerup', wake, { once: true });

init();
