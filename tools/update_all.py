"""Weekly refresh: download data, rebuild players/staff and rankings, check them, rebuild the site.

Run from anywhere:  python tools/update_all.py            (downloads fresh data)
                    python tools/update_all.py --offline  (reuses tools/.cache)
If a check fails, the script exits with an error and nothing is published.
"""
import collections, json, os, runpy, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fetch_data, build_personnel, build_site

REQ = {'QB': 2, 'RB': 2, 'WR': 3, 'TE': 2, 'LT': 1, 'LG': 1, 'C': 1, 'RG': 1, 'RT': 1, 'DE': 2, 'DT': 2, 'LB': 3, 'CB': 2, 'S': 1, 'K': 1, 'P': 1}


def check(data, previous):
    problems = []
    players, staff = data['players'], data['staff']
    if len(players) < 1500:
        problems.append(f'only {len(players)} players')
    cnt = collections.Counter(q for p in players for q in p['q'])
    for pos, n in REQ.items():
        if cnt[pos] < n * 32:
            problems.append(f'only {cnt[pos]} {pos}s for a 32-team league')
    roles = collections.Counter(q for s in staff for q in s['q'])
    for role in ('HC', 'OC', 'DC', 'GM'):
        if roles[role] < 32:
            problems.append(f'only {roles[role]} people qualified as {role}')
    ranked = sum(1 for p in players if p.get('o') is not None)
    if ranked < 1000:
        problems.append(f'only {ranked} players ranked')
    if previous and len(players) < 0.85 * len(previous['players']):
        problems.append(f'player count dropped from {len(previous["players"])} to {len(players)}')
    return problems


def main():
    offline = '--offline' in sys.argv
    out = os.path.join(fetch_data.ROOT, 'data', 'personnel.json')
    previous = json.load(open(out)) if os.path.exists(out) else None
    fetch_data.fetch(offline=offline)
    build_personnel.build()
    runpy.run_path(os.path.join(HERE, 'build_rankings.py'), run_name='__main__')
    runpy.run_path(os.path.join(HERE, 'build_profiles.py'), run_name='__main__')
    data = json.load(open(out))
    problems = check(data, previous)
    if problems:
        if previous:
            json.dump(previous, open(out, 'w'), separators=(',', ':'), allow_nan=False)
        sys.exit('Refresh stopped, nothing published: ' + '; '.join(problems))
    build_site.build()
    print('OK:', data['asof'], '|', len(data['players']), 'players |', len(data['staff']), 'staff')


if __name__ == '__main__':
    main()
