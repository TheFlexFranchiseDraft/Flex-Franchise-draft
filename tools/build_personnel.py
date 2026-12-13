"""Build data/personnel.json: every eligible player (with qualified positions) and staff member.

Players: the latest season's NFL rosters (retired players excluded). Qualified positions come from
team depth charts over the last three seasons (listed in a team's top 3 at a spot in 2+ weeks).
Staff: head coaches from game data; OC/DC/GM from tools/staff.json; former NFL head coaches from
game data and tools/coaching_candidates.csv are eligible for their listed roles.
"""
import collections, csv, datetime, hashlib, json, os, sys
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_data import CACHE, ROOT, seasons

OUT = os.path.join(ROOT, 'data', 'personnel.json')
TOOLS = os.path.join(ROOT, 'tools')

POSOK = {'QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'DB', 'K', 'P'}
STATUS = {'ACT': 'Active', 'RES': 'Reserve/IR', 'INA': 'Inactive', 'DEV': 'Practice squad', 'CUT': 'Free agent',
          'TRC': 'Active', 'TRT': 'Active', 'TRD': 'Active', 'EXE': 'Exempt'}
NEW_MAP = {'QB': 'QB', 'RB': 'RB', 'FB': 'RB', 'WR': 'WR', 'TE': 'TE', 'LT': 'LT', 'LG': 'LG', 'C': 'C', 'RG': 'RG', 'RT': 'RT',
           'LDE': 'DE', 'RDE': 'DE', 'LDT': 'DT', 'RDT': 'DT', 'NT': 'DT', 'WLB': 'LB', 'SLB': 'LB', 'MLB': 'LB', 'LILB': 'LB', 'RILB': 'LB',
           'LCB': 'CB', 'RCB': 'CB', 'NB': 'CB', 'FS': 'S', 'SS': 'S', 'PK': 'K', 'K': 'K', 'P': 'P'}
OLD_MAP = {'QB': 'QB', 'RB': 'RB', 'FB': 'RB', 'WR': 'WR', 'TE': 'TE', 'LT': 'LT', 'LG': 'LG', 'C': 'C', 'RG': 'RG', 'RT': 'RT',
           'DE': 'DE', 'LDE': 'DE', 'RDE': 'DE', 'EDGE': 'DE', 'DT': 'DT', 'NT': 'DT', 'LB': 'LB', 'OLB': 'LB', 'ILB': 'LB', 'MLB': 'LB',
           'SAM': 'LB', 'WLB': 'LB', 'WILL': 'LB', 'MIKE': 'LB', 'LILB': 'LB', 'RILB': 'LB', 'SLB': 'LB',
           'CB': 'CB', 'LCB': 'CB', 'RCB': 'CB', 'NCB': 'CB', 'NB': 'CB', 'S': 'S', 'FS': 'S', 'SS': 'S', 'K': 'K', 'P': 'P'}
FALLBACK = {'QB': ['QB'], 'RB': ['RB'], 'FB': ['RB'], 'WR': ['WR'], 'TE': ['TE'], 'T': ['LT', 'RT'], 'G': ['LG', 'RG'], 'C': ['C'],
            'OL': ['LT', 'LG', 'C', 'RG', 'RT'], 'DE': ['DE'], 'DT': ['DT'], 'NT': ['DT'], 'DL': ['DT', 'DE'], 'OLB': ['LB'], 'ILB': ['LB'],
            'MLB': ['LB'], 'LB': ['LB'], 'CB': ['CB'], 'FS': ['S'], 'SS': ['S'], 'S': ['S'], 'DB': ['CB', 'S'], 'K': ['K'], 'P': ['P']}
ALLOW = {'QB': {'QB'}, 'RB': {'RB'}, 'WR': {'WR', 'RB', 'TE'}, 'TE': {'TE', 'WR'}, 'OL': {'LT', 'LG', 'C', 'RG', 'RT'},
         'DL': {'DE', 'DT', 'LB'}, 'LB': {'LB', 'DE'}, 'DB': {'CB', 'S'}, 'K': {'K', 'P'}, 'P': {'P', 'K'}}
NFL_ASSISTANTS = {'Brian Callahan', 'Kliff Kingsbury'}  # coaches on an NFL staff in a non-coordinator role


def path(name):
    return os.path.join(CACHE, name)


def available(prefix):
    return [s for s in seasons() if os.path.exists(path(f'{prefix}_{s}.csv'))]


def build():
    roster_seasons = available('roster')
    if not roster_seasons:
        sys.exit('no roster files')
    rs = roster_seasons[-1]
    r = pd.read_csv(path(f'roster_{rs}.csv'), low_memory=False)
    r = r[r.position.isin(POSOK) & ~r.status.isin(['RET'])].copy()
    r['st'] = r.status.map(STATUS).fillna('Active')

    # depth-chart listings -> qualified positions
    cnt = collections.defaultdict(collections.Counter)
    for s in available('depth_charts'):
        d = pd.read_csv(path(f'depth_charts_{s}.csv'), low_memory=False)
        if 'pos_abb' in d.columns:  # 2025+ format: dated daily snapshots
            d = d[d.pos_rank <= 3].copy()
            d['pos'] = d.pos_abb.map(NEW_MAP)
            d['wk'] = pd.to_datetime(d.dt).dt.strftime('%G-%V')
        else:  # older weekly format
            d = d[d.depth_team <= 3].copy()
            d['pos'] = d.depth_position.astype(str).str.strip().map(OLD_MAP)
            d['wk'] = d.season.astype(str) + '-' + d.week.astype(str)
        d = d.dropna(subset=['pos', 'gsis_id'])
        for (gid, p), n in d.groupby(['gsis_id', 'pos']).wk.nunique().items():
            cnt[gid][p] += n

    players, seen = [], set()
    for _, p in r.iterrows():
        gid = p.gsis_id
        items = [(n, pos) for pos, n in cnt.get(gid, {}).items() if pos in ALLOW[p.position]]
        tot = sum(n for n, _ in items)
        q = [pos for n, pos in sorted(items, reverse=True) if n >= 2 or n == tot]
        if not q:
            q = FALLBACK.get(str(p.depth_chart_position), FALLBACK.get(p.position, []))
        if not q:
            continue
        if not isinstance(gid, str):  # no NFL id: fall back to other stable ids, never a random one
            gid = None
            for col, pre in (('espn_id', 'E-'), ('sportradar_id', 'S-'), ('pfr_id', 'P-')):
                v = p.get(col)
                if isinstance(v, float) and v == v: v = str(int(v))
                if isinstance(v, (str, int)) and str(v).strip() and str(v) != 'nan':
                    gid = pre + str(v); break
            if gid is None:
                gid = 'X-' + hashlib.md5((p.full_name + '|' + str(p.get('birth_date'))).encode()).hexdigest()[:12]
        if gid in seen:
            continue
        seen.add(gid)
        players.append({'id': gid, 'n': p.full_name, 't': p.team if isinstance(p.team, str) else '', 'q': list(q), 's': p.st, 'r': 0})
    players.sort(key=lambda x: x['n'])

    # head coaches from game results
    games = pd.read_csv(path('games.csv'), low_memory=False)
    played = games[games.result.notna()]
    cur = max(seasons())
    gs = played[played.season == cur]
    if gs.empty:
        gs = played[played.season == cur - 1]
    hc = {}
    for _, x in gs.sort_values('gameday').iterrows():
        hc[x.home_team] = x.home_coach
        hc[x.away_team] = x.away_coach
    staff_cfg = json.load(open(os.path.join(TOOLS, 'staff.json')))

    staff = []
    for role, dct in (('HC', hc), ('OC', staff_cfg['OC']), ('DC', staff_cfg['DC']), ('GM', staff_cfg['GM'])):
        for t, nm in sorted(dct.items()):
            staff.append({'id': f'{role}-{t}', 'n': nm, 't': t, 'q': [role], 's': 'Active', 'r': 0})
    by = {}
    for x in staff:  # same person in two roles on one team (e.g. a HC who is also DC)
        k = (x['n'], x['t'])
        if k in by:
            by[k]['q'] += x['q']
        else:
            by[k] = x
    staff = list(by.values())
    current = {s['n'] for s in staff}

    # former coaches: the candidates list, plus every head coach from the last three seasons not currently on staff
    cand = {}
    for row in csv.DictReader(open(os.path.join(TOOLS, 'coaching_candidates.csv'))):
        n = row['Name'].strip()
        if n:
            cand[n] = [x.strip() for x in row['Qualified positions'].split('/') if x.strip()]
    recent = played[played.season.isin(seasons())]
    for n in pd.concat([recent.home_coach, recent.away_coach]).dropna().unique():
        cand.setdefault(n, ['HC'])
    for n, q in sorted(cand.items()):
        if n in current:
            continue
        staff.append({'id': 'CAND-' + n.replace(' ', '_').replace("'", ''), 'n': n, 't': '', 'q': q,
                      's': 'NFL assistant' if n in NFL_ASSISTANTS else 'Former NFL coach', 'r': 0})

    wk = gs.week.max() if not gs.empty else None
    season_label = int(gs.season.max()) if not gs.empty else cur
    if wk is None:
        asof = f'{cur} preseason'
    elif wk > 18:
        asof = f'{season_label} season through the playoffs'
    else:
        asof = f'{season_label} season through Week {int(wk)}'
    data = {'asof': asof, 'version': datetime.date.today().isoformat(), 'players': players, 'staff': staff}
    json.dump(data, open(OUT, 'w'), separators=(',', ':'), allow_nan=False)
    print(f'{len(players)} players, {len(staff)} staff, {asof}')
    return data


if __name__ == '__main__':
    build()
