'use strict';

const DATA_URL = 'https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/gamemaster.min.json';
const RANK_BASE = 'https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/rankings/';
const RANK_URLS = [RANK_BASE + 'all/overall/rankings-1500.json', RANK_BASE + 'mega/overall/rankings-1500.json'];
const DATA_KEY = 'fc-data', STATE_KEY = 'fc-state', RECS_KEY = 'fc-recs';
const COLORS = { normal:'#919aa2', fire:'#f08a30', water:'#3b82d6', electric:'#e8bd18', grass:'#4caf50', ice:'#4cc5bd', fighting:'#d3425f',
  poison:'#a552cc', ground:'#c97b45', flying:'#7d9bdc', psychic:'#f26d78', bug:'#8cb52b', rock:'#b8a467', ghost:'#5460b8',
  dragon:'#0b6dc3', dark:'#55525f', steel:'#4f8ea1', fairy:'#e483d6' };

const $app = document.getElementById('app'), $modal = document.getElementById('modal');
let MOVES = {}, MONS = [], BY_ID = {}, RECS = {}; // RECS: speciesId -> PvPoke recommended [fast, charged, charged]
let state = load(STATE_KEY) || freshState();
let modal = null; // {type, ...} for user-opened dialogs

function freshState() {
  return { screen: 'setup', team: [null, null, null, null, null, null], known: {}, battle: null, undo: [] };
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
}

const isMega = id => /_(mega|primal)/.test(id);

/* PvPoke's recommended movesets: megas come from the mega rankings, everyone else from the main list */
async function fetchRecs() {
  const get = url => fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const [all, mega] = await Promise.allSettled(RANK_URLS.map(get));
  const recs = { ...RECS };
  const take = (res, wantMega) => {
    if (res.status !== 'fulfilled') return;
    for (const x of res.value) {
      if (isMega(x.speciesId) !== wantMega) continue;
      const moves = x.moveset.filter(id => id !== 'none');
      if (moves.length) recs[x.speciesId] = moves;
    }
  };
  take(all, false); take(mega, true);
  RECS = recs;
  save(RECS_KEY, recs);
}

