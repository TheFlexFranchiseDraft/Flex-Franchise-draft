# Flex Franchise Draft — putting the multiplayer version online

You need two free accounts: **Firebase** (runs sign-in and the live draft data) and **GitHub** (hosts the website). Everything below works from a phone browser, but a computer is easier for steps 5–6.

## 1. Create the Firebase project
1. Go to console.firebase.google.com and sign in with your Google account.
2. Tap **Create a project** (or **Add project**). Name it something like `flex-franchise-draft`.
3. Google Analytics is optional. You can turn it off. Tap **Create project**.

## 2. Turn on Google sign-in
1. In the left menu: **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Google** → switch **Enable** on → choose your support email → **Save**.

## 3. Create the database
1. **Build → Firestore Database → Create database**.
2. Pick a location close to your players (for the US, `nam5` is fine). You can't change it later.
3. Choose **Start in production mode** → **Create**.

## 4. Paste the security rules
1. In Firestore, open the **Rules** tab.
2. Delete everything there, paste the full contents of `firestore.rules`, and tap **Publish**.

## 5. Get your web app settings
1. Tap the gear icon → **Project settings**.
2. Under **Your apps**, tap the web icon `</>`. Give it a nickname, leave "Firebase Hosting" unchecked, tap **Register app**.
3. You'll see a block that starts with `const firebaseConfig = {`. Copy everything from `{` to the matching `}`.

## 6. Put the settings into the site
1. Open `index.html` in a text editor (or on GitHub, open the file and tap the pencil icon).
2. Near the top, find this line:
   `window.FFD_FIREBASE_CONFIG = null;`
3. Replace `null` with what you copied, so it looks like:
   `window.FFD_FIREBASE_CONFIG = { apiKey: "...", authDomain: "...", projectId: "...", storageBucket: "...", messagingSenderId: "...", appId: "..." };`
4. Save / commit.

The `apiKey` is not a password. Firebase web keys are meant to be in the page. Your data is protected by the rules from step 4.

## 7. Host it on GitHub Pages
1. At github.com, create a free account and a new **public** repository (for example `flex-franchise-draft`).
2. **Add file → Upload files** → upload `index.html` → **Commit**.
3. **Settings → Pages** → Source: **Deploy from a branch** → Branch: `main`, folder `/ (root)` → **Save**.
4. After a minute or two the site is live at `https://YOUR-USERNAME.github.io/flex-franchise-draft/`.

## 8. Allow sign-in from your site
1. Back in Firebase: **Authentication → Settings → Authorized domains → Add domain**.
2. Add `YOUR-USERNAME.github.io` (no `https://`, no path).

## 9. Play
Open your site, sign in with Google, tap **Create league**, then **Share link** to invite people. Everyone who opens the link signs in with Google and picks a franchise name. When everyone's in, tap **Start draft**.

---

## Free-plan limits worth knowing
- The free Firebase plan allows about 50,000 database reads per day (reset at midnight Pacific). Every pick sends one read to every manager who has the league open.
- Standard (36-round) leagues are fine at any size: 32 managers × 1,152 picks ≈ 37,000 reads.
- A Full Franchise draft (56 rounds) with 32 managers drafted in one day is ≈ 57,000 reads and can hit the limit. Keep big leagues to slow drafts spread over several days, or upgrade later.

## What protects the game (and what doesn't yet)
The rules stop people from reading leagues they aren't in, joining without the invite, picking out of turn, taking an already-drafted player, voting twice, voting for themselves, and reading ballots before voting closes.

The app itself checks roster legality and trade legality, but a technically skilled manager could bypass the app and write an illegal roster or lopsided trade directly. That's acceptable among friends. **Before opening the game to the public**, the draft and trade checks should move to server code (Firebase Cloud Functions), which requires the pay-as-you-go Blaze plan (it has a free usage tier, but needs a card on file).

## Demo mode
If the config is left as `null`, the site runs in demo mode: leagues live only on that device. Open several tabs, sign in with different names, and you can play every manager yourself. Adding `?demo=1` to the address forces demo mode even after you set up Firebase.
