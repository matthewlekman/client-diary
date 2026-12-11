# Client Diary

A phone app (PWA) where clients log their day, plus a Google Apps Script that writes their entries into their tracker's **Daily log** tab when they press **Check in**.

```
pwa/           the phone app — static files, host anywhere (GitHub Pages)
apps-script/   Code.gs — paste into an Apps Script bound to an admin sheet
```

## How it works

- Every client gets a personal link: `https://you.github.io/client-diary/?t=TOKEN`.
- On opening, the app asks the script which fields to show. That depends on **Coaching intensity** on the tracker's Client tab: Steady, Balanced or All in. You can edit the mapping in `FIELDS_BY_INTENSITY` at the top of `Code.gs`, or override it for one client in the Clients tab.
- Entries save to the phone (IndexedDB) as the client types. They work offline.
- **Check in** sends every day that has changed since the last check-in, plus the week's notes. The script matches each entry to its row by the date in column B, and overwrites rather than appending. So checking in twice, or editing a day afterwards and checking in again, is safe.
- Only these columns are written: Weight, Steps, Trained, Bed time, Wake time, Energy, Hunger, Water, Cardio, Stress and Digestion, plus the week's Notes cell. Sleep (h) and the Cronometer macro columns are formulas, and the script never touches a cell that holds a formula. The Hevy and Cronometer export flow stays the same.

## Setup (about 20 minutes)

### 1. Host the app
1. Create a GitHub repo called `client-diary` and upload the contents of `pwa/`.
2. Go to Settings > Pages and set the source to `main` / root. Your URL will be `https://YOUR-USERNAME.github.io/client-diary/`.

### 2. Create the backend
1. Create a new Google Sheet called **Client Diary Admin**.
2. Go to Extensions > Apps Script, delete the starter code and paste in `apps-script/Code.gs`.
3. Set `APP_URL` at the top to your GitHub Pages URL, then save.
4. Reload the sheet. A **Client Diary** menu appears. Run **Set up Clients tab** and approve the permissions.
5. Add a row: `Cameron Franks` | his tracker URL. Run **Create links for new clients**. This fills in the token and the app link.
6. Go to Deploy > New deployment > Web app. Set **Execute as: Me** and **Who has access: Anyone**. Copy the web app URL.

### 3. Connect the two
1. Paste the web app URL into `pwa/config.js` and push it to GitHub.
2. Open Cameron's app link on your own phone to test it. Log a value, press Check in, and confirm it appears in his Daily log.

### 4. Give it to the client
Send them their app link. They need to open it and **Add to Home Screen from that page**, so the installed app keeps their personal link. On iPhone that means Safari > Share > Add to Home Screen.

## Day to day

- **New client:** add a row to the Clients tab, then run Create links.
- **Revoke a link:** untick Active.
- **Last check-in:** shown in the Clients tab.
- **Changing Code.gs:** go to Deploy > Manage deployments > Edit, then pick *New version*. The URL stays the same. If you create a new deployment instead, you get a new URL.
- **Changing the app:** push to GitHub and bump `VERSION` in `pwa/sw.js` so phones pick up the update. It arrives the next time the app is opened.

## Things to know

- **Notes:** the client's notes overwrite the week's Notes cell, so put your own annotations somewhere else.
- **Security:** the link is the only authentication. Anyone who has a client's link can log for them. That's fine for diary data, but don't add anything sensitive to what the script returns.
- **Data on the phone:** the app keeps 10 weeks of history and removes older weeks only once they've been synced. If a client deletes the app before checking in, that week is lost.
- **Tracker requirements:** the script expects the tracker template's structure. That means column headers on row 5 of Daily log, dates in column B, a Notes row 8 rows below each Monday, and `Client name` / `Start date` / `Coaching intensity` / `Weight logged in` labels on the Client tab. Bed and wake time options come from the `Bed times` / `Wake times` lists on the Calc tab.