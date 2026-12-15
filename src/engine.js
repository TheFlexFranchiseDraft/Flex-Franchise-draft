/* Flex Franchise Draft — rules engine (shared by solo and multiplayer). Pure functions over a league object L. */
(function (G) {
  'use strict';
  // DATA/PEOPLE/ALL_IDS are mutated in place by init(), so leagues can switch to their locked data snapshot.
  const CURRENT_JSON = document.getElementById('ffd-data').textContent;
  const DATA = { asof: '', version: '', players: [], staff: [] };
  const PEOPLE = new Map();
  const ALL_IDS = [];

  const REQ = { QB: 2, RB: 2, WR: 3, TE: 2, LT: 1, LG: 1, C: 1, RG: 1, RT: 1, DE: 2, DT: 2, LB: 3, CB: 2, S: 1, K: 1, P: 1 };
  const POS_P = Object.keys(REQ);
  const DEF = ['DE', 'DT', 'LB', 'CB', 'S'];
  const SLOTS = [];
  POS_P.forEach(p => { for (let i = 0; i < REQ[p]; i++) SLOTS.push(p); });
  SLOTS.push('DEF');
  // Staff roles. Leagues created after the GM was dropped store settings.roles = ['HC', 'OC', 'DC'];
  // older leagues (no roles setting) keep all four.
  const ROLES = ['GM', 'HC', 'OC', 'DC'];
  const NEW_ROLES = ['HC', 'OC', 'DC'];
  const rolesOf = L => (L && L.settings && L.settings.roles) || ROLES;
  const staffN = L => rolesOf(L).length;
  const SLOT_LABEL = { DEF: '11th defender' };

  function accepts(slot, person) { return slot === 'DEF' ? person.q.some(x => DEF.includes(x)) : person.q.includes(slot); }
  function match(ids, slots) {
    const bySlot = new Array(slots.length).fill(null);
    const ppl = ids.map(id => PEOPLE.get(id));
    let size = 0;
    for (let i = 0; i < ppl.length; i++) {
      const seen = new Array(slots.length).fill(false);
      const aug = pi => {
        for (let s = 0; s < slots.length; s++) {
          if (seen[s] || !accepts(slots[s], ppl[pi])) continue;
          seen[s] = true;
          if (bySlot[s] === null || aug(ids.indexOf(bySlot[s]))) { bySlot[s] = ids[pi]; return true; }
        }
        return false;
      };
      if (aug(i)) size++;
    }
    return { size, bySlot };
  }
  // Display lineup, built in pick order: everyone keeps his spot as later picks arrive. A new pick goes to the first
  // open slot of his first listed position, then his other positions, then the 11th-defender slot. Only when none is
  // open and a multi-position teammate can slide over to make room does anyone move (fewest slides possible).
  function lineup(ids, slots) {
    const bySlot = new Array(slots.length).fill(null), extra = [];
    ids.forEach(id => {
      const p = PEOPLE.get(id); let at = -1;
      for (const q of p.q) { at = slots.findIndex((s, i) => bySlot[i] === null && s === q); if (at >= 0) break; }
      if (at < 0) at = slots.findIndex((s, i) => bySlot[i] === null && accepts(s, p));
      if (at >= 0) { bySlot[at] = id; return; }
      // No open spot of his own: the shortest chain of slides (breadth-first) that frees one, if any exists.
      const prev = new Map(), q = [];
      slots.forEach((s, i) => { if (accepts(s, p)) { prev.set(i, -1); q.push(i); } });
      let end = -1;
      while (q.length) {
        const sI = q.shift();
        if (bySlot[sI] === null) { end = sI; break; }
        const occ = PEOPLE.get(bySlot[sI]);
        slots.forEach((s, j) => { if (!prev.has(j) && s !== slots[sI] && accepts(s, occ)) { prev.set(j, sI); q.push(j); } });
      }
      if (end < 0) { extra.push(id); return; }
      for (let cur = end; ;) { const from = prev.get(cur); bySlot[cur] = from === -1 ? id : bySlot[from]; if (from === -1) break; cur = from; }
    });
    return { bySlot, extra };
  }
  const unmetOf = (ids, slots) => { const m = match(ids, slots); return slots.filter((s, i) => m.bySlot[i] === null); };

  // ---- league geometry ----
  const nTeams = L => L.order.length;
  const rounds = L => L.settings.roster + staffN(L);
  const totalPicks = L => rounds(L) * nTeams(L);
  function snakeIdx(k, n) { const r = Math.floor(k / n), i = k % n; return r % 2 === 0 ? i : n - 1 - i; }
  function ownerOfPick(L, k) { return (L.pickOwners && L.pickOwners[k]) || L.order[snakeIdx(k, nTeams(L))]; }
  const roundOf = (L, k) => Math.floor(k / nTeams(L)) + 1;
  const pickInRound = (L, k) => k % nTeams(L) + 1;
  const onClock = L => (L.picks.length < totalPicks(L) ? ownerOfPick(L, L.picks.length) : null);

  // ---- derived state ----
  function derive(L) {
    const owner = L.owner || {};
    const drafted = new Map();
    L.picks.forEach((pk, k) => drafted.set(pk.p, { k, by: pk.u }));
    const teams = new Map();
    L.order.forEach(u => teams.set(u, { players: [], staff: [], future: [] }));
    for (const pid in owner) {
      const t = teams.get(owner[pid]); if (!t) continue;
      (PEOPLE.get(pid).kind === 'S' ? t.staff : t.players).push(pid);
    }
    const pickNo = id => (drafted.has(id) ? drafted.get(id).k : 1e9);
    teams.forEach(t => { t.players.sort((a, b) => pickNo(a) - pickNo(b)); t.staff.sort((a, b) => pickNo(a) - pickNo(b)); });
    for (let k = L.picks.length; k < totalPicks(L); k++) { const t = teams.get(ownerOfPick(L, k)); if (t) t.future.push(k); }
    teams.forEach(t => { t.unmet = unmetOf(t.players, SLOTS); t.unmetStaff = unmetOf(t.staff, rolesOf(L)); });
    const supply = {};
    [...POS_P, 'DEF', ...rolesOf(L)].forEach(k => supply[k] = 0);
    PEOPLE.forEach(p => {
      if (drafted.has(p.id)) return;
      p.q.forEach(q => supply[q]++);
      if (p.kind === 'P' && p.q.some(x => DEF.includes(x))) supply.DEF++;
    });
    return { teams, drafted, supply };
  }

  // legality of a draft pick; returns null or reason
  function illegalPick(L, D, uid, pid) {
    if (D.drafted.has(pid)) return 'Already drafted';
    const p = PEOPLE.get(pid), T = D.teams.get(uid);
    if (!p || !T) return 'Unknown';
    let nu = T.unmet, nus = T.unmetStaff;
    const R = L.settings.roster;
    if (p.kind === 'S') {
      const RL = rolesOf(L);
      if (!p.q.some(r => RL.includes(r))) return p.q.join('/') + ' is not a staff role in this league';
      if (T.staff.length >= RL.length) return `All ${RL.length} staff spots are filled`;
      const m = match([...T.staff, pid], RL);
      if (m.size < T.staff.length + 1) return 'No open staff role fits ' + p.q.join('/');
      nu = T.unmet; nus = RL.filter((r, i) => m.bySlot[i] === null);
    } else {
      if (T.players.length >= R) return 'Player roster is full';
      const u = unmetOf([...T.players, pid], SLOTS);
      if (u.length > R - T.players.length - 1) return 'Would leave required positions unfillable';
      nu = u;
    }
    // remaining picks must still cover remaining staff + players
    const futAfter = T.future.length - 1;
    const needAfter = (R - T.players.length - (p.kind === 'P' ? 1 : 0)) + (staffN(L) - T.staff.length - (p.kind === 'S' ? 1 : 0));
    if (futAfter !== needAfter) return 'Pick count mismatch';
    const demand = {};
    D.teams.forEach((X, u) => {
      (u === uid ? nu : X.unmet).forEach(s => demand[s] = (demand[s] || 0) + 1);
      (u === uid ? nus : X.unmetStaff).forEach(s => demand[s] = (demand[s] || 0) + 1);
    });
    for (const k in demand) {
      let sup = D.supply[k];
      if (k === 'DEF' ? p.kind === 'P' && p.q.some(x => DEF.includes(x)) : p.q.includes(k)) sup--;
      if (sup < demand[k]) return 'League would run out of ' + (k === 'DEF' ? 'defenders' : k + 's');
    }
    return null;
  }

  function fillsNeed(T, p) {
    if (p.kind === 'S') return p.q.some(r => T.unmetStaff.includes(r));
    return p.q.some(q => T.unmet.includes(q)) || (T.unmet.includes('DEF') && p.q.some(x => DEF.includes(x)));
  }

  // computer / auto pick. queue: preferred ids (own client only)
  function autoChoice(L, D, uid, queue, rnd) {
    rnd = rnd || Math.random;
    for (const id of queue || []) if (!illegalPick(L, D, uid, id)) return id;
    const T = D.teams.get(uid), R = L.settings.roster;
    const remP = R - T.players.length, remS = staffN(L) - T.staff.length;
    const forced = remP > 0 && remP === T.unmet.length;
    let wantStaff = false;
    if (remS > 0) {
      if (remP === 0) wantStaff = true;
      else if (!forced && L.picks.length >= nTeams(L)) wantStaff = rnd() < (remS / (remP + remS)) * 1.4;
    }
    if (wantStaff) {
      const c = DATA.staff.filter(s => !D.drafted.has(s.id) && s.s === 'Active').sort(() => rnd() - 0.5)
        .concat(DATA.staff.filter(s => !D.drafted.has(s.id) && s.s !== 'Active'));
      for (const s of c) if (!illegalPick(L, D, uid, s.id)) return s.id;
    }
    const late = roundOf(L, L.picks.length) > rounds(L) * 0.55;
    const counts = {};
    T.players.forEach(id => { const q = PEOPLE.get(id).q[0]; counts[q] = (counts[q] || 0) + 1; });
    const scored = [];
    for (const p of DATA.players) {
      if (D.drafted.has(p.id)) continue;
      const fills = fillsNeed(T, p);
      if (forced && !fills) continue;
      let sc = p.r + rnd() * 0.12;
      if (fills) sc += 0.2;
      if (p.q[0] === 'QB') sc += 0.02;
      const have = counts[p.q[0]] || 0, req = REQ[p.q[0]] || 0;
      if ((p.q[0] === 'K' || p.q[0] === 'P') && have >= req) sc -= 0.8;
      else if (p.q[0] === 'K' || p.q[0] === 'P') sc += late ? -0.1 : -0.6;
      else if (have >= req + 2) sc -= 0.35;
      if (p.s === 'Practice squad' || p.s === 'Free agent') sc -= 0.05;
      scored.push([sc, p.id]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    for (const [, id] of scored) if (!illegalPick(L, D, uid, id)) return id;
    for (const id of ALL_IDS) if (!illegalPick(L, D, uid, id)) return id;
    return null;
  }

  // ---- trades ----
  // trade = {from, to, give:{people:[], picks:[]}, get:{people:[], picks:[]}}
  function tradeProblem(L, D, tr) {
    const R = L.settings.roster;
    const g = tr.give, r = tr.get;
    const nG = g.people.length + g.picks.length, nR = r.people.length + r.picks.length;
    if (!nG || !nR) return 'Each side must include at least one player, staff member or pick';
    if (nG !== nR) return 'Both sides must trade the same number of assets (players, staff and picks) so rosters stay full';
    const own = L.owner || {};
    for (const pid of g.people) if (own[pid] !== tr.from) return PEOPLE.get(pid).n + ' is no longer on the proposing team';
    for (const pid of r.people) if (own[pid] !== tr.to) return PEOPLE.get(pid).n + ' is no longer on the receiving team';
    for (const k of g.picks) if (k < L.picks.length || ownerOfPick(L, k) !== tr.from) return `Pick #${k + 1} is no longer available to trade`;
    for (const k of r.picks) if (k < L.picks.length || ownerOfPick(L, k) !== tr.to) return `Pick #${k + 1} is no longer available to trade`;
    const check = (uid, out, inn, name) => {
      const T = D.teams.get(uid);
      const ppl = [...T.players, ...T.staff].filter(x => !out.people.includes(x)).concat(inn.people);
      const players = ppl.filter(x => PEOPLE.get(x).kind === 'P'), staff = ppl.filter(x => PEOPLE.get(x).kind === 'S');
      const fut = T.future.length - out.picks.length + inn.picks.length;
      if (players.length > R) return name + ' would have too many players';
      if (staff.length > staffN(L)) return name + ' would have too many staff';
      if (match(staff, rolesOf(L)).size < staff.length) return name + ' would have two staff who can\'t fill separate roles';
      const u = unmetOf(players, SLOTS).length;
      if (u > R - players.length) return name + ' could no longer fill its required positions';
      if (fut !== (R - players.length) + (staffN(L) - staff.length)) return name + ' would end up with the wrong number of picks';
      return null;
    };
    return check(tr.from, g, r, 'The proposing team') || check(tr.to, r, g, 'The receiving team');
  }
  function applyTrade(L, tr) {
    const owner = Object.assign({}, L.owner || {}), po = Object.assign({}, L.pickOwners || {});
    tr.give.people.forEach(p => owner[p] = tr.to); tr.get.people.forEach(p => owner[p] = tr.from);
    tr.give.picks.forEach(k => po[k] = tr.to); tr.get.picks.forEach(k => po[k] = tr.from);
    return { owner, pickOwners: po };
  }

  function poolProblems(n, roles) {
    roles = roles || ROLES;
    const out = [];
    const cnt = {}; POS_P.forEach(p => cnt[p] = 0); let def = 0;
    DATA.players.forEach(p => { p.q.forEach(q => cnt[q]++); if (p.q.some(x => DEF.includes(x))) def++; });
    POS_P.forEach(p => { if (cnt[p] < REQ[p] * n) out.push(`only ${cnt[p]} qualified ${p}s for ${REQ[p] * n} spots`); });
    const defNeed = DEF.reduce((a, d) => a + REQ[d], 0) * n + n;
    if (def < defNeed) out.push(`only ${def} defenders for ${defNeed} spots`);
    const slots = []; for (let i = 0; i < n; i++) slots.push(...roles);
    const m = match(DATA.staff.map(s => s.id), slots);
    if (m.size < slots.length) out.push(`only enough distinct staff for ${m.size} of ${slots.length} staff spots`);
    return out;
  }


  // ---- interim rankings (2024-26 performance, until the Flex Personnel Rating exists) ----
  // Overall: position-relative score. Kickers, punters and staff are ranked only within their position.
  const RANK = { overall: new Map(), pos: {} };
  function buildRanks() {
    RANK.overall.clear(); RANK.pos = {};
    const byName = (a, b) => a.n.localeCompare(b.n);
    DATA.players.filter(p => p.o != null && p.q[0] !== 'K' && p.q[0] !== 'P').sort((a, b) => (b.o - a.o) || byName(a, b)).forEach((p, i) => RANK.overall.set(p.id, i + 1));
    POS_P.forEach(pos => {
      const m = new Map();
      DATA.players.filter(p => p.z && p.z[pos] != null).sort((a, b) => (b.z[pos] - a.z[pos]) || byName(a, b)).forEach((p, i) => m.set(p.id, i + 1));
      RANK.pos[pos] = m;
    });
  }
  // Load a dataset (the site's current one, or a league's locked snapshot).
  function init(src) {
    DATA.asof = src.asof || ''; DATA.version = src.version || src.asof || ''; DATA.players = src.players; DATA.staff = src.staff;
    PEOPLE.clear();
    DATA.players.forEach(p => { p.kind = 'P'; if (!p.x && EXTRA.has(p.id)) p.x = EXTRA.get(p.id); PEOPLE.set(p.id, p); });
    DATA.staff.forEach(p => { p.kind = 'S'; PEOPLE.set(p.id, p); });
    ALL_IDS.length = 0;
    [...PEOPLE.keys()].sort((a, b) => PEOPLE.get(a).n.localeCompare(PEOPLE.get(b).n)).forEach(id => ALL_IDS.push(id));
    buildRanks();
  }
  // Profile extras (x) aren't part of a league's lock: the snapshot stays small (Firestore docs max 1 MiB) and
  // locked leagues show the latest measurements and strengths.
  const CUR = JSON.parse(CURRENT_JSON);
  const EXTRA = new Map(CUR.players.filter(p => p.x).map(p => [p.id, p.x]));
  const LOCK_JSON = JSON.stringify(Object.assign({}, CUR, { players: CUR.players.map(p => { const { x, ...rest } = p; return rest; }) }));
  const useCurrent = () => init(JSON.parse(CURRENT_JSON));
  useCurrent();
  const posRank = (id, pos) => { const p = PEOPLE.get(id); const k = pos || (p && p.q[0]); return (RANK.pos[k] && RANK.pos[k].get(id)) || null; };

  // ---- voting tally ----
  // ballots: [{for}], returns {tally:{uid:n}, top:[uid], max}
  function tally(ballots, candidates) {
    const t = {}; candidates.forEach(c => t[c] = 0);
    ballots.forEach(b => { if (b.for in t) t[b.for]++; });
    const max = Math.max(0, ...Object.values(t));
    return { tally: t, max, top: Object.keys(t).filter(k => t[k] === max) };
  }

  G.FFE = { init, useCurrent, CURRENT_JSON, LOCK_JSON, RANK, posRank, DATA, PEOPLE, ALL_IDS, REQ, POS_P, DEF, SLOTS, ROLES, NEW_ROLES, rolesOf, staffN, SLOT_LABEL, match, lineup, unmetOf, nTeams, rounds, totalPicks, snakeIdx,
    ownerOfPick, roundOf, pickInRound, onClock, derive, illegalPick, fillsNeed, autoChoice, tradeProblem, applyTrade, poolProblems, tally };
})(window);
