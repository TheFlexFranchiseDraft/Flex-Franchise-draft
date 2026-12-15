"""Download the nflverse files the game needs into tools/.cache/.

Seasons: the current NFL season and the two before it. A file that doesn't exist yet
(for example a new season's stats in August) is skipped.
"""
import datetime, os, sys, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tools', '.cache')
BASE = 'https://github.com/nflverse/nflverse-data/releases/download/'


def current_season(today=None):
    today = today or datetime.date.today()
    # The NFL season starts in September; January-August games/data still belong to last season.
    return today.year if today.month >= 9 else today.year - 1


def seasons():
    s = current_season()
    return [s - 2, s - 1, s]


def files():
    out = [('schedules/games.csv', 'games.csv'), ('combine/combine.csv', 'combine.csv')]
    for s in seasons():
        out += [(f'rosters/roster_{s}.csv', f'roster_{s}.csv'),
                (f'depth_charts/depth_charts_{s}.csv', f'depth_charts_{s}.csv'),
                (f'stats_player/stats_player_reg_{s}.csv', f'stats_player_reg_{s}.csv'),
                (f'snap_counts/snap_counts_{s}.csv', f'snap_counts_{s}.csv')]
    return out


def fetch(offline=False):
    os.makedirs(CACHE, exist_ok=True)
    got = []
    for remote, local in files():
        path = os.path.join(CACHE, local)
        if offline:
            if os.path.exists(path): got.append(local)
            continue
        for attempt in range(3):
            try:
                with urllib.request.urlopen(BASE + remote, timeout=120) as r, open(path + '.part', 'wb') as f:
                    f.write(r.read())
                os.replace(path + '.part', path)
                got.append(local)
                break
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    print('not published yet, skipping:', remote)
                    break
                time.sleep(5 * (attempt + 1))
            except Exception as e:  # network hiccup
                print('retrying', remote, e)
                time.sleep(5 * (attempt + 1))
        else:
            sys.exit(f'could not download {remote}')
    print('have:', ', '.join(got))
    return got


if __name__ == '__main__':
    fetch(offline='--offline' in sys.argv)
