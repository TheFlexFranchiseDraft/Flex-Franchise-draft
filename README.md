# Flex Franchise Draft

An NFL franchise-building draft game: draft players, coaches and a general manager in a snake draft against friends or the computer.

Live site: https://theflexfranchisedraft.github.io/Flex-Franchise-draft/

## How the site is put together
- `index.html` is the whole website (built automatically; don't edit it by hand).
- `src/` holds the game's code and page layout. `template.html` contains the Firebase settings.
- `data/personnel.json` is the current player and staff pool with interim rankings.
- `tools/` rebuilds the data:
  - `staff.json`: each team's offensive coordinator, defensive coordinator and general manager. **Edit this when teams make changes.** Head coaches update automatically from game results.
  - `coaching_candidates.csv`: former NFL coaches and the roles they qualify for.
- `firestore.rules`: database security rules. Paste into Firebase → Firestore → Rules after any change.

## Weekly update
Every Tuesday morning, GitHub Actions downloads new data from nflverse, rebuilds the player pool, staff and rankings, checks the results, and republishes the site. If a check fails (for example, far fewer players than last week), nothing is published and the old site stays up.

Leagues lock their player data when their draft starts, so weekly updates never change a draft in progress.

Run it any time: **Actions → Update data and publish site → Run workflow**.

## Data
Player data from [nflverse](https://github.com/nflverse/nflverse-data) (CC BY 4.0). Not affiliated with or endorsed by the NFL or NFLPA.
