/* Flex Franchise Draft — multiplayer app */
(function () {
  'use strict';
  const E = window.FFE;
  const { PEOPLE, ALL_IDS, POS_P, DEF, SLOTS, SLOT_LABEL } = E;
  const RL = () => E.rolesOf(L);   // this league's staff roles (new leagues: HC, OC, DC)

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat(Infinity).forEach(c => { if (c == null || c === false) return; e.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return e;
  }
  let toastT;
  function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => t.className = '', 3200); }
  function modal(content, buttons) {
    const ov = el('div', { class: 'modal-bg' });
    const close = () => ov.remove();
    ov.append(el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, content,
      el('div', { class: 'row' }, (buttons || [['Close']]).map(([label, fn, primary]) => el('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: async () => { if (!fn || (await fn()) !== false) close(); } }, label)))));
    document.body.append(ov);
    return close;
  }
  const confirmBox = (msg, yes) => modal(el('p', null, msg), [['Yes', yes, true], ['Cancel']]);
  const errMsg = e => (e && (e.message || e.code)) ? String(e.message || e.code).replace(/^Firebase: /, '') : 'Something went wrong';
  async function guard(fn) { try { return await fn(); } catch (e) { toast(errMsg(e), true); console.error(e); } }
  const now = () => Date.now();
  function fmtDur(ms) {
    if (ms <= 0) return '0:00';
    const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(x).padStart(2, '0')}`;
  }
  const rid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  const CLOCKS = [[0, 'No clock'], [30, '30 seconds'], [60, '1 minute'], [90, '90 seconds'], [120, '2 minutes'], [300, '5 minutes'], [3600, '1 hour'], [28800, '8 hours'], [86400, '24 hours']];
  const clockLabel = s => (CLOCKS.find(c => c[0] === s) || [0, s + 's'])[1];
  const GRACE = 15000; // others may auto-pick this long after a clock expires

  // ---------- app state ----------
  let api = null, me = null;
  let route = { name: 'home' };
  let L = null, D = null, LID = null, unsubs = [];
  let chat = [], trades = [], voters = [], priv = { queue: [], board: [] }, logItems = [];
  const UI = { tab: 'players', search: '', pos: 'ALL', hideDrafted: true, hideAvail: false, showN: 60, viewTeam: null, tradeWith: null, tradeSel: { give: new Set(), get: new Set() }, chatSeen: 0 };

  const isComm = () => L && me && L.commissioner === me.uid;
  const botsOf = Lx => (Lx && Lx.bots) || [];
  const isBot = u => botsOf(L).includes(u);
  const humansOf = Lx => Lx.order.filter(u => !botsOf(Lx).includes(u));
  const mgrName = u => (L && L.managers[u] && (L.managers[u].franchise || L.managers[u].name)) || 'Unknown';
  const userName = u => (L && L.managers[u] && L.managers[u].name) || '';

  // ---------- routing ----------
  function parseHash() { return parseHashStr(location.hash.replace(/^#\/?/, '')); }
  function go(path) {
    // update the address without a page navigation (works inside sandboxed previews too)
    try { history.pushState(null, '', '#' + path); } catch (e) { /* address bar not available */ }
    const h = path.replace(/^\/?/, '');
    route = parseHashStr(h); openRoute();
  }
  function parseHashStr(h) {
    const p = h.split('/');
    if (p[0] === 'l' && p[1]) return { name: 'league', id: p[1] };
    if (p[0] === 'join' && p[1]) return { name: 'join', id: p[1], code: p[2] || '' };
    return { name: 'home' };
  }
  function onNav() { const r = parseHash(); if (JSON.stringify(r) === JSON.stringify(route)) return; route = r; openRoute(); }
  window.addEventListener('hashchange', onNav);
  window.addEventListener('popstate', onNav);

  let snapFor = null, snapReady = false;
  function closeLeague() { if (snapFor) { E.useCurrent(); snapFor = null; snapReady = false; } unsubs.forEach(u => { try { u(); } catch (e) { } }); unsubs = []; L = D = LID = null; chat = []; trades = []; voters = []; logItems = []; priv = { queue: [], board: [] }; }
  function openRoute() {
    if (!me) return render();
    if (route.name === 'league') {
      if (LID !== route.id) {
        closeLeague(); LID = route.id; UI.tab = 'players'; UI.viewTeam = null; UI.chatSeen = 0;
        unsubs.push(api.watchLeague(LID, (data, err) => {
          if (!data) { L = null; render(); if (err) toast('You don\'t have access to this league', true); return; }
          L = data;
          if (L.status !== 'lobby' && L.dataLock) {
            if (snapFor !== LID) {
              snapFor = LID; snapReady = false; D = null; const want = LID;
              api.getSnapshot(LID).then(s => { if (snapFor !== want) return; if (s && s.json) E.init(JSON.parse(s.json)); snapReady = true; refresh(); })
                .catch(e => { console.error(e); if (snapFor !== want) return; snapReady = true; toast('Could not load this league\'s locked player data; showing current data', true); refresh(); });
            }
            if (!snapReady) { render(); return; }
          }
          refresh();
          function refresh() { if (!L) return; try { D = E.derive(L); } catch (e) { console.error(e); D = null; toast('This league\'s player data could not be loaded', true); } onLeagueChange(); render(); }
        }));
        unsubs.push(api.watchSub(LID, 'chat', l => { chat = l; if (UI.tab === 'chat') UI.chatSeen = chat.length; renderSoft(); }, { limit: 150 }));
        unsubs.push(api.watchSub(LID, 'trades', l => { trades = l; renderSoft(); }));
        unsubs.push(api.watchSub(LID, 'log', l => { logItems = l; renderSoft(); }, { limit: 100 }));
        unsubs.push(api.watchVoters(LID, l => { voters = l; renderSoft(); }));
        unsubs.push(api.watchPrivate(LID, me.uid, p => { priv = { queue: p.queue || [], board: p.board || [] }; renderSoft(); }));
      }
    } else closeLeague();
    if (route.name === 'join') return doJoin(route.id, route.code);
    render();
  }

  // re-render only when not typing in a field
  let softT = null;
  function renderSoft() {
    clearTimeout(softT);
    softT = setTimeout(() => {
      const a = document.activeElement;
      if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox')) && $('#app').contains(a)) {
        const keep = a.id; render(); if (keep) { const n = document.getElementById(keep); if (n) { n.focus(); try { n.setSelectionRange(n.value.length, n.value.length); } catch (e) { } } }
      } else render();
    }, 30);
  }

  // ---------- league reactions (clock, auto-pick, voting close) ----------
  let lastPickSeen = -1;
  function onLeagueChange() {
    if (!L) return;
    if (L.status === 'drafting' && L.picks.length !== lastPickSeen) {
      if (lastPickSeen >= 0 && L.picks.length > lastPickSeen) {
        const pk = L.picks[L.picks.length - 1];
        if (pk && pk.u !== me.uid) toast(`${mgrName(pk.u)} picked ${PEOPLE.get(pk.p).n}`);
      }
      lastPickSeen = L.picks.length;
      if (E.onClock(L) === me.uid && !L.paused) { toast('You are on the clock'); try { navigator.vibrate && navigator.vibrate(150); } catch (e) { } }
    }
  }
  setInterval(tick, 1000);
  let autoBusy = false;
  async function tick() {
    if (!L || !me) return;
    const c = $('#clock'); if (c && L.pickDeadline) c.textContent = fmtDur(L.pickDeadline - now());
    const vc = $('#vclock'); if (vc && L.vote) vc.textContent = fmtDur(L.vote.deadline - now());
    if (autoBusy) return;
    if (L.status === 'drafting' && !L.paused && L.settings.clock && L.pickDeadline) {
      const owner = E.onClock(L);
      const late = now() - L.pickDeadline;
      if (owner && isBot(owner)) { /* computer managers are handled by botTick */ }
      else if (owner && owner === me.uid && late > 0) { autoBusy = true; await autoPick(true); autoBusy = false; }
      else if (owner && late > GRACE + Math.random() * 3000) { autoBusy = true; await autoPick(false); autoBusy = false; }
    }
    if (L.status === 'voting' && L.vote && now() > L.vote.deadline + 1000) { autoBusy = true; await guard(closeVoting); autoBusy = false; }
  }

  // ---------- computer managers ----------
  // The commissioner's screen makes computer picks quickly; any other open screen steps in if the commissioner is away.
  let botBusy = false;
  setInterval(botTick, 400);
  async function botTick() {
    if (botBusy || !L || !me || !D || L.status !== 'drafting' || L.paused) return;
    const owner = E.onClock(L); if (!owner || !isBot(owner)) return;
    const last = L.picks.length ? L.picks[L.picks.length - 1].t : (L.startedAt || 0);
    const wait = isComm() ? 800 : 9000 + Math.random() * 4000;
    if (now() - last < wait) return;
    botBusy = true;
    const k = L.picks.length;
    try {
      await api.tx(LID, Lc => {
        if (Lc.status !== 'drafting' || Lc.paused || Lc.picks.length !== k) return null;
        const o = E.ownerOfPick(Lc, k); if (!botsOf(Lc).includes(o)) return null;
        const id = E.autoChoice(Lc, E.derive(Lc), o, []);
        if (!id) throw new Error('No legal pick found');
        return pickPatch(Lc, id, { cpu: true });
      });
    } catch (e) { console.warn('computer pick', e); }
    botBusy = false;
  }

  // ---------- draft actions ----------
  function pickPatch(Lc, pid, opts) {
    const k = Lc.picks.length;
    const owner = E.ownerOfPick(Lc, k);
    const pk = { p: pid, u: owner, t: now(), a: !!opts.auto, by: me.uid }; if (opts.cpu) pk.c = true;
    const picks = Lc.picks.concat([pk]);
    const ownerMap = Object.assign({}, Lc.owner || {}, { [pid]: owner });
    const patch = { picks, owner: ownerMap, pickDeadline: Lc.settings.clock ? now() + Lc.settings.clock * 1000 : 0 };
    if (picks.length >= E.totalPicks(Lc)) {
      patch.pickDeadline = 0;
      const humans = humansOf(Lc);
      if (humans.length < 2) { patch.status = 'complete'; patch.result = { champions: [], noVote: true, decidedAt: now() }; }
      else { patch.status = 'voting'; patch.vote = { round: 1, deadline: now() + Lc.settings.voteHours * 3600000, candidates: Lc.order.slice(), voters: humans }; }
    }
    return patch;
  }
  async function makePick(pid) {
    const k = L.picks.length;
    await guard(async () => {
      await api.tx(LID, Lc => {
        if (Lc.status !== 'drafting') throw new Error('The draft is not running');
        if (Lc.paused) throw new Error('The draft is paused');
        if (Lc.picks.length !== k) throw new Error('Someone picked first. Try again.');
        if (E.ownerOfPick(Lc, k) !== me.uid) throw new Error('You are not on the clock');
        const why = E.illegalPick(Lc, E.derive(Lc), me.uid, pid); if (why) throw new Error(why);
        return pickPatch(Lc, pid, {});
      });
      toast('You drafted ' + PEOPLE.get(pid).n);
    });
  }
  async function autoPick(mine, force) {
    const k = L.picks.length;
    try {
      await api.tx(LID, Lc => {
        if (Lc.status !== 'drafting' || Lc.paused || Lc.picks.length !== k) return null;
        const owner = E.ownerOfPick(Lc, k);
        if (!force) {
          if (!Lc.settings.clock || !Lc.pickDeadline) return null;
          const late = now() - Lc.pickDeadline;
          if (late <= 0 || (owner !== me.uid && late <= GRACE)) return null;
        }
        const id = E.autoChoice(Lc, E.derive(Lc), owner, owner === me.uid ? priv.queue : []);
        if (!id) throw new Error('No legal pick found');
        return pickPatch(Lc, id, { auto: true });
      });
    } catch (e) { console.warn('auto-pick', e); }
  }
  function logAction(text) {
    api.addSub(LID, 'log', { u: me.uid, text, at: now() }).catch(() => { });
    api.addSub(LID, 'chat', { u: me.uid, text, sys: true, at: now() }).catch(() => { });
  }

  // ---------- private lists ----------
  function setPriv(patch) { priv = Object.assign({}, priv, patch); api.setPrivate(LID, me.uid, patch).catch(e => toast(errMsg(e), true)); renderSoft(); }
  const toggleList = (key, id) => setPriv({ [key]: priv[key].includes(id) ? priv[key].filter(x => x !== id) : priv[key].concat([id]) });
  function moveIn(key, i, d) { const l = priv[key].slice(); const j = i + d; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; setPriv({ [key]: l }); }


  const POS_GROUP = { LT: 'OL', LG: 'OL', C: 'OL', RG: 'OL', RT: 'OL', DE: 'DL', DT: 'DL', GM: 'STAFF', HC: 'STAFF', OC: 'STAFF', DC: 'STAFF' };
  const posGroup = q => POS_GROUP[q] || q;
  const POS_DOT = { QB: '#c99a16', RB: '#efe8d4', WR: '#8c532c', TE: '#79b4dc', OL: '#a8400f', DL: '#3a4650', LB: '#b5222c', CB: '#f0d34a', S: '#2a52be', K: '#d8829f', P: '#6a3d9a', STAFF: '#6f4e37' };
  const posBadge = (q, label) => el('span', { class: 'pb pos-' + posGroup(q) }, label || q);
  const posLegend = () => el('div', { class: 'legend' }, [['QB'], ['RB'], ['WR'], ['TE'], ['LT', 'OL'], ['DE', 'DL'], ['LB'], ['CB'], ['S'], ['K'], ['P'], ['HC', 'Staff']].map(([q, l]) => posBadge(q, l)));

  // ---------- tags ----------
  const STAFF_STATUS = { 'NFL assistant': 'NFL asst.', 'Former NFL coach': 'Former NFL' };
  function tags(p) {
    if (p.kind === 'S') return [el('span', { class: 'tag staff' }, 'Staff'), STAFF_STATUS[p.s] ? el('span', { class: 'tag ' + 'ps' }, STAFF_STATUS[p.s]) : null];
    const m = { 'Practice squad': ['ps', 'PS'], 'Free agent': ['fa', 'FA'], 'Reserve/IR': ['ir', 'IR'], 'Inactive': ['', 'INA'], 'Exempt': ['', 'EXM'] }[p.s];
    return m ? el('span', { class: 'tag ' + m[0] }, m[1]) : null;
  }

  // ---------- player profile (measurements, combine, strengths) ----------
  const strengthLine = p => (p.x && p.x.g ? el('div', { class: 'small strengths' }, p.x.g.slice(0, 2).join(' · ')) : null);
  function showProfile(p) {
    const x = p.x || {}, c = x.c || {};
    const kv = (k, v) => (v === undefined || v === null || v === '' ? null : el('div', { class: 'kv' }, el('span', { class: 'muted' }, k), el('span', null, String(v))));
    const ft = inch => `${Math.floor(inch / 12)}'${Math.round(inch % 12)}"`;
    const drills = [kv('40-yard dash', c['40'] && c['40'].toFixed(2) + ' s'), kv('Bench press', c.bench && c.bench + ' reps'), kv('Vertical', c.vert && c.vert + '"'),
      kv('Broad jump', c.broad && ft(c.broad)), kv('3-cone', c.cone && c.cone.toFixed(2) + ' s'), kv('Shuttle', c.sh && c.sh.toFixed(2) + ' s')].filter(Boolean);
    const rk = L && L.settings.rankings && p.kind !== 'S' ? rankBadge(p) : null;
    modal(el('div', { class: 'profile' },
      el('h3', { class: 'plain' }, p.n, ' ', tags(p)),
      el('div', { class: 'small muted' }, (p.t || 'No team') + ' · ', p.q.map(q => posBadge(q)), rk ? [' ', rk] : null),
      p.kind === 'S' ? el('p', { class: 'small muted' }, p.s || '') : [
        el('div', { class: 'kvs' }, kv('Height', x.ht), kv('Weight', x.wt && x.wt + ' lb'), kv('College', x.col), kv('NFL seasons', x.exp === undefined ? null : x.exp === 0 ? 'Rookie' : x.exp), kv('Entered NFL', x.dr)),
        el('h4', null, 'Combine'),
        drills.length ? el('div', { class: 'kvs' }, drills) : el('p', { class: 'small muted' }, 'No NFL Combine results on file (pro-day times are not included).'),
        el('h4', null, 'Strengths'),
        x.g ? el('div', { class: 'chips static' }, x.g.map(t => el('span', { class: 'chip' }, t))) : el('p', { class: 'small muted' }, 'No standout stat strengths in the last two seasons (or not enough playing time).'),
        el('p', { class: 'small muted' }, 'Strengths come from the last two seasons of stats compared with others at his position, not from scouting reports. Combine results via nflverse.')]
    ));
  }

  // ================= RENDER =================
  function render() {
    const root = $('#app');
    const af = $('#asof'); if (af) af.textContent = E.DATA.asof + (snapFor && snapReady && L && L.dataLock ? ' (locked when this league\'s draft started)' : '');
    const top = $('#who');
    top.replaceChildren(me ? el('span', { class: 'small muted' }, me.name, ' · ', el('button', { class: 'linkbtn', onclick: () => api.signOut() }, 'Sign out')) : '');
    if (!api) { root.replaceChildren(el('div', { class: 'card' }, 'Loading…')); return; }
    if (!me) return renderSignIn(root);
    if (route.name === 'league') {
      if (!L) { root.replaceChildren(el('div', { class: 'card' }, el('p', null, 'Loading league…'), el('button', { class: 'btn', onclick: () => go('/') }, 'Back to my leagues'))); return; }
      if (!L.members.includes(me.uid)) { root.replaceChildren(el('div', { class: 'card' }, el('p', null, 'You are not a member of this league.'), el('button', { class: 'btn', onclick: () => go('/') }, 'Back'))); return; }
      if (L.status === 'lobby') return renderLobby(root);
      if (!D) { root.replaceChildren(el('div', { class: 'card' }, el('p', null, 'Loading this league\'s player data…'))); return; }
      if (L.status === 'drafting') return renderDraft(root);
      return renderResults(root);
    }
    renderHome(root);
  }

  // ---------- sign in ----------
  function renderSignIn(root) {
    const kids = [el('h2', null, 'Sign in to play')];
    if (api.kind === 'firebase') {
      kids.push(el('p', { class: 'muted' }, 'Use your Google account so the league knows which franchise is yours on any device.'),
        el('button', { class: 'btn primary big', onclick: () => guard(() => api.signIn()) }, 'Sign in with Google'));
    } else {
      const inp = el('input', { id: 'demo-name', placeholder: 'Manager name', maxlength: 30 });
      kids.push(el('div', { class: 'note' }, 'Demo mode: no online server is connected, so leagues only exist on this device. Open more tabs and sign in with different names to play several managers at once.'),
        el('label', { class: 'field' }, el('span', null, 'Your name'), inp),
        el('button', { class: 'btn primary big', onclick: () => { if (!inp.value.trim()) return toast('Enter a name', true); api.signIn(inp.value); } }, 'Continue'));
    }
    root.replaceChildren(el('div', { class: 'card narrow' }, kids));
  }

  // ---------- home ----------
  let myLeagues = [], pubLeagues = [], homeUnsubs = [];
  function startHomeWatch() {
    homeUnsubs.forEach(u => u()); homeUnsubs = [];
    if (!me) return;
    homeUnsubs.push(api.watchMyLeagues(me.uid, l => { myLeagues = l.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); if (route.name === 'home') renderSoft(); }));
    homeUnsubs.push(api.watchPublicLeagues(l => { pubLeagues = l; if (route.name === 'home') renderSoft(); }));
  }
  const STATUS_TXT = { lobby: 'Waiting to start', drafting: 'Drafting', voting: 'Voting', complete: 'Complete' };
  function renderHome(root) {
    const list = el('div', { class: 'card' }, el('div', { class: 'row between' }, el('h2', null, 'My leagues'),
      el('div', { class: 'row tight' }, el('button', { class: 'btn primary', onclick: () => renderCreate(root) }, 'Create league'), el('button', { class: 'btn primary', onclick: () => renderVsComputer(root) }, 'Play vs computer'), el('button', { class: 'btn', onclick: joinPrompt }, 'Join with code'))));
    if (!myLeagues.length) list.append(el('p', { class: 'muted' }, 'You are not in any leagues yet. Create one and invite friends, or join with an invite link.'));
    myLeagues.forEach(l => {
      const yourTurn = l.status === 'drafting' && !l.paused && E.onClock(l) === me.uid;
      list.append(el('button', { class: 'lrow' + (yourTurn ? ' hot' : ''), onclick: () => go('/l/' + l.id) },
        el('div', null, el('div', { class: 'pname' }, l.name), el('div', { class: 'small muted' }, `${STATUS_TXT[l.status] || l.status}${l.paused ? ' (paused)' : ''} · ${l.settings.vsComputer ? 'vs computer' : l.members.length + '/' + l.settings.n + ' managers'} · ${l.settings.roster} players`)),
        yourTurn ? el('span', { class: 'tag fa' }, 'Your pick') : el('span', { class: 'muted' }, '›')));
    });
    const pub = el('div', { class: 'card' }, el('h2', null, 'Open public leagues'));
    const openPub = pubLeagues.filter(l => !l.members.includes(me.uid) && l.members.length < l.settings.n);
    if (!openPub.length) pub.append(el('p', { class: 'muted' }, 'No public leagues are looking for managers right now.'));
    openPub.forEach(l => pub.append(el('div', { class: 'lrow' }, el('div', null, el('div', { class: 'pname' }, l.name), el('div', { class: 'small muted' }, `${l.members.length}/${l.settings.n} managers · ${l.settings.roster} players · clock ${clockLabel(l.settings.clock)}`)),
      el('button', { class: 'btn small primary', onclick: () => doJoin(l.id, '') }, 'Join'))));
    root.replaceChildren(list, pub);
  }
  function joinPrompt() {
    const inp = el('input', { id: 'join-code', placeholder: 'Paste the invite link or code' });
    modal(el('div', null, el('h3', { class: 'plain' }, 'Join a league'), inp), [['Join', () => {
      const v = inp.value.trim(); const m = v.match(/join\/([^/\s]+)\/([^/\s]+)/) || v.match(/^([A-Za-z0-9]+)[-\s]+([A-Z0-9]+)$/);
      if (!m) { toast('That doesn\'t look like an invite link', true); return false; }
      doJoin(m[1], m[2]);
    }, true], ['Cancel']]);
  }
  async function doJoin(id, code) {
    if (!me) return render();
    if (document.querySelector('.modal-bg .join-modal')) return;
    const existing = await api.peekLeague(id);
    if (existing && existing.members.includes(me.uid)) { go('/l/' + id); return; }
    const fr = el('input', { id: 'join-fr', maxlength: 40, value: me.name + "'s Franchise" });
    modal(el('div', { class: 'join-modal' }, el('h3', { class: 'plain' }, existing ? 'Join ' + existing.name : 'Join league'), el('label', { class: 'field' }, el('span', null, 'Your franchise name'), fr)),
      [['Join', async () => {
        const ok = await guard(async () => { await api.joinLeague(id, code, { name: me.name, franchise: fr.value.trim().slice(0, 40) || me.name, joinedAt: now() }); return true; });
        if (ok) { go('/l/' + id); } else go('/');
      }, true], ['Cancel', () => go('/')]]);
  }

  function renderVsComputer(root) {
    const f = el('form', { class: 'card setup', onsubmit: e => e.preventDefault() },
      el('h2', null, 'Play vs computer'),
      el('p', { class: 'muted' }, 'A private draft against computer managers. It starts as soon as you tap Start. There\'s no champion vote, since you\'re the only person voting.'),
      fld('Your franchise name', el('input', { name: 'franchise', maxlength: 40, value: me.name + "'s Franchise" })),
      fld('Total teams (including you)', el('input', { name: 'n', type: 'number', min: 2, max: 32, value: 8 })),
      fld('Player roster size', sl('roster', [[32, 'Standard: 32 players (35 rounds)'], [40, 'Expanded: 40 (43 rounds)'], [46, 'Advanced: 46 (49 rounds)'], [52, 'Full Franchise: 52 (55 rounds)']], 32)),
      fld('Your draft slot', el('input', { name: 'slot', type: 'number', min: 0, max: 32, value: 0 }), '0 = random'),
      fld('Your pick clock', sl('clock', CLOCKS, 0)),
      fld('Player rankings', sl('rankings', [['1', 'On'], ['0', 'Off (alphabetical only)']], '1')),
      el('div', { id: 'cpu-err', class: 'err' }),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', onclick: () => go_(new FormData(f)) }, 'Start'), el('button', { class: 'btn', type: 'button', onclick: () => render() }, 'Cancel')));
    root.replaceChildren(f);
    function fld(label, input, hint) { return el('label', { class: 'field' }, el('span', null, label), input, hint ? el('small', { class: 'muted' }, hint) : null); }
    function sl(name, opts, val) { const s = el('select', { name }); opts.forEach(([v, t]) => s.append(el('option', { value: v, selected: String(v) === String(val) }, t))); return s; }
    async function go_(fd) {
      const n = Math.round(+fd.get('n')), err = $('#cpu-err');
      if (!(n >= 2 && n <= 32)) { err.textContent = 'Teams must be 2 to 32.'; return; }
      const probs = E.poolProblems(n, E.NEW_ROLES); if (probs.length) { err.textContent = probs.join('; '); return; }
      err.textContent = 'Setting up your draft…';
      const fr = (fd.get('franchise') || me.name).toString().slice(0, 40);
      const id = await guard(async () => {
        const data = {
          name: fr + ' vs Computer', commissioner: me.uid, members: [me.uid], managers: { [me.uid]: { name: me.name, franchise: fr, joinedAt: now() } },
          settings: { n, roster: +fd.get('roster'), clock: +fd.get('clock'), trading: false, rankings: fd.get('rankings') === '1', champ: 'vote', tie: 'shared', voteHours: 24, public: false, mode: 'traditional', vsComputer: true, roles: E.NEW_ROLES, staffN: 3 },
          status: 'lobby', paused: false, order: [], picks: [], owner: {}, pickOwners: {}, pickDeadline: 0, createdAt: now(), dataAsOf: E.DATA.asof
        };
        const lid = await api.createLeague(data, rid(8));
        await api.tx(lid, Lc => botPatch(Lc, n - 1));
        let slot = Math.round(+fd.get('slot'));
        await api.tx(lid, Lc => {
          const others = shuffle(Lc.members.filter(u => u !== me.uid));
          if (!(slot >= 1 && slot <= n)) slot = 1 + Math.floor(Math.random() * n);
          others.splice(slot - 1, 0, me.uid);
          return { order: others };
        });
        await startLeague(lid, false);
        return lid;
      });
      if (id) go('/l/' + id); else err.textContent = '';
    }
  }
  function renderCreate(root) {
    const f = el('form', { class: 'card setup', onsubmit: e => e.preventDefault() },
      el('h2', null, 'Create a league'),
      field('League name', el('input', { name: 'name', maxlength: 50, value: me.name + "'s League" })),
      field('Your franchise name', el('input', { name: 'franchise', maxlength: 40, value: me.name + "'s Franchise" })),
      field('Managers', el('input', { name: 'n', type: 'number', min: 2, max: 32, value: 8 })),
      field('Player roster size', sel('roster', [[32, 'Standard: 32 players (35 rounds)'], [40, 'Expanded: 40 (43 rounds)'], [46, 'Advanced: 46 (49 rounds)'], [52, 'Full Franchise: 52 (55 rounds)']], 32)),
      field('Pick clock', sel('clock', CLOCKS, 120), 'When a clock runs out, the system auto-picks from that manager\'s queue, or by team needs.'),
      field('Trading', sel('trading', [['1', 'On (during the draft only)'], ['0', 'Off']], '1')),
      field('Champion', sel('champ', [['vote', 'League vote']], 'vote'), 'Statistical ranking unlocks once the Flex Personnel Rating is finished.'),
      field('If the vote ties', sel('tie', [['shared', 'Shared championship'], ['vote', 'Tiebreaker vote (tied managers can\'t vote)']], 'shared')),
      field('Voting window', sel('voteHours', [[1, '1 hour'], [12, '12 hours'], [24, '24 hours'], [48, '48 hours'], [72, '72 hours']], 24)),
      field('Player rankings', sel('rankings', [['0', 'Off: alphabetical only (Traditional)'], ['1', 'On: show rankings and allow sorting by them']], '0'), 'Until the Flex Personnel Rating is ready, rankings are interim: based on 2024–26 stats, with offensive linemen ranked on playing time only.'),
      field('Who can join', sel('public', [['0', 'Invite only'], ['1', 'Public: anyone signed in can join']], '0')),
      el('div', { id: 'create-err', class: 'err' }),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', onclick: () => create(new FormData(f)) }, 'Create league'), el('button', { class: 'btn', type: 'button', onclick: () => render() }, 'Cancel')));
    root.replaceChildren(f);
    function field(label, input, hint) { return el('label', { class: 'field' }, el('span', null, label), input, hint ? el('small', { class: 'muted' }, hint) : null); }
    function sel(name, opts, val) { const s = el('select', { name }); opts.forEach(([v, t]) => s.append(el('option', { value: v, selected: String(v) === String(val) }, t))); return s; }
    async function create(fd) {
      const n = Math.round(+fd.get('n')); const err = $('#create-err');
      if (!(n >= 2 && n <= 32)) { err.textContent = 'Managers must be 2 to 32.'; return; }
      const probs = E.poolProblems(n, E.NEW_ROLES); if (probs.length) { err.textContent = 'The personnel pool can\'t support that many managers: ' + probs.join('; '); return; }
      const data = {
        name: (fd.get('name') || 'League').toString().slice(0, 50), commissioner: me.uid, members: [me.uid],
        managers: { [me.uid]: { name: me.name, franchise: (fd.get('franchise') || me.name).toString().slice(0, 40), joinedAt: now() } },
        settings: { n, roster: +fd.get('roster'), clock: +fd.get('clock'), trading: fd.get('trading') === '1', rankings: fd.get('rankings') === '1', champ: 'vote', tie: fd.get('tie'), voteHours: +fd.get('voteHours'), public: fd.get('public') === '1', mode: 'traditional', roles: E.NEW_ROLES, staffN: 3 },
        status: 'lobby', paused: false, order: [], picks: [], owner: {}, pickOwners: {}, pickDeadline: 0, createdAt: now(), dataAsOf: E.DATA.asof
      };
      const id = await guard(() => api.createLeague(data, rid(8)));
      if (id) go('/l/' + id);
    }
  }

  // ---------- lobby ----------
  function renderLobby(root) {
    const s = L.settings;
    const card = el('div', { class: 'card' },
      el('div', { class: 'row between' }, el('h2', null, L.name), el('button', { class: 'btn small', onclick: () => go('/') }, 'My leagues')),
      el('p', { class: 'muted' }, `Waiting for managers · ${L.members.length}/${s.n} joined`),
      el('div', { class: 'chips static' }, [`${s.roster} players + ${E.staffN(L)} staff`, `${s.roster + E.staffN(L)} rounds`, `Clock: ${clockLabel(s.clock)}`, s.trading ? 'Trading on' : 'Trading off', s.rankings ? 'Rankings on' : 'Rankings off', `Tie: ${s.tie === 'vote' ? 'tiebreaker vote' : 'shared'}`, s.public ? 'Public' : 'Invite only'].map(t => el('span', { class: 'chip' }, t))));
    const inv = el('div', { class: 'card' }, el('h3', { class: 'plain' }, 'Invite managers'));
    if (isComm()) {
      const box = el('div', { class: 'invite' }, 'Loading invite link…');
      inv.append(box);
      api.getInvite(LID).then(code => {
        const link = location.href.split('#')[0] + '#/join/' + LID + '/' + code;
        box.replaceChildren(el('input', { id: 'invite-link', readonly: true, value: link }),
          el('div', { class: 'row' },
            el('button', { class: 'btn primary', onclick: () => share(link) }, 'Share link'),
            el('button', { class: 'btn', onclick: () => copy(link) }, 'Copy')),
          el('p', { class: 'small muted' }, 'Anyone with this link can join until the league is full.'));
      }).catch(() => box.textContent = 'Could not load the invite link.');
    } else inv.append(el('p', { class: 'muted' }, 'Ask the commissioner for the invite link.'));
    const mem = el('div', { class: 'card' }, el('h3', { class: 'plain' }, 'Managers'));
    const orderList = (L.order && L.order.length ? L.order : L.members);
    orderList.forEach((u, i) => {
      mem.append(el('div', { class: 'lrow' },
        el('div', null, el('div', { class: 'pname' }, (L.order && L.order.length ? (i + 1) + '. ' : '') + mgrName(u), u === L.commissioner ? ' ' : '', u === L.commissioner ? el('span', { class: 'tag staff' }, 'Commissioner') : null, isBot(u) ? el('span', { class: 'tag' }, 'Computer') : null), el('div', { class: 'small muted' }, isBot(u) ? 'Computer manager' : userName(u))),
        el('div', { class: 'row tight' },
          u === me.uid ? el('button', { class: 'btn small', onclick: renameFranchise }, 'Rename') : null,
          isComm() && L.order && L.order.length ? [el('button', { class: 'btn small', onclick: () => moveOrder(i, -1), disabled: i === 0 }, '↑'), el('button', { class: 'btn small', onclick: () => moveOrder(i, 1), disabled: i === orderList.length - 1 }, '↓')] : null,
          isComm() && u !== me.uid ? el('button', { class: 'btn small', onclick: () => confirmBox(`Remove ${mgrName(u)} from the league?`, () => removeMember(u)) }, 'Remove') : null)));
    });
    const actions = el('div', { class: 'card' });
    if (isComm()) {
      actions.append(el('h3', { class: 'plain' }, 'Commissioner'),
        el('div', { class: 'row' },
          el('button', { class: 'btn', onclick: () => guard(() => api.update(LID, { order: shuffle(L.members.slice()) })) }, 'Randomize draft order'),
          el('button', { class: 'btn', onclick: () => guard(async () => { await api.update(LID, { 'settings.rankings': !s.rankings }); logAction(s.rankings ? 'Commissioner turned player rankings off' : 'Commissioner turned player rankings on'); }) }, s.rankings ? 'Turn rankings off' : 'Turn rankings on'),
          el('button', { class: 'btn', disabled: L.members.length >= s.n, onclick: () => addBots(1) }, 'Add computer manager'),
          el('button', { class: 'btn', disabled: L.members.length >= s.n, onclick: () => addBots(s.n - L.members.length) }, 'Fill open spots with computers'),
          el('button', { class: 'btn primary', disabled: L.members.length < 2, onclick: startDraft }, 'Start draft')),
        el('p', { class: 'small muted' }, L.members.length < s.n ? `Only ${L.members.length} of ${s.n} have joined. Starting now shrinks the league to ${L.members.length} managers.` : 'Everyone is in. Set the order, then start.'));
    } else {
      actions.append(el('p', { class: 'muted' }, 'The commissioner will start the draft.'), el('button', { class: 'btn', onclick: () => confirmBox('Leave this league?', leave) }, 'Leave league'));
    }
    root.replaceChildren(card, inv, mem, actions, rulesCard());
  }
  const CPU_NAMES = ['Harbor City Ironclads', 'Granite Peak Rams', 'Bayou Thunder', 'Prairie Wolves', 'Copper Valley Miners', 'Lakeshore Gales', 'Redwood Sentinels', 'Desert Vipers',
    'Capital Monarchs', 'Riverbend Barons', 'Coastal Marauders', 'Northern Lights', 'Steel Town Forge', 'Sunbelt Scorpions', 'Highland Clansmen', 'Twin Rivers Otters', 'Mesa Rattlers',
    'Bluegrass Colts', 'Gulf Coast Hurricanes', 'Iron Range Moose', 'Cherry Hill Blossoms', 'Canyon Condors', 'Delta Kings', 'Evergreen Lumberjacks', 'Frontier Outlaws', 'Glacier Bay Orcas',
    'Heartland Huskers', 'Island Kraken', 'Junction City Rails', 'Keystone Knights', 'Lone Star Mustangs'];
  function botPatch(Lc, count) {
    const taken = new Set(Object.values(Lc.managers).map(m => m.franchise));
    const names = shuffle(CPU_NAMES.filter(x => !taken.has(x)));
    const members = Lc.members.slice(), bots = botsOf(Lc).slice(), managers = Object.assign({}, Lc.managers);
    for (let i = 0; i < count && members.length < Lc.settings.n; i++) {
      const id = 'cpu-' + rid(8).toLowerCase();
      members.push(id); bots.push(id); managers[id] = { name: 'Computer', franchise: names[i] || ('Computer ' + (bots.length)), bot: true, joinedAt: now() };
    }
    return { members, bots, managers };
  }
  async function addBots(count) {
    if (count < 1) return;
    const ok = await guard(async () => { await api.tx(LID, Lc => { if (Lc.status !== 'lobby') throw new Error('The draft has started'); return botPatch(Lc, count); }); return true; });
    if (ok) logAction(count === 1 ? 'Commissioner added a computer manager' : `Commissioner added ${count} computer managers`);
  }
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function moveOrder(i, d) { const o = L.order.slice(); [o[i], o[i + d]] = [o[i + d], o[i]]; guard(() => api.update(LID, { order: o })); }
  async function removeMember(u) {
    await guard(() => api.tx(LID, Lc => { const managers = Object.assign({}, Lc.managers); delete managers[u]; return { members: Lc.members.filter(x => x !== u), managers, order: (Lc.order || []).filter(x => x !== u), bots: botsOf(Lc).filter(x => x !== u) }; }));
    logAction(`Commissioner removed ${mgrName(u)}`);
  }
  async function leave() { await guard(() => api.tx(LID, Lc => { if (Lc.status !== 'lobby') throw new Error('The draft has started'); const managers = Object.assign({}, Lc.managers); delete managers[me.uid]; return { members: Lc.members.filter(x => x !== me.uid), managers, order: (Lc.order || []).filter(x => x !== me.uid) }; })); go('/'); }
  function renameFranchise() {
    const inp = el('input', { id: 'ren', maxlength: 40, value: L.managers[me.uid].franchise });
    modal(el('div', null, el('label', { class: 'field' }, el('span', null, 'Franchise name'), inp)), [['Save', () => guard(() => api.update(LID, { ['managers.' + me.uid + '.franchise']: inp.value.trim().slice(0, 40) || me.name })), true], ['Cancel']]);
  }
  async function startDraft() {
    const n = L.members.length;
    const probs = E.poolProblems(n, RL()); if (probs.length) return toast(probs[0], true);
    const ok = await guard(async () => { await startLeague(LID, !(L.order && L.order.length)); return true; });
    if (ok) logAction('The draft has started');
  }
  // Locks today's player data for this league, then starts the draft.
  async function startLeague(id, randomOrder) {
    let lock = null;
    try { await api.setSnapshot(id, { json: E.LOCK_JSON, version: E.DATA.version || E.DATA.asof, at: now() }); lock = E.DATA.version || E.DATA.asof; }
    catch (e) { console.warn('snapshot', e); toast('Player data could not be locked for this league (update the security rules). It will use the latest data.', true); }
    await api.tx(id, Lc => {
      if (Lc.status !== 'lobby') throw new Error('Already started');
      let order = (Lc.order || []).filter(u => Lc.members.includes(u));
      Lc.members.forEach(u => { if (!order.includes(u)) order.push(u); });
      if (randomOrder) order = shuffle(order);
      return { order, status: 'drafting', 'settings.n': order.length, picks: [], owner: {}, pickOwners: {}, paused: false, pickDeadline: Lc.settings.clock ? now() + Lc.settings.clock * 1000 : 0, startedAt: now(), dataLock: lock };
    });
  }
  function copy(text) { try { navigator.clipboard.writeText(text).then(() => toast('Copied'), () => fallbackCopy()); } catch (e) { fallbackCopy(); } function fallbackCopy() { const i = $('#invite-link'); if (i) { i.select(); try { document.execCommand('copy'); toast('Copied'); } catch (e) { toast('Select the link and copy it', true); } } } }
  function share(link) { if (navigator.share) navigator.share({ title: 'Join my Flex Franchise Draft league', text: `Join "${L.name}" on Flex Franchise Draft`, url: link }).catch(() => { }); else copy(link); }

  // ---------- draft room ----------
  function header() {
    const k = L.picks.length, owner = E.onClock(L), mine = owner === me.uid;
    let next = -1; for (let j = k; j < E.totalPicks(L); j++) if (E.ownerOfPick(L, j) === me.uid) { next = j; break; }
    return el('div', { class: 'hdr' + (mine ? ' mine' : '') },
      el('div', { class: 'hdr-main' },
        el('div', { class: 'small muted' }, `${L.name} · Round ${E.roundOf(L, k)} of ${E.rounds(L)} · Pick ${E.pickInRound(L, k)} · #${k + 1}`),
        el('div', { class: 'otc' }, L.paused ? 'Draft paused' : mine ? 'You are on the clock' : 'On the clock: ' + mgrName(owner) + (isBot(owner) ? ' (computer)' : '')),
        !mine && next > k ? el('div', { class: 'small muted' }, `Your next pick: #${next + 1} (${next - k} away)`) : null),
      el('div', { class: 'hdr-side' },
        L.settings.clock && L.pickDeadline && !L.paused ? el('div', { id: 'clock', class: 'clock' }, fmtDur(L.pickDeadline - now())) : null,
        el('button', { class: 'btn small', onclick: () => go('/') }, 'Leagues')));
  }
  function tabsBar() {
    const T = D.teams.get(me.uid);
    const needs = T.unmet.length + T.unmetStaff.length;
    const pend = trades.filter(t => t.status === 'pending' && t.to === me.uid).length;
    const unread = Math.max(0, chat.length - UI.chatSeen);
    const list = [['players', 'Players'], ['queue', `Queue (${priv.queue.length})`], ['myboard', 'My Board'], ['roster', `My Roster${needs ? ' · ' + needs : ''}`], ['board', 'Draft Board'], ['teams', 'Teams']];
    if (L.settings.trading) list.push(['trades', 'Trades' + (pend ? ` (${pend})` : '')]);
    list.push(['chat', 'Chat' + (unread && UI.tab !== 'chat' ? ` (${unread})` : '')]);
    if (isComm()) list.push(['comm', 'Commissioner']);
    return el('nav', { class: 'tabs' }, list.map(([k, l]) => el('button', { class: 'tab ' + (UI.tab === k ? 'on' : ''), onclick: () => { UI.tab = k; if (k === 'chat') UI.chatSeen = chat.length; render(); } }, l)));
  }
  function renderDraft(root) {
    const body = el('div', { class: 'body' });
    root.replaceChildren(header(), tabsBar(), body);
    if (L.paused) body.append(el('div', { class: 'note' }, 'The commissioner paused the draft. Clocks are stopped.'));
    ({ players: vPlayers, queue: vQueue, myboard: vMyBoard, roster: b => vRoster(b, me.uid), board: vBoard, teams: vTeams, trades: vTrades, chat: vChat, comm: vComm })[UI.tab](body);
  }
  const canPickNow = () => L.status === 'drafting' && !L.paused && E.onClock(L) === me.uid;

  function vPlayers(body) {
    const filters = ['ALL', 'NEEDS', ...POS_P, ...RL()];
    const search = el('input', { id: 'psearch', class: 'search', type: 'search', placeholder: 'Search by name', value: UI.search });
    search.addEventListener('input', () => { UI.search = search.value; UI.showN = 60; list(); });
    const chk = (label, key) => { const c = el('input', { type: 'checkbox', checked: UI[key] }); c.addEventListener('change', () => { UI[key] = c.checked; UI.showN = 60; list(); }); return el('label', { class: 'chk' }, c, label); };
    const box = el('div', { class: 'list' });
    body.append(el('div', { class: 'tools' }, search,
      el('div', { class: 'chips' }, filters.map(f => el('button', { class: 'chip ' + (UI.pos === f ? 'on' : ''), 'data-pos': POS_DOT[posGroup(f)] ? f : null, style: POS_DOT[posGroup(f)] ? '--dot:' + POS_DOT[posGroup(f)] : null, onclick: () => { UI.pos = f; UI.showN = 60; render(); } }, f === 'ALL' ? 'All' : f === 'NEEDS' ? 'My needs' : f))),
      el('div', { class: 'toggles' }, chk('Hide drafted', 'hideDrafted'), chk('Hide practice squad & free agents', 'hideAvail')),
      L.settings.rankings ? el('div', { class: 'sortbar' }, el('span', { class: 'small muted' }, 'Sort:'),
        [['alpha', 'A–Z'], ['overall', 'Overall rank'], ['pos', 'Position rank']].map(([k, l]) => el('button', { class: 'chip ' + (sortMode() === k ? 'on' : ''), onclick: () => { UI.sort = k; UI.showN = 60; render(); } }, l))) : null), box);
    list();
    function list() {
      const q = UI.search.trim().toLowerCase(); const T = D.teams.get(me.uid);
      const rows = []; let total = 0;
      for (const id of ALL_IDS) {
        const p = PEOPLE.get(id);
        if (p.kind === 'S' && !p.q.some(r => RL().includes(r))) continue;   // e.g. GMs in leagues without a GM spot
        if (UI.hideDrafted && D.drafted.has(id)) continue;
        if (UI.hideAvail && (p.s === 'Practice squad' || p.s === 'Free agent')) continue;
        if (UI.pos === 'NEEDS') { if (!E.fillsNeed(T, p)) continue; } else if (UI.pos !== 'ALL' && !p.q.includes(UI.pos)) continue;
        if (q && !p.n.toLowerCase().includes(q)) continue;
        total++; rows.push(p);
      }
      const mode = sortMode();
      if (mode !== 'alpha') rows.sort(rankCompare(mode));
      rows.length = Math.min(rows.length, UI.showN);
      const label = mode === 'alpha' ? 'alphabetical' : mode === 'overall' ? 'by overall rank' : (POS_P.includes(UI.pos) ? `by ${UI.pos} rank` : 'by position rank: every position\'s #1, then every #2…');
      box.replaceChildren(el('div', { class: 'small muted count' }, `${total} ${total === 1 ? 'person' : 'people'} · ${label}`),
        mode !== 'alpha' ? el('div', { class: 'small muted count' }, 'Interim rankings from 2024–26 stats (offensive line: playing time only). Overall rank compares each player to others at his position. Kickers, punters and staff are ranked by position only.') : null);
      rows.forEach(p => box.append(personRow(p)));
      if (total > rows.length) box.append(el('button', { class: 'btn more', onclick: () => { UI.showN += 100; list(); } }, `Show more (${total - rows.length} left)`));
      if (!total) box.append(el('div', { class: 'empty' }, 'No one matches.'));
    }
  }
  const sortMode = () => (L && L.settings.rankings ? (UI.sort || 'alpha') : 'alpha');
  const POS_ORDER = POS_P.concat(['GM', 'HC', 'OC', 'DC']);
  function rankKey(p, mode) {
    if (mode === 'overall') return [E.RANK.overall.get(p.id) || 1e6 + (POS_ORDER.indexOf(p.q[0]) * 1e4) + (E.posRank(p.id) || 9999), 0];
    const pos = POS_P.includes(UI.pos) ? UI.pos : p.q[0];
    const r = E.posRank(p.id, pos);
    return [r || 1e6, POS_ORDER.indexOf(pos)];
  }
  const rankCompare = mode => (a, b) => { const x = rankKey(a, mode), y = rankKey(b, mode); return (x[0] - y[0]) || (x[1] - y[1]) || a.n.localeCompare(b.n); };
  function rankBadge(p) {
    if (!L.settings.rankings || p.kind === 'S') return null;
    const o = E.RANK.overall.get(p.id), pos = POS_P.includes(UI.pos) ? UI.pos : p.q[0], pr = E.posRank(p.id, pos);
    if (!o && !pr) return el('span', { class: 'rk muted' }, 'Unranked');
    return el('span', { class: 'rk' }, (o ? '#' + o + ' ' : '') + (pr ? pos + pr : ''));
  }
  function personRow(p, extra) {
    const d = D.drafted.get(p.id);
    const can = canPickNow();
    const reason = !d && can ? E.illegalPick(L, D, me.uid, p.id) : null;
    const inQ = priv.queue.includes(p.id), onB = priv.board.includes(p.id);
    return el('div', { class: 'prow' + (d ? ' taken' : '') },
      el('div', { class: 'pmain' },
        el('div', { class: 'pname' }, el('button', { class: 'linkbtn', onclick: () => showProfile(p) }, p.n), ' ', tags(p), ' ', rankBadge(p)),
        el('div', { class: 'small muted' }, (p.t || '—') + ' · ', p.q.map(q => posBadge(q)), d ? ` ${mgrName((L.owner || {})[p.id] || d.by)}, #${d.k + 1}` : ''),
        strengthLine(p),
        reason ? el('div', { class: 'small warn' }, reason) : null),
      el('div', { class: 'pact' }, extra || null,
        el('button', { class: 'btn small icon ' + (onB ? 'on' : ''), title: onB ? 'Remove from My Board' : 'Add to My Board', 'aria-label': 'My Board', onclick: () => toggleList('board', p.id) }, onB ? '★' : '☆'),
        d ? null : el('button', { class: 'btn small ' + (inQ ? 'on' : ''), onclick: () => toggleList('queue', p.id) }, inQ ? 'Queued' : '+ Queue'),
        d || !can ? null : el('button', { class: 'btn small primary', disabled: !!reason, onclick: () => makePick(p.id) }, 'Draft')));
  }
  function vQueue(body) {
    body.append(el('p', { class: 'muted small' }, 'If your clock runs out while this page is open, the first legal person here is picked for you. If you are offline, another manager\'s screen makes a needs-based pick instead, since your queue is private.'));
    if (!priv.queue.length) return body.append(el('div', { class: 'empty' }, 'Your queue is empty. Tap + Queue on the Players tab.'));
    priv.queue.forEach((id, i) => { const p = PEOPLE.get(id); body.append(personRow(p, [el('span', { class: 'qn' }, i + 1 + '.'), el('button', { class: 'btn small', disabled: i === 0, onclick: () => moveIn('queue', i, -1) }, '↑'), el('button', { class: 'btn small', disabled: i === priv.queue.length - 1, onclick: () => moveIn('queue', i, 1) }, '↓')])); });
  }
  function vMyBoard(body) {
    body.append(el('p', { class: 'muted small' }, 'Your private rankings and watchlist. Only you can see this. Tap ☆ on any player to add them.'));
    if (!priv.board.length) return body.append(el('div', { class: 'empty' }, 'Nobody on your board yet.'));
    priv.board.forEach((id, i) => { const p = PEOPLE.get(id); body.append(personRow(p, [el('span', { class: 'qn' }, i + 1 + '.'), el('button', { class: 'btn small', disabled: i === 0, onclick: () => moveIn('board', i, -1) }, '↑'), el('button', { class: 'btn small', disabled: i === priv.board.length - 1, onclick: () => moveIn('board', i, 1) }, '↓')])); });
  }
  function vRoster(body, uid) {
    const T = D.teams.get(uid); const R = L.settings.roster;
    const m = E.lineup(T.players, SLOTS), ms = E.lineup(T.staff, RL());
    const reserves = m.extra;
    const st = (l, v) => el('div', { class: 'stat' }, el('div', { class: 'v' }, v), el('div', { class: 'small muted' }, l));
    body.append(el('div', { class: 'summary' }, st('Players', `${T.players.length}/${R}`), st('Staff', `${T.staff.length}/${E.staffN(L)}`), st('Required open', String(T.unmet.length + T.unmetStaff.length)), st('Picks left', String(T.future.length))));
    const pickInfo = id => { const d = D.drafted.get(id); return d ? `#${d.k + 1}${d.by !== uid ? ' · via trade' : ''}` : ''; };
    const row = (slot, id, hint) => { const p = id ? PEOPLE.get(id) : null; const key = slot || (p ? p.q[0] : ''); return el('div', { class: 'slot' + (p ? '' : ' open') }, el('div', { class: 'slab' }, key ? posBadge(key, key === 'DEF' ? '11th D' : key) : ''), el('div', { class: 'sval' }, p ? [el('button', { class: 'linkbtn', onclick: () => showProfile(p) }, p.n), ' ', tags(p), el('span', { class: 'small muted' }, ` ${p.t || '—'} · ${pickInfo(id)}`)] : el('span', { class: 'muted' }, 'Open' + (hint ? ' · ' + hint : '')))); };
    [['Offense', ['QB', 'RB', 'WR', 'TE', 'LT', 'LG', 'C', 'RG', 'RT']], ['Defense', [...DEF, 'DEF']], ['Special teams', ['K', 'P']]].forEach(([g, ps]) => {
      const sec = el('div', { class: 'sec' }, el('h3', null, g));
      SLOTS.forEach((s, i) => { if (ps.includes(s)) sec.append(row(s, m.bySlot[i], s === 'DEF' ? 'DE/DT/LB/CB/S' : '')); });
      body.append(sec);
    });
    const ss = el('div', { class: 'sec' }, el('h3', null, 'Franchise staff')); RL().forEach((r, i) => ss.append(row(r, ms.bySlot[i]))); body.append(ss);
    const rs = el('div', { class: 'sec' }, el('h3', null, `Unrestricted picks (${reserves.length}/${R - SLOTS.length})`));
    if (!reserves.length) rs.append(el('div', { class: 'small muted pad' }, 'None yet.')); reserves.forEach(id => rs.append(row('', id))); body.append(rs);
    if (T.future.length) body.append(el('p', { class: 'small muted' }, 'Upcoming picks: ' + T.future.slice(0, 12).map(k => `R${E.roundOf(L, k)} #${k + 1}`).join(', ') + (T.future.length > 12 ? '…' : '')));
  }
  function vBoard(body) {
    const wrap = el('div', { class: 'board-wrap' }), tbl = el('table', { class: 'board' });
    const n = E.nTeams(L);
    tbl.append(el('thead', null, el('tr', null, el('th', { class: 'rnd' }, 'Rd'), L.order.map(u => el('th', { class: u === me.uid ? 'me' : '' }, mgrName(u))))));
    const tb = el('tbody'); const cur = L.picks.length;
    for (let r = 0; r < E.rounds(L); r++) {
      const cells = new Array(n);
      for (let i = 0; i < n; i++) {
        const k = r * n + i, col = E.snakeIdx(k, n), pk = L.picks[k], p = pk ? PEOPLE.get(pk.p) : null;
        const own = pk ? pk.u : E.ownerOfPick(L, k), traded = own !== L.order[col];
        cells[col] = el('td', { class: (L.order[col] === me.uid ? 'me ' : '') + (k === cur ? 'cur ' : '') + (p ? 'pos-' + posGroup(p.q[0]) : 'empty') },
          p ? [el('div', { class: 'bn' }, p.n), el('div', { class: 'bp' }, p.q[0] + (pk.a ? ' · auto' : '') + (traded ? ' · ' + mgrName(own) : ''))] : [k === cur ? el('div', { class: 'bn' }, 'On clock') : null, traded ? el('div', { class: 'bp' }, '→ ' + mgrName(own)) : null]);
      }
      tb.append(el('tr', null, el('td', { class: 'rnd' }, String(r + 1)), cells));
    }
    tbl.append(tb); wrap.append(tbl); body.append(posLegend(), wrap);
    requestAnimationFrame(() => { const c = wrap.querySelector('.cur'); if (c) c.scrollIntoView({ block: 'nearest', inline: 'center' }); });
  }
  function teamSelect() {
    if (!UI.viewTeam || !L.order.includes(UI.viewTeam)) UI.viewTeam = me.uid;
    const s = el('select', { class: 'teamsel' }); L.order.forEach(u => s.append(el('option', { value: u, selected: u === UI.viewTeam }, mgrName(u) + (u === me.uid ? ' (you)' : ''))));
    s.addEventListener('change', () => { UI.viewTeam = s.value; render(); });
    return s;
  }
  function vTeams(body) { body.append(teamSelect()); vRoster(body, UI.viewTeam); }

  // ---------- trades ----------
  const assetLabel = a => a.startsWith('k:') ? `Pick R${E.roundOf(L, +a.slice(2))} #${+a.slice(2) + 1}` : (() => { const p = PEOPLE.get(a); return `${p.n} (${p.q[0]})`; })();
  const splitAssets = set => ({ people: [...set].filter(a => !a.startsWith('k:')), picks: [...set].filter(a => a.startsWith('k:')).map(a => +a.slice(2)) });
  const describeSide = s => [...s.people.map(id => { const p = PEOPLE.get(id); return p ? `${p.n} (${p.q[0]})` : id; }), ...s.picks.map(k => `Pick R${E.roundOf(L, k)} #${k + 1}`)].join(', ') || 'nothing';
  function vTrades(body) {
    const pending = trades.filter(t => t.status === 'pending');
    const inc = pending.filter(t => t.to === me.uid), out = pending.filter(t => t.from === me.uid);
    body.append(el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => { UI.tradeWith = null; UI.tradeSel = { give: new Set(), get: new Set() }; openTradeBuilder(body); } }, 'Propose a trade')));
    const sec = (title, items, mk) => { const s = el('div', { class: 'sec' }, el('h3', null, title)); if (!items.length) s.append(el('div', { class: 'pad small muted' }, 'None')); items.forEach(t => s.append(mk(t))); body.append(s); };
    sec('Offers to you', inc, t => tradeCard(t, [['Accept', () => acceptTrade(t), true], ['Decline', () => decideTrade(t, 'declined')]]));
    sec('Your offers', out, t => tradeCard(t, [['Cancel offer', () => decideTrade(t, 'cancelled')]]));
    sec('League trade history', trades.filter(t => t.status !== 'pending').slice().reverse().slice(0, 30), t => tradeCard(t, isComm() && t.status === 'accepted' ? [['Reverse (commissioner)', () => confirmBox('Reverse this trade? Only do this for cheating, collusion or a technical error.', () => reverseTrade(t))]] : []));
  }
  function tradeCard(t, actions) {
    const prob = t.status === 'pending' ? E.tradeProblem(L, D, t) : null;
    return el('div', { class: 'trade' },
      el('div', { class: 'small muted' }, `${mgrName(t.from)} → ${mgrName(t.to)} · ${t.status}`),
      el('div', null, el('b', null, mgrName(t.from) + ' gives: '), describeSide(t.give)),
      el('div', null, el('b', null, mgrName(t.to) + ' gives: '), describeSide(t.get)),
      t.msg ? el('div', { class: 'small muted' }, '“' + t.msg + '”') : null,
      prob ? el('div', { class: 'small warn' }, 'No longer valid: ' + prob) : null,
      actions.length ? el('div', { class: 'row tight' }, actions.map(([l, fn, p]) => el('button', { class: 'btn small' + (p ? ' primary' : ''), disabled: p && !!prob, onclick: fn }, l))) : null);
  }
  function openTradeBuilder() {
    const wrap = el('div', { class: 'tb' });
    const draw = () => {
      const partner = UI.tradeWith;
      const sel = el('select', { class: 'teamsel' }, el('option', { value: '' }, 'Choose a franchise…'), L.order.filter(u => u !== me.uid && !isBot(u)).map(u => el('option', { value: u, selected: u === partner }, mgrName(u))));
      sel.addEventListener('change', () => { UI.tradeWith = sel.value || null; UI.tradeSel.get = new Set(); draw(); });
      const col = (uid, key, title) => {
        const T = D.teams.get(uid); const c = el('div', { class: 'tcol' }, el('div', { class: 'small muted' }, title));
        const items = [...T.players, ...T.staff].map(id => id).concat(T.future.map(k => 'k:' + k));
        if (!items.length) c.append(el('div', { class: 'small muted' }, 'Nothing to trade yet'));
        items.forEach(a => { const cb = el('input', { type: 'checkbox', checked: UI.tradeSel[key].has(a) }); cb.addEventListener('change', () => { cb.checked ? UI.tradeSel[key].add(a) : UI.tradeSel[key].delete(a); draw(); }); c.append(el('label', { class: 'chk tl' }, cb, assetLabel(a))); });
        return c;
      };
      let prob = 'Choose a franchise to trade with';
      let tr = null;
      if (partner) { tr = { from: me.uid, to: partner, give: splitAssets(UI.tradeSel.give), get: splitAssets(UI.tradeSel.get) }; prob = E.tradeProblem(L, D, tr); }
      const msg = el('input', { id: 'trade-msg', maxlength: 140, placeholder: 'Optional message' });
      wrap.replaceChildren(el('h3', { class: 'plain' }, 'Propose a trade'), sel,
        partner ? el('div', { class: 'tcols' }, col(me.uid, 'give', 'You give'), col(partner, 'get', mgrName(partner) + ' gives')) : null,
        partner ? msg : null,
        el('div', { class: 'small ' + (prob ? 'warn' : 'ok') }, prob || 'This trade is legal for both franchises.'));
      return { tr, prob, msg };
    };
    let st = draw();
    modal(wrap, [['Send offer', async () => {
      st = draw(); if (st.prob) { toast(st.prob, true); return false; }
      const ok = await guard(async () => { await api.addSub(LID, 'trades', Object.assign({}, st.tr, { status: 'pending', at: now(), msg: (st.msg.value || '').slice(0, 140) })); return true; });
      if (ok) toast('Trade offer sent'); return ok ? undefined : false;
    }, true], ['Cancel']]);
    const origDraw = draw; // redraw hooks into same wrap
    st = origDraw();
  }
  async function acceptTrade(t) {
    const ok = await guard(async () => {
      await api.txTrade(LID, t.id, (Lc, Tc) => {
        if (Tc.status !== 'pending') throw new Error('This offer is no longer open');
        if (Tc.to !== me.uid) throw new Error('Only the receiving manager can accept');
        if (Lc.status !== 'drafting') throw new Error('Trading is closed');
        const why = E.tradeProblem(Lc, E.derive(Lc), Tc); if (why) throw new Error(why);
        const a = E.applyTrade(Lc, Tc);
        return { league: { owner: a.owner, pickOwners: a.pickOwners, lastTrade: t.id }, trade: { status: 'accepted', decidedAt: now() } };
      });
      return true;
    });
    if (ok) { toast('Trade accepted'); api.addSub(LID, 'chat', { u: me.uid, sys: true, at: now(), text: `Trade: ${mgrName(t.from)} sends ${describeSide(t.give)} to ${mgrName(t.to)} for ${describeSide(t.get)}` }).catch(() => { }); }
  }
  function decideTrade(t, status) { guard(() => api.updateSub(LID, 'trades', t.id, { status, decidedAt: now() })); }
  async function reverseTrade(t) {
    const inv = { from: t.to, to: t.from, give: t.get, get: t.give };
    const ok = await guard(async () => {
      await api.txTrade(LID, t.id, (Lc, Tc) => {
        if (Tc.status !== 'accepted') throw new Error('Only completed trades can be reversed');
        const why = E.tradeProblem(Lc, E.derive(Lc), inv); if (why) throw new Error('Cannot reverse: ' + why);
        const a = E.applyTrade(Lc, inv);
        return { league: { owner: a.owner, pickOwners: a.pickOwners, lastTrade: t.id }, trade: { status: 'reversed', reversedAt: now() } };
      });
      return true;
    });
    if (ok) logAction(`Commissioner reversed a trade between ${mgrName(t.from)} and ${mgrName(t.to)}`);
  }

  // ---------- chat ----------
  function vChat(body) {
    const box = el('div', { class: 'chat' });
    if (!chat.length) box.append(el('div', { class: 'empty' }, 'No messages yet.'));
    chat.forEach(m => box.append(el('div', { class: 'msg' + (m.sys ? ' sys' : '') + (m.u === me.uid ? ' mine' : '') },
      m.sys ? el('span', null, m.text) : [el('div', { class: 'small muted' }, mgrName(m.u), m.u === L.commissioner ? ' · Commissioner' : ''), el('div', null, m.text)])));
    const inp = el('input', { id: 'chat-in', maxlength: 500, placeholder: 'Message the league' });
    const send = () => { const v = inp.value.trim(); if (!v) return; inp.value = ''; guard(() => api.addSub(LID, 'chat', { u: me.uid, text: v.slice(0, 500), at: now() })); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
    body.append(box, el('div', { class: 'chatbar' }, inp, el('button', { class: 'btn primary', onclick: send }, 'Send')));
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  }

  // ---------- commissioner ----------
  function vComm(body) {
    const clockSel = el('select', { id: 'comm-clock' }); CLOCKS.forEach(([v, t]) => clockSel.append(el('option', { value: v, selected: v === L.settings.clock }, t)));
    const last = L.picks[L.picks.length - 1];
    body.append(el('div', { class: 'card' },
      el('h3', { class: 'plain' }, 'Draft controls'),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: togglePause }, L.paused ? 'Resume draft' : 'Pause draft'),
        el('button', { class: 'btn', disabled: L.paused, onclick: () => confirmBox(`Auto-pick now for ${mgrName(E.onClock(L))}?`, async () => { await autoPick(false, true); logAction(`Commissioner made an automatic pick for ${mgrName(E.onClock(L))}`); }) }, 'Auto-pick for team on clock'),
        el('button', { class: 'btn', disabled: !last, onclick: () => confirmBox(last ? `Undo pick #${L.picks.length} (${PEOPLE.get(last.p).n})?` : '', undoLast) }, 'Undo last pick')),
      el('label', { class: 'field' }, el('span', null, 'Pick clock'), clockSel),
      el('button', { class: 'btn', onclick: () => { const v = +clockSel.value; guard(async () => { await api.update(LID, { 'settings.clock': v, pickDeadline: v ? now() + v * 1000 : 0 }); logAction(`Commissioner changed the pick clock to ${clockLabel(v)}`); }); } }, 'Apply clock'),
      el('p', { class: 'small muted' }, 'Every commissioner action is posted to league chat and the log below. Commissioners can\'t see private queues, rankings or individual ballots.')));
    const lg = el('div', { class: 'sec' }, el('h3', null, 'Commissioner log'));
    if (!logItems.length) lg.append(el('div', { class: 'pad small muted' }, 'No actions yet.'));
    logItems.slice().reverse().forEach(x => lg.append(el('div', { class: 'slot' }, el('div', { class: 'slab' }, new Date(x.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })), el('div', { class: 'sval' }, x.text))));
    body.append(lg);
  }
  async function togglePause() {
    const p = !L.paused;
    await guard(() => api.update(LID, { paused: p, pickDeadline: !p && L.settings.clock ? now() + L.settings.clock * 1000 : L.pickDeadline }));
    logAction(p ? 'Commissioner paused the draft' : 'Commissioner resumed the draft');
  }
  async function undoLast() {
    let name = '';
    const ok = await guard(async () => {
      await api.tx(LID, Lc => {
        const pk = Lc.picks[Lc.picks.length - 1]; if (!pk) throw new Error('No picks to undo');
        if ((Lc.owner || {})[pk.p] !== pk.u) throw new Error('That pick was traded and can\'t be undone');
        const owner = Object.assign({}, Lc.owner); delete owner[pk.p]; name = PEOPLE.get(pk.p).n;
        return { picks: Lc.picks.slice(0, -1), owner, pickDeadline: Lc.settings.clock ? now() + Lc.settings.clock * 1000 : 0 };
      });
      return true;
    });
    if (ok) logAction(`Commissioner undid the pick of ${name}`);
  }

  // ---------- voting & results ----------
  async function closeVoting() {
    if (!L || L.status !== 'voting') return;
    const round = L.vote.round;
    const ballots = await api.getBallots(LID, round);
    await api.tx(LID, Lc => {
      if (Lc.status !== 'voting' || Lc.vote.round !== round || now() <= Lc.vote.deadline) return null;
      const res = E.tally(ballots, Lc.vote.candidates);
      const history = (Lc.voteHistory || []).concat([{ round, tally: res.tally, ballots: ballots.length }]);
      if (res.top.length > 1 && Lc.settings.tie === 'vote' && round === 1) {
        const eligible = humansOf(Lc).filter(u => !res.top.includes(u));
        if (eligible.length) return { voteHistory: history, vote: { round: 2, deadline: now() + Lc.settings.voteHours * 3600000, candidates: res.top, voters: eligible } };
      }
      return { voteHistory: history, status: 'complete', result: { champions: res.top, shared: res.top.length > 1, round, decidedAt: now() } };
    });
  }
  function renderResults(root) {
    const kids = [el('div', { class: 'row between' }, el('h2', null, L.name), el('button', { class: 'btn small', onclick: () => go('/') }, 'My leagues'))];
    if (L.status === 'voting') {
      const v = L.vote; const iVote = v.voters.includes(me.uid); const voted = voters.some(x => x.id === v.round + '_' + me.uid);
      const count = voters.filter(x => x.round === v.round).length;
      const card = el('div', { class: 'card' },
        el('h3', { class: 'plain' }, v.round === 2 ? 'Tiebreaker vote' : 'Vote for the champion'),
        el('p', { class: 'muted' }, `The draft is complete. ${count} of ${v.voters.length} ballots cast · closes in `, el('span', { id: 'vclock' }, fmtDur(v.deadline - now())), '. Results stay hidden until voting closes.'));
      if (!iVote) card.append(el('p', null, v.round === 2 ? 'Your franchise is in the tiebreaker, so you can\'t vote this round.' : 'You are not eligible to vote.'));
      else if (voted) card.append(el('p', { class: 'ok' }, 'Your ballot is in. It is anonymous.'));
      else {
        const sel = el('select', { id: 'ballot' }, el('option', { value: '' }, 'Choose a franchise…'), v.candidates.filter(u => u !== me.uid).map(u => el('option', { value: u }, mgrName(u))));
        card.append(sel, el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => { if (!sel.value) return toast('Pick a franchise', true); confirmBox(`Vote for ${mgrName(sel.value)}? You can't change it.`, () => guard(async () => { await api.castVote(LID, v.round, sel.value); toast('Vote cast'); })); } }, 'Cast anonymous vote')));
      }
      if (isComm()) card.append(el('button', { class: 'btn', onclick: () => confirmBox('Close voting now? Ballots will be counted immediately.', () => guard(async () => { await api.update(LID, { 'vote.deadline': now() - 1 }); logAction('Commissioner closed voting early'); })) }, 'Close voting now (commissioner)'));
      kids.push(card);
    } else if (L.result && L.result.noVote) {
      kids.push(el('div', { class: 'card champ' }, el('div', { class: 'champ-name' }, 'Draft complete'), el('div', { class: 'small muted' }, 'You drafted against computer managers, so there is no champion vote. Compare the final rosters below.')));
    } else if (L.result) {
      const r = L.result;
      kids.push(el('div', { class: 'card champ' },
        el('div', { class: 'small muted' }, r.shared ? 'Co-champions' : 'Flex Franchise Draft Champion'),
        el('div', { class: 'champ-name' }, r.champions.map(mgrName).join(' & ') || 'No votes were cast'),
        (L.voteHistory || []).map(h => el('div', { class: 'small muted' }, (h.round === 2 ? 'Tiebreaker: ' : 'Vote: ') + Object.entries(h.tally).sort((a, b) => b[1] - a[1]).map(([u, n]) => `${mgrName(u)} ${n}`).join(' · ')))));
    }
    kids.push(el('div', { class: 'card' }, el('h3', { class: 'plain' }, 'Final rosters'), teamSelect(), el('div', { id: 'rost' }), el('button', { class: 'btn', onclick: exportText }, 'Export rosters as text')));
    root.replaceChildren(...kids);
    vRoster($('#rost'), UI.viewTeam);
  }
  function exportText() {
    const lines = [L.name, `${L.order.length} franchises · ${L.settings.roster} players + ${E.staffN(L)} staff`, ''];
    L.order.forEach(u => {
      const T = D.teams.get(u); const m = E.lineup(T.players, SLOTS), ms = E.lineup(T.staff, RL());
      const nm = id => { if (!id) return '(open)'; const p = PEOPLE.get(id); return `${p.n} (${p.t || 'FA'}, ${p.q.join('/')})`; };
      lines.push('== ' + mgrName(u) + ' ==');
      RL().forEach((r, i) => lines.push(`${r}: ${nm(ms.bySlot[i])}`));
      SLOTS.forEach((s, i) => lines.push(`${SLOT_LABEL[s] || s}: ${nm(m.bySlot[i])}`));
      m.extra.forEach(id => lines.push('Unrestricted: ' + nm(id)));
      lines.push('');
    });
    const ta = el('textarea', { class: 'export', readonly: true }); ta.value = lines.join('\n');
    modal(el('div', null, el('p', null, 'Copy the rosters:'), ta), [['Copy', () => { ta.select(); try { navigator.clipboard.writeText(ta.value).catch(() => document.execCommand('copy')); } catch (e) { document.execCommand('copy'); } toast('Copied'); return false; }, true], ['Close']]);
  }

  function rulesCard() {
    return el('details', { class: 'card' }, el('summary', null, 'Draft rules (quick version)'),
      el('ul', { class: 'small' },
        el('li', null, 'Snake draft. Every franchise drafts its player roster plus 3 staff: head coach (HC), offensive coordinator (OC) and defensive coordinator (DC). You are the general manager. (Leagues created before this change keep a GM spot.)'),
        el('li', null, 'Required: 2 QB, 2 RB, 3 WR, 2 TE, LT, LG, C, RG, RT, 2 DE, 2 DT, 3 LB, 2 CB, 1 S, K, P, plus an 11th defender (DE/DT/LB/CB/S). Every other pick is unrestricted.'),
        el('li', null, 'Picks that would make a legal roster impossible are blocked.'),
        el('li', null, 'Players are assumed fully healthy. Rankings are off unless the commissioner turns them on; until the Flex Personnel Rating is ready they are interim, based on 2024–26 stats.'),
        el('li', null, 'Trades must swap the same number of assets on each side so every roster ends up full. Trading closes when the draft ends.'),
        el('li', null, 'Any coach who has coached in the NFL is eligible, but only for the staff roles they\'re qualified for.'),
        el('li', null, 'Champion: anonymous league vote. You can\'t vote for yourself.')));
  }

  // ---------- boot ----------
  async function boot() {
    $('#asof').textContent = E.DATA.asof;
    const cfg = window.FFD_FIREBASE_CONFIG;
    const forceDemo = /[?&]demo=1/.test(location.search);
    if (cfg && cfg.apiKey && !forceDemo) {
      try { api = await window.FFB.firebaseBackend(cfg); }
      catch (e) { console.error(e); api = window.FFB.localBackend(); setTimeout(() => toast('Could not reach the online server. Running in demo mode.', true), 500); }
    } else api = window.FFB.localBackend();
    $('#mode').textContent = api.kind === 'firebase' ? 'Online' : 'Demo mode · this device only';
    route = parseHash();
    api.onUser(u => { me = u; startHomeWatch(); if (!me) closeLeague(); openRoute(); });
    render();
  }
  window.FFD_APP = { get L() { return L; }, get D() { return D; }, get me() { return me; }, get api() { return api; }, makePick, autoPick, acceptTrade, E };
  document.addEventListener('DOMContentLoaded', boot);
})();
