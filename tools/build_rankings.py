"""Interim Flex rankings (until the Flex Personnel Rating exists).

Per season (the current season and the two before it), each player gets a position score, converted to a z-score among
qualified players at that position. Seasons are weighted 65/25/10 (current/last/two seasons ago) per the rulebook's
recency idea, renormalized over the seasons where the player qualified (injury neutrality: missed
seasons don't count as zeros). Rate stats are shrunk toward a low prior so small samples can't top the list.

  QB      EPA per play (passes + sacks + runs), shrunk
  RB      50% scrimmage yards per game, 50% EPA per touch/target (shrunk)
  WR/TE   50% receiving yards per game, 50% EPA per target (shrunk)
  DL/LB/DB  50% box-score production per game, 50% defensive snap share
  K       field-goal + PAT points over the league make rate for each distance, per game
  P       net punting average (shrunk) and inside-20 rate
  OL      snap share only (no public blocking data) -> discounted in the overall list

Fantasy blend: every position except P and OL is 50% the model above and 50% fantasy points per game
(PPR for offense, a standard IDP scale for defenders, distance-based scoring for kickers), all computed
from the same nflverse stats. Confidence: each player's score is pulled toward average by games played
(10 pseudo-games), so a single partial season can't top the list.
Overall rank = position score x position value (POS_VALUE below, an editorial judgment).
"""
import json, collections, os, sys
import pandas as pd, numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_data import CACHE, ROOT, seasons

D = CACHE + os.sep
_s = seasons()  # [two seasons ago, last season, current season]
# Weights: current 65%, previous 25%, two seasons ago 10% (owner asked for this-season emphasis; rulebook draft had 40/30/15). Only seasons with published stats are used.
SEASONS = {s: w for s, w in zip(reversed(_s), (0.65, 0.25, 0.10))
           if os.path.exists(D + f'stats_player_reg_{s}.csv') and os.path.exists(D + f'snap_counts_{s}.csv')}
OUT = os.path.join(ROOT, 'data', 'personnel.json')

per = json.load(open(OUT))
players = per['players']
ids = {p['id'] for p in players}

# snap share per season, keyed by gsis id
roster = pd.concat([pd.read_csv(D + f'roster_{s}.csv', low_memory=False)[['gsis_id', 'pfr_id']] for s in _s if os.path.exists(D + f'roster_{s}.csv')]).dropna().drop_duplicates('pfr_id')
pfr2g = dict(zip(roster.pfr_id, roster.gsis_id))
snap = {}
for s in SEASONS:
    sc = pd.read_csv(D + f'snap_counts_{s}.csv')
    sc['g'] = sc.pfr_player_id.map(pfr2g)
    sc = sc.dropna(subset=['g'])
    for side in ('offense', 'defense'):
        played = sc[sc[side + '_snaps'] > 0]
        agg = played.groupby('g')[side + '_pct'].agg(['mean', 'count'])
        for g, row in agg.iterrows():
            # average share in games played, lightly shrunk by games played (8 pseudo-games at 0.25)
            snap[(s, side, g)] = (row['mean'] * row['count'] + 0.25 * 8) / (row['count'] + 8)

def shrink(total, n, prior, k):
    return (total + prior * k) / (n + k)

def zscores(d):
    if not d: return {}
    v = np.array(list(d.values()), dtype=float)
    mu, sd = v.mean(), v.std() or 1.0
    return {k: (x - mu) / sd for k, x in d.items()}

GP = {}            # (season, gid) -> games played
FP = {}            # (season, kind) -> {gid: shrunk fantasy points per game}
DEF_POS = {'DE': 'DL', 'DT': 'DL', 'LB': 'LB', 'CB': 'DB', 'S': 'DB'}
season_z = collections.defaultdict(dict)   # (pos) -> {(season, gid): z}

