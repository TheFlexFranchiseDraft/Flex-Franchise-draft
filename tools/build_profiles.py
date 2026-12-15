"""Player profile extras: measurements, combine results, draft slot and stat-based strength tags.

Writes p['x'] = {ht, wt, col, exp, dr, c: {40, bench, vert, broad, cone, sh}, g: [tags]} (keys only when known).
Sources (all nflverse): rosters (height, weight, college, experience, draft slot) and the combine file
(nflverse redistributes it from Pro Football Reference; only players who worked out at the NFL Combine have drills,
pro-day results are not included).

Strength tags compare each player with others at his listed position over the current and previous season combined
(a tag needs top-quarter production with a minimum workload). They describe stats, not scouting opinions.
"""
import json, os, sys
import pandas as pd, numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_data import CACHE, ROOT, seasons

D = CACHE + os.sep
OUT = os.path.join(ROOT, 'data', 'personnel.json')
per = json.load(open(OUT))
players = per['players']
pmap = {p['id']: p for p in players}
_s = seasons()

# ---- roster facts (latest season that lists the player) ----
ros = []
for s in _s:
    if os.path.exists(D + f'roster_{s}.csv'):
        ros.append(pd.read_csv(D + f'roster_{s}.csv', low_memory=False).assign(_s=s))
ros = pd.concat(ros).sort_values('_s').drop_duplicates('gsis_id', keep='last').set_index('gsis_id')
num = lambda v: None if v is None or (isinstance(v, float) and np.isnan(v)) else v

# ---- combine ----
comb = pd.read_csv(D + 'combine.csv') if os.path.exists(D + 'combine.csv') else pd.DataFrame(columns=['pfr_id'])
comb = comb.dropna(subset=['pfr_id']).drop_duplicates('pfr_id', keep='last').set_index('pfr_id')

def height_str(inches):
    inches = num(inches)
    return f"{int(inches) // 12}-{int(inches) % 12}" if inches else None

# ---- stats over current + previous season ----
st = []
for s in _s[-2:]:
    if os.path.exists(D + f'stats_player_reg_{s}.csv'):
        st.append(pd.read_csv(D + f'stats_player_reg_{s}.csv', low_memory=False))
st = pd.concat(st).dropna(subset=['player_id'])
num_cols = st.select_dtypes('number').columns.drop('season', errors='ignore')
S = st.groupby('player_id')[list(num_cols)].sum()
S = S[S.index.isin(pmap)]
gm = S.games.clip(lower=1)

def top_quarter(series, eligible, low=False):
    """ids in the top 25% of series among eligible ids (bottom 25% if low)."""
    v = series[series.index.isin(eligible)].replace([np.inf, -np.inf], np.nan).dropna()
    if len(v) < 8: return set()
    cut = v.quantile(0.25 if low else 0.75)
    return set(v[v <= cut].index if low else v[v >= cut].index)

def at(pos): return {g for g in S.index if pos in pmap[g]['q']}

TAGS = {}
def tag(ids, label):
    for g in ids: TAGS.setdefault(g, []).append(label)

# QB (min 150 dropbacks)
qb = {g for g in at('QB') if S.loc[g, 'attempts'] + S.loc[g, 'sacks_suffered'] >= 150}
db = S.attempts + S.sacks_suffered + S.carries
tag(top_quarter((S.passing_epa + S.rushing_epa) / db, qb), 'Efficient passer')
tag(top_quarter(S.passing_air_yards / S.attempts.clip(lower=1), qb), 'Pushes the ball downfield')
tag(top_quarter(S.passing_cpoe / gm, qb), 'Accurate')
tag(top_quarter(S.rushing_yards / gm, qb), 'Dual threat')
tag(top_quarter(S.passing_interceptions / S.attempts.clip(lower=1), qb, low=True), 'Protects the ball')

# RB (min 60 carries)
rb = {g for g in at('RB') if S.loc[g, 'carries'] >= 60}
tag(top_quarter(S.carries / gm, rb), 'Workhorse')
tag(top_quarter(S.rushing_yards / S.carries.clip(lower=1), rb), 'Explosive runner')
tag(top_quarter(S.targets / gm, rb), 'Receiving back')
tag(top_quarter(S.rushing_tds / gm, rb), 'Finds the end zone')
tag(top_quarter((S.rushing_fumbles_lost + S.receiving_fumbles_lost) / (S.carries + S.receptions).clip(lower=1), rb, low=True), 'Ball security')

