# Macro Log

My recomp macro tracker as a phone app: log meals, weigh-ins and targets. It's the Gemini build (black, white, red and gray), made installable and synced.

Open **https://ey3three.github.io/macros/** and add it to the home screen (iPhone: Share → Add to Home Screen; Android: Install app).

## Where my data lives

1. **On the device** first, so it works offline.
2. **In a private gist** (`macros.json`) once a GitHub token is saved under Targets → Sync. Phone and laptop see the same log: the newest change to an entry, food or weigh-in wins, and deletions stick.
3. **In Notion, every hour.** The **Sync Macro Log with Notion** action writes to the Nutrition Dashboard: foods I add or use go to **Food Database** (and my Notion foods fill the app's autofill), weigh-ins go both ways with **Body Metrics**, and every meal entry becomes a **Daily Food Log** row (Date, Food, Servings). Rows added in Notion show up in the app under Snacks. Deleting an entry in the app moves its row to Notion Trash.

## One-time setup

1. **Settings → Pages → Source → GitHub Actions**, then run **Test and deploy to GitHub Pages**.
2. Repository secrets (**Settings → Secrets and variables → Actions**): `GIST_TOKEN` (gist-only GitHub token) and `NOTION_TOKEN` (a Notion connection's API token).
3. In Notion, open the Nutrition Dashboard, then **••• → Connections**, and add that connection.
4. In the app: Targets → Sync → paste the GitHub token (or use the one saved on the device).

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Tests the merge rules |
| `NOTION_TOKEN=… GIST_TOKEN=… node scripts/notion-sync.mjs --dry-run` | Shows what the Notion sync would change |