for s in SEASONS:
    st = pd.read_csv(D + f'stats_player_reg_{s}.csv', low_memory=False).fillna(0)
    st = st[st.player_id.isin(ids)]
    G = st.set_index('player_id')
    games = G['games'].clip(lower=1)

    # QB
    plays = G.attempts + G.sacks_suffered + G.carries
    q = G[plays >= 50]
    raw = {g: shrink(r.passing_epa + r.rushing_epa, r.attempts + r.sacks_suffered + r.carries, -0.15, 150) for g, r in q.iterrows()}
    for g, z in zscores(raw).items(): season_z['QB'][(s, g)] = z

    # RB
    opp = G.carries + G.targets
    q = G[opp >= 30]
    ypg = {g: (r.rushing_yards + r.receiving_yards) / max(r.games, 1) for g, r in q.iterrows()}
    eff = {g: shrink(r.rushing_epa + r.receiving_epa, r.carries + r.targets, -0.15, 80) for g, r in q.iterrows()}
    zy, ze = zscores(ypg), zscores(eff)
    for g in zy: season_z['RB'][(s, g)] = 0.5 * zy[g] + 0.5 * ze[g]

    # WR / TE (same formula, ranked separately by position below)
    q = G[G.targets >= 20]
    ypg = {g: r.receiving_yards / max(r.games, 1) for g, r in q.iterrows()}
    eff = {g: shrink(r.receiving_epa, r.targets, 0.0, 40) for g, r in q.iterrows()}
    rec_parts = (ypg, eff)

    # defense production per game
    tk = G.def_tackles_solo + 0.5 * G.def_tackle_assists
    prod = {
        'DL': (2.5 * G.def_sacks + 1.0 * G.def_qb_hits + 1.2 * G.def_tackles_for_loss + 0.3 * tk + 2 * G.def_fumbles_forced + G.def_pass_defended) / games,
        'LB': (0.6 * tk + 1.2 * G.def_tackles_for_loss + 2.5 * G.def_sacks + 1.5 * G.def_pass_defended + 4 * G.def_interceptions + 2 * G.def_fumbles_forced) / games,
        'DB': (0.35 * tk + 2.0 * G.def_pass_defended + 5 * G.def_interceptions + 2 * G.def_fumbles_forced + 1.0 * G.def_tackles_for_loss) / games,
    }
    def_parts = {}
    for grp, series in prod.items():
        q = {g: v for g, v in series.items() if G.loc[g, 'games'] >= 3}
        sn = {g: snap.get((s, 'defense', g), 0.0) for g in q}
        def_parts[grp] = (q, sn)

    # K: points over league make rate by distance bucket
    buckets = ['0_19', '20_29', '30_39', '40_49', '50_59', '60_']
    made = {b: G['fg_made_' + b].sum() for b in buckets}; miss = {b: G['fg_missed_' + b].sum() for b in buckets}
    rate = {b: made[b] / (made[b] + miss[b]) if (made[b] + miss[b]) else 0.8 for b in buckets}
    pat_rate = G.pat_made.sum() / max(G.pat_att.sum(), 1)
    q = G[G.fg_att >= 8]
    kraw = {}
    for g, r in q.iterrows():
        over = sum(3 * (r['fg_made_' + b] - rate[b] * (r['fg_made_' + b] + r['fg_missed_' + b])) for b in buckets)
        over += r.pat_made - pat_rate * r.pat_att
        kraw[g] = over / max(r.games, 1) * 17 / (17 + 4 * 17 / max(r.fg_att, 1))  # light shrink for low attempts
    for g, z in zscores(kraw).items(): season_z['K'][(s, g)] = z

    # P
    q = G[G.pt_att >= 15]
    lg_net = G.pt_net_yards.sum() / max(G.pt_att.sum(), 1)
    net = {g: shrink(r.pt_net_yards, r.pt_att, lg_net - 2, 25) for g, r in q.iterrows()}
    in20 = {g: r.pt_inside_20 / r.pt_att for g, r in q.iterrows()}
    zn, zi = zscores(net), zscores(in20)
    for g in zn: season_z['P'][(s, g)] = 0.75 * zn[g] + 0.25 * zi[g]

    # fantasy points per game (shrunk with 3 pseudo-games at a low value) and games played
    gp_s = G['games']
    for g in G.index: GP[(s, g)] = float(gp_s[g])
    idp = (G.def_tackles_solo + 0.5 * G.def_tackle_assists + 4 * G.def_sacks + G.def_tackles_for_loss + G.def_qb_hits
           + 3 * G.def_interceptions + 1.5 * G.def_pass_defended + 3 * G.def_fumbles_forced + 2 * G.fumble_recovery_opp
           + 6 * G.def_tds + 2 * G.def_safeties)
    kfp = (3 * (G.fg_made_0_19 + G.fg_made_20_29 + G.fg_made_30_39) + 4 * G.fg_made_40_49 + 5 * (G.fg_made_50_59 + G.fg_made_60_)
           + G.pat_made - G.fg_missed - G.pat_missed)
    for name, series in (('off', G.fantasy_points_ppr), ('idp', idp), ('k', kfp)):
        FP[(s, name)] = {g: float(series[g]) / (float(gp_s[g]) + 3) for g in G.index if gp_s[g] >= 1}

    # stash per-season parts that are ranked per listed position
    season_z.setdefault('_rec', {})[s] = rec_parts
    season_z.setdefault('_def', {})[s] = def_parts
    # OL: offensive snap share
    season_z.setdefault('_ol', {})[s] = {p['id']: snap[(s, 'offense', p['id'])] for p in players if (s, 'offense', p['id']) in snap}