async function init() {
  RECS = load(RECS_KEY) || {};
  const recsReady = fetchRecs();
  try {
    const res = await fetch(DATA_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    useData(data);
    save(DATA_KEY, { moves: data.moves, pokemon: data.pokemon.map(({ speciesId, speciesName, dex, types, fastMoves, chargedMoves, tags, released, searchPriority }) =>
      ({ speciesId, speciesName, dex, types, fastMoves, chargedMoves, tags, released, searchPriority })) });
  } catch {
    const cached = load(DATA_KEY);
    if (!cached) {
      $app.innerHTML = '<p class="loading">Couldn’t load PvPoke data.<br>Check your connection and reload.</p>';
      return;
    }
    useData(cached);
  }
  // First visit has no cached recommendations, so wait (briefly) for them; later visits refresh in the background
  if (!Object.keys(RECS).length) await Promise.race([recsReady, new Promise(r => setTimeout(r, 8000))]);
  // Drop anything PvPoke no longer lists
  if (state.team.some(t => t && !BY_ID[t.id])) state = freshState();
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
   Log entries: 'f' = one fast move, a number = energy spent on a charged move. */
function energyOf(slot) {
  const id = fastMoveFor(slot);
  const gain = id ? MOVES[id].energyGain : 0;
  return (state.battle.log[slot] || []).reduce((e, x) => x === 'f' ? Math.min(100, e + gain) : Math.max(0, e - x), 0);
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
const moveDot = id => `<span class="dot" style="background:${COLORS[MOVES[id].type]}"></span>`;

function render() {
  save(STATE_KEY, state);
  if (state.screen === 'setup') renderSetup();
  else if (state.screen === 'lead') renderLead();
  else renderBattle();
  renderModal();
}

function renderSetup() {
  const slots = state.team.map((t, i) => {
    if (!t) return `<button class="slot empty" data-act="edit" data-i="${i}">+</button>`;
    const p = BY_ID[t.id];
    return `<button class="slot" data-act="edit" data-i="${i}"><span class="name">${esc(p.speciesName)}</span>${dots(p.types)}
      <span class="small">${t.fast.length} fast · ${t.charged.length} charged</span></button>`;
  }).join('');
  const full = state.team.every(Boolean);
  $app.innerHTML = `<h1>Opponent’s six</h1><p class="sub">Tap a slot to add a Pokémon or edit its moves.</p>
    <div class="grid">${slots}</div>
    <button class="primary" data-act="ready" ${full ? '' : 'disabled'}>${state.battle ? 'Resume battle' : 'Ready'}</button>`;
}

function renderLead() {
  const slots = state.team.map((t, i) => {
    const p = mon(i), label = fastLabel(i);
    return `<button class="slot" data-act="lead" data-i="${i}"><span class="name">${esc(p.speciesName)}</span>${dots(p.types)}
      <span class="small">${label ? esc(label) : 'fast move unknown'}</span></button>`;
  }).join('');
  $app.innerHTML = `<button class="corner menu" data-act="menu" aria-label="Menu">☰</button>
    <h1>Who did they lead?</h1><p class="sub">Tap their first Pokémon.</p><div class="grid">${slots}</div>`;
}

function trayTile(slot, act) {
  const fainted = state.battle.fainted.includes(slot);
  return `<button class="tile ${fainted ? 'fainted' : ''}" ${fainted ? 'disabled' : `data-act="${act}" data-i="${slot}"`}>
    ${esc(mon(slot).speciesName)}${dots(mon(slot).types)}<span class="small">${energyOf(slot)} energy</span></button>`;
}

function chargedButtons(slot, energy, gain) {
  const groups = new Map();
  for (const id of state.team[slot].charged) {
    const cost = MOVES[id].energy;
    if (!groups.has(cost)) groups.set(cost, []);
    groups.get(cost).push(id);
  }
  return [...groups].sort((a, b) => a[0] - b[0]).map(([cost, ids]) => {
    const pie = shade => {
      const step = 360 / ids.length;
      const stops = ids.map((id, i) => {
        const color = `color-mix(in srgb, ${COLORS[MOVES[id].type]}, #000 ${shade}%)`;
        const end = (i + 1) * step;
        return ids.length > 1 ? `${color} ${i * step}deg ${end - 2}deg, #fff ${end - 2}deg ${end}deg` : `${color} 0deg 360deg`;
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
      <span class="cost">${cost}</span>
      <span class="circle"><i style="background:${pie(0)};opacity:.25"></i>${layers}${times > 1 ? `<span class="times">×${times}</span>` : ''}</span>
      <span class="togo">${togo}</span>
      <span class="mname">${ids.map(id => esc(MOVES[id].name)).join('<br>')}</span></button>`;
  }).join('');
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
  const chip = move
    ? `<${needsFast(slot) ? 'button' : 'span'} class="chip" data-act="fast" style="background:${solo ? COLORS[move.type] : '#4b6584'}">${esc(fastLabel(slot))} · +${move.energyGain}</${needsFast(slot) ? 'button' : 'span'}>`
    : `<button class="chip" data-act="fast" style="background:#777">Choose fast move</button>`;

  $app.innerHTML = `
    <button class="corner ko" data-act="ko" ${b.fainted.includes(slot) ? 'disabled' : ''}>KO</button>
    <button class="corner menu" data-act="menu" aria-label="Menu">☰</button>
    <div class="hud"><div class="name">${esc(p.speciesName)}</div>${chip}</div>
    <div class="countrow">
      <button class="minus" data-act="minus" aria-label="Undo last tap" ${(b.log[slot] || []).length ? '' : 'disabled'}>−</button>
      <div class="count">${count}</div><span class="spacer"></span>
    </div>
    <div class="energy">${energy} / 100 energy</div>
    <div class="bar"><i style="width:${energy}%"></i></div>
    <div class="field">
      <div class="tapzone" data-tap>Tap for each<br>fast move</div>
      <div class="tray">${tray}</div>
    </div>
    <div class="charged">${chargedButtons(slot, energy, move ? move.energyGain : 1)}</div>`;
  // Five or more circles wrap onto two rows so the names stay readable
  const row = $app.querySelector('.charged');
  row.classList.toggle('many', row.children.length > 4);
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
      html = sheet(`<h2>All three fainted</h2><button class="primary" data-act="newBattle">New battle</button>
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
    return sheet(`<div class="head"><button class="link" data-act="change">Change</button><h2>${esc(p.speciesName)}</h2>${closeBtn()}</div>
      <div class="scroll" id="movelist">${head('Viable fast moves', 'fast')}${list('fast')}${head('Viable charged moves', 'charged')}${list('charged')}</div>
      <button class="primary" data-act="saveMoves" ${ok ? '' : 'disabled'}>Save</button>`, true);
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
    const row = (s, note) => `<button class="row" data-act="switch" data-i="${s}">${dots(mon(s).types)}${esc(mon(s).speciesName)}<span class="info">${note}</span></button>`;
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
      ${inBattle ? item('newBattle', 'End battle', 'keeps known moves') : ''}
      ${item('movesets', 'Update movesets', '')}
      ${item('confirmEnd', 'End set', 'erases everything', 'danger')}
      ${closeBtn('Close')}`);
  },
  confirm() {
    return sheet(`<h2>End this set?</h2><p style="text-align:center">The team of six and all known moves will be erased.</p>
      <button class="primary" style="background:#c22736" data-act="endSet">End set</button>${closeBtn()}`);
  },
};

function searchResults(query) {
  const q = query.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const clean = p => p.speciesName.toLowerCase().replace(/[^a-z0-9 ]/g, '');
  const takenDex = new Set(state.team.filter((t, i) => t && i !== modal.i).map(t => BY_ID[t.id].dex));
  return MONS.filter(p => !takenDex.has(p.dex) && q.split(' ').every(w => clean(p).includes(w)))
    .sort((a, b) => (clean(b).startsWith(q) - clean(a).startsWith(q)) || a.speciesName.localeCompare(b.speciesName))
    .slice(0, 40)
    .map(p => `<button class="row" data-act="choose" data-id="${p.speciesId}">${dots(p.types)}${esc(p.speciesName)}</button>`).join('')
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

const ACTIONS = {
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
  ready: () => { state.screen = state.battle ? 'battle' : 'lead'; },
  lead: d => { state.battle = freshBattle(+d.i); state.undo = []; state.screen = 'battle'; },
  fast: () => { if (needsFast(state.battle.active)) modal = { type: 'fast' }; },
  setFast: d => {
    snapshot();
    state.known[state.battle.active] = d.id;
    modal = null;
  },
  minus: () => { snapshot(); state.battle.log[state.battle.active].pop(); },
  throw: d => {
    const b = state.battle;
    if (b.fainted.includes(b.active)) return;
    snapshot();
    (b.log[b.active] ||= []).push(+d.cost);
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
  newBattle: () => { state.battle = null; state.undo = []; state.screen = 'lead'; modal = null; },
  movesets: () => { state.screen = 'setup'; modal = null; },
  confirmEnd: () => { modal = { type: 'confirm' }; },
  endSet: () => { state = freshState(); modal = null; },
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
document.addEventListener('pointerdown', e => {
  if (!e.target.closest('[data-tap]')) return;
  e.preventDefault();
  const b = state.battle, slot = b.active;
  if (!fastMoveFor(slot) || b.fainted.includes(slot) || energyOf(slot) >= 100) return;
  snapshot();
  (b.log[slot] ||= []).push('f');
  render();
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') document.getElementById('results').innerHTML = searchResults(e.target.value);
});

/* Keep the screen awake while watching a stream */
async function wake() { try { await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
document.addEventListener('pointerup', wake, { once: true });

init();