# WR / TE (min 30 targets)
for pos in ('WR', 'TE'):
    rec = {g for g in at(pos) if S.loc[g, 'targets'] >= 30}
    tag(top_quarter(S.targets / gm, rec), 'Target magnet')
    tag(top_quarter(S.receiving_yards / S.receptions.clip(lower=1), rec), 'Deep threat' if pos == 'WR' else 'Seam stretcher')
    tag(top_quarter(S.receiving_yards_after_catch / S.receptions.clip(lower=1), rec), 'Yards after catch')
    tag(top_quarter(S.receptions / S.targets.clip(lower=1), rec), 'Reliable hands')
    tag(top_quarter(S.receiving_tds / gm, rec), 'Red-zone threat')

# Defense (min 6 games)
tk = S.def_tackles_solo + 0.5 * S.def_tackle_assists
for pos in ('DE', 'DT', 'LB'):
    d = {g for g in at(pos) if S.loc[g, 'games'] >= 6}
    tag(top_quarter((S.def_sacks + 0.5 * S.def_qb_hits) / gm, d), 'Pass rusher')
    tag(top_quarter(S.def_tackles_for_loss / gm, d), 'Run stopper')
    if pos == 'LB':
        tag(top_quarter(tk / gm, d), 'Tackling machine')
        tag(top_quarter(S.def_pass_defended / gm, d), 'Coverage linebacker')
    tag(top_quarter((S.def_fumbles_forced + S.def_interceptions) / gm, d), 'Takeaway maker')
for pos in ('CB', 'S'):
    d = {g for g in at(pos) if S.loc[g, 'games'] >= 6}
    tag(top_quarter((S.def_interceptions * 2 + S.def_pass_defended) / gm, d), 'Ball hawk')
    tag(top_quarter(tk / gm, d), 'Run support')
    tag(top_quarter(S.def_fumbles_forced / gm, d), 'Forces fumbles')

# K / P
k = {g for g in at('K') if S.loc[g, 'fg_att'] >= 15}
tag(top_quarter(S.fg_made_50_59 + S.fg_made_60_, k), 'Big leg')
tag(top_quarter(S.fg_made / S.fg_att.clip(lower=1), k), 'Automatic')
pp = {g for g in at('P') if S.loc[g, 'pt_att'] >= 30}
tag(top_quarter(S.pt_yards / S.pt_att.clip(lower=1), pp), 'Big leg')
tag(top_quarter(S.pt_inside_20 / S.pt_att.clip(lower=1), pp), 'Pins it deep')

# ---- speed tag from the combine 40 (top 10% at the player's position group in the combine file) ----
GROUP = {'QB': 'QB', 'RB': 'RB', 'FB': 'RB', 'WR': 'WR', 'TE': 'TE', 'OT': 'OL', 'OG': 'OL', 'C': 'OL', 'OL': 'OL',
         'DE': 'DL', 'DT': 'DL', 'DL': 'DL', 'EDGE': 'DL', 'OLB': 'LB', 'ILB': 'LB', 'LB': 'LB', 'CB': 'DB', 'S': 'DB', 'DB': 'DB', 'SAF': 'DB'}
c40 = comb.dropna(subset=['forty']).copy()
c40['grp'] = c40.pos.map(GROUP)
fast_cut = c40.groupby('grp').forty.quantile(0.10).to_dict()

n_c = n_tags = 0
for p in players:
    x = {}
    if p['id'] in ros.index:
        r = ros.loc[p['id']]
        if height_str(r.height): x['ht'] = height_str(r.height)
        if num(r.weight): x['wt'] = int(r.weight)
        if isinstance(r.college, str): x['col'] = r.college
        if num(r.years_exp) is not None: x['exp'] = int(r.years_exp)
        if num(r.draft_number) and num(r.entry_year): x['dr'] = f"{int(r.entry_year)} draft, pick {int(r.draft_number)}"
        elif num(r.entry_year): x['dr'] = f"{int(r.entry_year)} undrafted"
        pfr = r.pfr_id if isinstance(r.pfr_id, str) else None
        if pfr and pfr in comb.index:
            c = comb.loc[pfr]; cc = {}
            for key, col in (('40', 'forty'), ('bench', 'bench'), ('vert', 'vertical'), ('broad', 'broad_jump'), ('cone', 'cone'), ('sh', 'shuttle')):
                v = num(c[col])
                if v is not None: cc[key] = float(v)
            if cc: x['c'] = cc; n_c += 1
            grp = GROUP.get(c.pos)
            if 'forty' in c and num(c.forty) and grp in fast_cut and c.forty <= fast_cut[grp]:
                TAGS.setdefault(p['id'], []).insert(0, f"Elite speed for a {grp} ({c.forty:.2f} 40)")
    tags = TAGS.get(p['id'], [])[:4]
    if tags: x['g'] = tags; n_tags += 1
    if x: p['x'] = x
    else: p.pop('x', None)

json.dump(per, open(OUT, 'w'), separators=(',', ':'), allow_nan=False)
print(f'profiles: {n_c} with combine drills, {n_tags} with strength tags, of {len(players)} players')