pmap = {p['id']: p for p in players}
OL = {'LT', 'LG', 'C', 'RG', 'RT'}

# position-specific season z for WR/TE/defense/OL among players listed at that position
for s in SEASONS:
    ypg, eff = season_z['_rec'][s]
    for pos in ('WR', 'TE'):
        keys = [g for g in ypg if pos in pmap[g]['q']]
        zy, ze = zscores({g: ypg[g] for g in keys}), zscores({g: eff[g] for g in keys})
        for g in keys: season_z[pos][(s, g)] = 0.5 * zy[g] + 0.5 * ze[g]
    for pos, grp in DEF_POS.items():
        q, sn = season_z['_def'][s][grp]
        keys = [g for g in q if pos in pmap[g]['q']]
        zp, zs = zscores({g: q[g] for g in keys}), zscores({g: sn[g] for g in keys})
        for g in keys: season_z[pos][(s, g)] = 0.5 * zp[g] + 0.5 * zs[g]
    olshare = season_z['_ol'][s]
    for pos in OL:
        keys = [g for g in olshare if pos in pmap[g]['q'] and olshare[g] > 0.1]
        for g, z in zscores({g: olshare[g] for g in keys}).items(): season_z[pos][(s, g)] = z

# blend each position's season z with a fantasy-points z among the same players
FKIND = {'QB': 'off', 'RB': 'off', 'WR': 'off', 'TE': 'off', 'K': 'k', 'DE': 'idp', 'DT': 'idp', 'LB': 'idp', 'CB': 'idp', 'S': 'idp'}
for pos, kind in FKIND.items():
    for s in SEASONS:
        keys = [g for (ss, g) in season_z[pos] if ss == s]
        fp = FP.get((s, kind), {})
        zf = zscores({g: fp.get(g, 0.0) for g in keys})
        for g in keys: season_z[pos][(s, g)] = 0.5 * season_z[pos][(s, g)] + 0.5 * zf[g]

def combine(pos, g):
    tot = wsum = 0.0; games = 0.0
    for s, w in SEASONS.items():
        z = season_z[pos].get((s, g))
        if z is not None: tot += w * z; wsum += w; games += GP.get((s, g), 0.0)
    if not wsum: return None
    conf = games / (games + 10)          # fewer games -> pulled toward average
    return round(float(tot / wsum * conf), 4)

# Position value for the overall list (editorial; top QB > top WR/edge > ... > top off-ball LB)
POS_VALUE = {'QB': 1.0, 'WR': 0.9, 'DE': 0.8, 'LT': 0.8, 'CB': 0.8, 'RB': 0.78, 'TE': 0.75, 'DT': 0.68,
             'RT': 0.7, 'S': 0.68, 'LB': 0.6, 'C': 0.6, 'LG': 0.58, 'RG': 0.58}

counts = collections.Counter()
for p in players:
    z = {}
    for pos in p['q']:
        v = combine(pos, p['id'])
        if v is not None: z[pos] = v
    p['z'] = z
    vals = [z[pos] * POS_VALUE[pos] * (0.7 if pos in OL else 1.0) for pos in z if pos in POS_VALUE]  # OL: playing time only
    o = round(max(vals), 4) if vals else None
    p['o'] = o
    prim = p['q'][0]
    if z: counts[prim] += 1

# r (used by computer picks) = overall percentile 0..1
ranked = sorted([p for p in players if p['o'] is not None], key=lambda p: p['o'])
for i, p in enumerate(ranked): p['r'] = round((i + 1) / len(ranked), 4)
for p in players:
    if p['o'] is None: p['r'] = 0.0

per['rankingNote'] = f'Interim rankings: {min(SEASONS)}-{max(SEASONS)} stats blended with fantasy points (OL: playing time only)'
json.dump(per, open(OUT, 'w'), separators=(',', ':'), allow_nan=False)
print('ranked by primary position:', dict(counts), 'total ranked', len(ranked), 'of', len(players))
