/* Backends: Firebase (real multiplayer) and Local (demo on one device / automated tests). Same interface. */
(function (G) {
  'use strict';
  const FB_VER = '10.12.2';

  // ================= Firebase =================
  async function firebaseBackend(config) {
    const base = `https://www.gstatic.com/firebasejs/${FB_VER}/`;
    const [{ initializeApp }, A, F] = await Promise.all([
      import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
    const app = initializeApp(config);
    const auth = A.getAuth(app);
    const db = F.getFirestore(app);
    try { await A.getRedirectResult(auth); } catch (e) { /* ignore */ }
    const L = id => F.doc(db, 'leagues', id);
    const sub = (id, c) => F.collection(db, 'leagues', id, c);
    const snapList = s => s.docs.map(d => Object.assign({ id: d.id }, d.data()));
    const api = {
      kind: 'firebase',
      onUser(cb) { return A.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, name: u.displayName || (u.email || 'Manager').split('@')[0] } : null)); },
      async signIn() {
        const prov = new A.GoogleAuthProvider();
        try { await A.signInWithPopup(auth, prov); }
        catch (e) {
          if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return A.signInWithRedirect(auth, prov);
          throw e;
        }
      },
      signOut() { return A.signOut(auth); },
      async createLeague(data, code) {
        const ref = F.doc(F.collection(db, 'leagues'));
        const batch = F.writeBatch(db);
        batch.set(ref, data);
        batch.set(F.doc(db, 'leagues', ref.id, 'secret', 'invite'), { code });
        await batch.commit();
        return ref.id;
      },
      async getInvite(id) { const s = await F.getDoc(F.doc(db, 'leagues', id, 'secret', 'invite')); return s.exists() ? s.data().code : null; },
      async joinLeague(id, code, mgr) {
        const uid = auth.currentUser.uid;
        await F.updateDoc(L(id), { members: F.arrayUnion(uid), ['managers.' + uid]: mgr, lastJoinCode: code || '' });
      },
      async peekLeague(id) { try { const s = await F.getDoc(L(id)); return s.exists() ? s.data() : null; } catch (e) { return null; } },
      watchMyLeagues(uid, cb) { return F.onSnapshot(F.query(F.collection(db, 'leagues'), F.where('members', 'array-contains', uid)), s => cb(snapList(s)), e => cb([], e)); },
      watchPublicLeagues(cb) { return F.onSnapshot(F.query(F.collection(db, 'leagues'), F.where('settings.public', '==', true), F.where('status', '==', 'lobby'), F.limit(50)), s => cb(snapList(s)), e => cb([], e)); },
      watchLeague(id, cb) { return F.onSnapshot(L(id), s => cb(s.exists() ? s.data() : null), e => cb(null, e)); },
      async tx(id, fn) {
        return F.runTransaction(db, async t => {
          const s = await t.get(L(id)); if (!s.exists()) throw new Error('League not found');
          const patch = fn(s.data()); if (patch) t.update(L(id), patch); return patch;
        });
      },
      async txTrade(id, tradeId, fn) {
        return F.runTransaction(db, async t => {
          const tr = F.doc(db, 'leagues', id, 'trades', tradeId);
          const [s, ts] = [await t.get(L(id)), await t.get(tr)];
          const out = fn(s.data(), Object.assign({ id: tradeId }, ts.data()));
          if (out.league) t.update(L(id), out.league);
          if (out.trade) t.update(tr, out.trade);
          return out;
        });
      },
      update(id, patch) { return F.updateDoc(L(id), patch); },
      watchSub(id, c, cb, opt) {
        opt = opt || {};
        const q = opt.limit ? F.query(sub(id, c), F.orderBy('at', 'desc'), F.limit(opt.limit)) : F.query(sub(id, c), F.orderBy('at', 'asc'));
        return F.onSnapshot(q, s => { const l = snapList(s); cb(opt.limit ? l.reverse() : l); }, e => cb([], e));
      },
      addSub(id, c, data) { return F.addDoc(sub(id, c), data); },
      updateSub(id, c, docId, patch) { return F.updateDoc(F.doc(db, 'leagues', id, c, docId), patch); },
      watchPrivate(id, uid, cb) { return F.onSnapshot(F.doc(db, 'leagues', id, 'private', uid), s => cb(s.exists() ? s.data() : {}), () => cb({})); },
      setPrivate(id, uid, data) { return F.setDoc(F.doc(db, 'leagues', id, 'private', uid), data, { merge: true }); },
      async castVote(id, round, forUid) {
        const uid = auth.currentUser.uid;
        const batch = F.writeBatch(db);
        batch.set(F.doc(db, 'leagues', id, 'voters', round + '_' + uid), { round, u: uid });
        batch.set(F.doc(sub(id, 'ballots')), { round, for: forUid });
        await batch.commit();
      },
      watchVoters(id, cb) { return F.onSnapshot(sub(id, 'voters'), s => cb(snapList(s)), () => cb([])); },
      async setSnapshot(id, data) { await F.setDoc(F.doc(db, 'leagues', id, 'snapshot', 'data'), data); },
      async getSnapshot(id) { const s = await F.getDoc(F.doc(db, 'leagues', id, 'snapshot', 'data')); return s.exists() ? s.data() : null; },
      async getBallots(id, round) { const s = await F.getDocs(F.query(sub(id, 'ballots'), F.where('round', '==', round))); return snapList(s); }
    };
    return api;
  }

  // ================= Local (demo / tests) =================
  function localBackend() {
    const KEY = 'ffd-demo-db-v1';
    let mem = null, memUser = null;
    const ls = (() => { try { const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; } catch (e) { return null; } })();
    const ss = (() => { try { sessionStorage.setItem('__t', '1'); return sessionStorage; } catch (e) { return null; } })();
    let bc = null; try { bc = new BroadcastChannel('ffd-demo'); } catch (e) { }
    const watchers = new Set(), userCbs = new Set();
    const read = () => { if (ls) { try { return JSON.parse(ls.getItem(KEY)) || blank(); } catch (e) { return blank(); } } return mem || (mem = blank()); };
    const blank = () => ({ leagues: {}, sub: {}, secret: {}, priv: {} });
    const write = d => { if (ls) ls.setItem(KEY, JSON.stringify(d)); else mem = d; if (bc) bc.postMessage(1); fire(); };
    let fireT = null;
    const fire = () => { clearTimeout(fireT); fireT = setTimeout(() => watchers.forEach(w => w()), 0); };
    if (bc) bc.onmessage = fire;
    window.addEventListener('storage', e => { if (e.key === KEY) fire(); });
    const watch = fn => { watchers.add(fn); setTimeout(fn, 0); return () => watchers.delete(fn); };
    const getUser = () => { if (ss) { try { return JSON.parse(ss.getItem('ffd-demo-user')); } catch (e) { return null; } } return memUser; };
    const setUser = u => { if (ss) ss.setItem('ffd-demo-user', JSON.stringify(u)); else memUser = u; userCbs.forEach(cb => cb(u)); };
    const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    const clone = o => JSON.parse(JSON.stringify(o));
    const subList = (d, id, c) => Object.entries((d.sub[id] && d.sub[id][c]) || {}).map(([k, v]) => Object.assign({ id: k }, v));
    function setPath(obj, path, val) { const ks = path.split('.'); let o = obj; ks.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; }); o[ks[ks.length - 1]] = val; }
    const api = {
      kind: 'local',
      onUser(cb) { userCbs.add(cb); setTimeout(() => cb(getUser()), 0); return () => userCbs.delete(cb); },
      async signIn(name) {
        name = (name || 'Manager').toString().trim().slice(0, 30) || 'Manager';
        setUser({ uid: 'demo-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name });
      },
      async signOut() { setUser(null); },
      async createLeague(data, code) { const d = read(), id = rid(); d.leagues[id] = clone(data); d.secret[id] = code; write(d); return id; },
      async getInvite(id) { return read().secret[id] || null; },
      async joinLeague(id, code, mgr) {
        const d = read(), Lg = d.leagues[id], u = getUser();
        if (!Lg) throw new Error('League not found');
        if (!Lg.settings.public && d.secret[id] !== code) throw new Error('That invite code is not valid');
        if (Lg.status !== 'lobby') throw new Error('This league has already started');
        if (Lg.members.length >= Lg.settings.n && !Lg.members.includes(u.uid)) throw new Error('This league is full');
        if (!Lg.members.includes(u.uid)) Lg.members.push(u.uid);
        Lg.managers[u.uid] = mgr; write(d);
      },
      async peekLeague(id) { const l = read().leagues[id]; return l ? clone(l) : null; },
      watchMyLeagues(uid, cb) { return watch(() => { const d = read(); cb(Object.entries(d.leagues).filter(([, l]) => l.members.includes(uid)).map(([k, l]) => Object.assign({ id: k }, l))); }); },
      watchPublicLeagues(cb) { return watch(() => { const d = read(); cb(Object.entries(d.leagues).filter(([, l]) => l.settings.public && l.status === 'lobby').map(([k, l]) => Object.assign({ id: k }, l))); }); },
      watchLeague(id, cb) { let last = ''; return watch(() => { const l = read().leagues[id]; const s = JSON.stringify(l || null); if (s !== last) { last = s; cb(l ? clone(l) : null); } }); },
      async tx(id, fn) { const d = read(); const l = d.leagues[id]; if (!l) throw new Error('League not found'); const patch = fn(clone(l)); if (patch) { Object.entries(patch).forEach(([k, v]) => setPath(l, k, v)); write(d); } return patch; },
      async txTrade(id, tradeId, fn) {
        const d = read(); const l = d.leagues[id]; const t = d.sub[id].trades[tradeId];
        const out = fn(clone(l), Object.assign({ id: tradeId }, clone(t)));
        if (out.league) Object.entries(out.league).forEach(([k, v]) => setPath(l, k, v));
        if (out.trade) Object.assign(t, out.trade);
        write(d); return out;
      },
      async update(id, patch) { const d = read(); const l = d.leagues[id]; Object.entries(patch).forEach(([k, v]) => setPath(l, k, v)); write(d); },
      watchSub(id, c, cb, opt) {
        let last = '';
        return watch(() => { const d = read(); let l = subList(d, id, c).sort((a, b) => a.at - b.at); if (opt && opt.limit) l = l.slice(-opt.limit); const s = JSON.stringify(l); if (s !== last) { last = s; cb(l); } });
      },
      async addSub(id, c, data) { const d = read(); d.sub[id] = d.sub[id] || {}; d.sub[id][c] = d.sub[id][c] || {}; const k = rid(); d.sub[id][c][k] = clone(data); write(d); return { id: k }; },
      async updateSub(id, c, docId, patch) { const d = read(); Object.assign(d.sub[id][c][docId], clone(patch)); write(d); },
      watchPrivate(id, uid, cb) { let last = ''; return watch(() => { const v = (read().priv[id] || {})[uid] || {}; const s = JSON.stringify(v); if (s !== last) { last = s; cb(clone(v)); } }); },
      async setPrivate(id, uid, data) { const d = read(); d.priv[id] = d.priv[id] || {}; d.priv[id][uid] = Object.assign(d.priv[id][uid] || {}, clone(data)); write(d); },
      async castVote(id, round, forUid) {
        const d = read(), u = getUser(); d.sub[id] = d.sub[id] || {}; d.sub[id].voters = d.sub[id].voters || {}; d.sub[id].ballots = d.sub[id].ballots || {};
        const vk = round + '_' + u.uid;
        if (d.sub[id].voters[vk]) throw new Error('You already voted');
        if (forUid === u.uid) throw new Error('You cannot vote for yourself');
        d.sub[id].voters[vk] = { round, u: u.uid, at: Date.now() }; d.sub[id].ballots[rid()] = { round, for: forUid }; write(d);
      },
      watchVoters(id, cb) { let last = ''; return watch(() => { const l = subList(read(), id, 'voters'); const s = JSON.stringify(l); if (s !== last) { last = s; cb(l); } }); },
      async getBallots(id, round) { return subList(read(), id, 'ballots').filter(b => b.round === round); },
      async setSnapshot(id, data) { const d = read(); d.snap = d.snap || {}; if (d.snap[id]) throw new Error('Snapshot already saved'); d.snap[id] = data; write(d); },
      async getSnapshot(id) { const d = read(); return (d.snap && d.snap[id]) || null; },
      _reset() { if (ls) ls.removeItem(KEY); mem = null; fire(); }
    };
    return api;
  }

  G.FFB = { firebaseBackend, localBackend };
})(window);
