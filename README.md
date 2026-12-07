# heavenly-restriction
A self-hosted workout tracker for training hard within injury limits. FastAPI + PWA, offline logging, passkey login, private by design.

**Status:** early build. Program import, today's session, set logging (add or remove sets for today, Skip, swap in any library exercise, add an exercise or do another program day for today only, cardio logged as done, automatic workout timing, and a rest timer you set to off, after every set or after each exercise), an optional travel routine with its own interval timer (kept out of gym records), offline logging with a Saved / Not saved status that clears only once the server has every change, the library, exercise cards (delete a set from history, with Undo), progress (a Lift tab listing every lift by body region, with a one-line summary of PRs and trends) and passkey sign-in work on real data; program editing and media upload are not built yet.

<table>
  <tr>
    <td align="center" width="33%"><a href="docs/screenshots/today-plum-dark.webp"><img src="docs/screenshots/today-plum-dark.webp" width="240" alt="Today's workout in the Dark theme with the Plum accent: the Travel switch, one exercise done, one in progress, Continue and Finish workout buttons"></a><br><b>Today's workout</b><br><sub>Dark theme, Plum (Toji) accent</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/today-swaps.webp"><img src="docs/screenshots/today-swaps.webp" width="240" alt="Today's list with a swapped exercise, Band Face Pull, Hammer Curl and a gear-based alternative"></a><br><b>Swaps and gear</b><br><sub>Swapped exercises and the next ones</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/swap-sheet.webp"><img src="docs/screenshots/swap-sheet.webp" width="240" alt="Swap sheet for Seated Cable Row, opened from its page in the exercise pager, listing substitutions and same-muscle options with last weights, then All exercises with a search field and body regions"></a><br><b>Swap an exercise</b><br><sub>Your substitutions, then same muscle</sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><a href="docs/screenshots/today-blue-light.webp"><img src="docs/screenshots/today-blue-light.webp" width="240" alt="Today's workout in the Light theme with the Blue accent"></a><br><b>Light theme</b><br><sub>Blue (Six Eyes) accent</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/today-alternatives.webp"><img src="docs/screenshots/today-alternatives.webp" width="240" alt="Today's list in the Light theme: a swap note, an alternative shown because the Hip Halo wasn't brought, the Add exercise button, and the cardio row with its minutes, incline and speed"></a><br><b>Alternatives</b><br><sub>Shown when gear wasn't brought</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/library.webp"><img src="docs/screenshots/library.webp" width="240" alt="Exercise library with search, filters and the Back region expanded to Lats, with grade badges"></a><br><b>Exercise library</b><br><sub>By body region and muscle</sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><a href="docs/screenshots/progress.webp"><img src="docs/screenshots/progress.webp" width="240" alt="Progress: 5 of 5 sessions this week, 150 of 345 cardio minutes, sets per muscle group this week right under them, and the top of the December calendar"></a><br><b>Progress</b><br><sub>This week: sessions, cardio, sets per muscle</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/progress-chart.webp"><img src="docs/screenshots/progress-chart.webp" width="240" alt="Bodyweight chart for October: the latest weight, 194 lb, as the headline, down 2.4 lb from first to last, a dashed goal line at 185, then recent personal records"></a><br><b>Bodyweight and records</b><br><sub>Latest value, goal line, recent PRs</sub></td>
    <td align="center" width="33%"><a href="docs/screenshots/progress-calendar.webp"><img src="docs/screenshots/progress-calendar.webp" width="240" alt="December calendar with done, cardio and partial days and the legend, then the Weight, Waist, Lift and Cardio tabs"></a><br><b>Calendar</b><br><sub>Done, cardio, partial; then the tabs</sub></td>
  </tr>
</table>

Click any screenshot to see it full size. The screenshots use the app's demo mode: a made-up program and history, never real data. `npm --prefix frontend run screenshots` makes all nine in headless Edge or Chrome at the phone's size (360 × 780, saved 720 px wide as WebP).

## How it's built
- **Design:** the screens and the design system (`design-system/`, `docs/DESIGN.md`) were designed in claude.ai.
- **Code:** written with Claude Code.
- **App icon:** generated with an AI image tool and refined by hand.
- **Scope, decisions and review:** mine. I set the scope, made or reviewed the decisions, and checked the changes before they went in.
- **Stack:** Python 3.12, FastAPI, SQLAlchemy 2 + Alembic on SQLite; a Svelte 5 PWA with Dexie (IndexedDB) so a set logs with no signal and syncs later. One origin, no third-party services.
- **Security:** threat model and decisions, done and planned, in [docs/SECURITY.md](docs/SECURITY.md).
- **Changes:** release notes for each version in [CHANGELOG.md](CHANGELOG.md).
- **Privacy:** the real program and logs never enter the repo. The program is imported from a spreadsheet kept outside it, demo data is made up, and a local pre-commit hook blocks any staged line that contains a string from a private, gitignored list.

## Run it (Windows, PowerShell)
On a Windows workstation the app runs natively, as below; on the NAS it runs in Docker (see [Docker](#docker)). Requires Python 3.12 and Node.js 20 or later.

One-time setup, from the repo root:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\pip install -r backend\requirements-dev.txt
.\.venv\Scripts\pre-commit install
npm --prefix frontend install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `.env`: set `DATABASE_URL` (for example `sqlite:///C:/path/to/heavenly-restriction/data/hr.db`) and `PROGRAM_XLSX_PATH` (the spreadsheet, kept outside the repo). Then create the database and import the program; run the import again whenever the spreadsheet changes:

```powershell
.\.venv\Scripts\alembic -c backend\alembic.ini upgrade head
$env:PYTHONPATH = "backend"
.\.venv\Scripts\python -m app.importer
```

The app ships with one optional travel routine (a 30-minute hotel-room workout), off until you turn it on in Settings › Away from home. It is the author's own, with their injury notes left in: an example, not medical advice. To use yours instead, import its workbook by path (kept outside the repo):

```powershell
.\.venv\Scripts\python -m app.importer "C:\path\outside\the\repo\Travel_Routine.xlsx"
```

Re-running updates the same program version. Anything the importer cannot map cleanly is listed in `internal_docs\import-obstacles.md` (local only) instead of being guessed.

Build the app and serve it, API and PWA from one origin, at http://127.0.0.1:8000:

```powershell
npm --prefix frontend run build
$env:PYTHONPATH = "backend"
.\.venv\Scripts\python -m app
```

The server answers on loopback only, so real data is never on the LAN: `python -m app` binds 127.0.0.1 and refuses any other address, and requests whose socket peer is not loopback get 403.

Open **http://localhost:8000** (not 127.0.0.1: passkeys are tied to the hostname). Everything except sign-in needs a session. On the first start the server console prints a one-time setup code; enter it on the sign-in screen to create your first passkey, then sign in with it.

To reach it from the phone, publish it to your tailnet over HTTPS as the Tailscale Service `svc:hr` and open `https://hr.<tailnet>.ts.net`; the policy, commands and checks are in [docs/TAILSCALE.md](docs/TAILSCALE.md).

To keep it running without a terminal (Windows), install it as a Task Scheduler task. It runs at logon with no console window (a small supervisor under `pythonw.exe`), starts the server again after every exit, and logs each start and exit, with the reason, to `%LOCALAPPDATA%\HeavenlyRestriction\logs\server.log`:

```powershell
.\scripts\windows\server.ps1 install    # register the logon task and start it now
.\scripts\windows\server.ps1 status     # task, supervisor, server, health, last exit in words, log tail
.\scripts\windows\server.ps1 stop       # stop it and keep it stopped, also across logons
.\scripts\windows\server.ps1 start      # start it again
.\scripts\windows\server.ps1 uninstall
.\scripts\windows\server.ps1 deploy     # build frontend\dist from HEAD and restart; refused unless HEAD is clean and pushed
.\scripts\windows\server.ps1 doctor     # check everything the phone depends on: PASS/FAIL with the fix for each
.\scripts\windows\server.ps1 backup     # back up the database off this machine (HR_BACKUP_DIR), safe while it runs
.\scripts\windows\server.ps1 migrate    # back up, then migrate the database with the server stopped
.\scripts\windows\server.ps1 trim-log   # remove log lines with full API paths (restarts the server briefly)
```

**If the phone says it can't reach the server, run `doctor` first.** It checks, in plain words: the task (installed, enabled, running, starts at logon), the supervisor, the server on 127.0.0.1:8000 only, `/api/health` on this PC and over `https://hr.<tailnet>.ts.net`, Tailscale connected and the `svc:hr` serve config (approved host, no Funnel), that the live build is a clean commit on origin/main with no newer app changes, the database, its schema, and the newest off-machine backup (at most 36 hours old, integrity checked), that no workout arrived with its sets only, free disk space, that the server log holds no full API paths (no workout dates or ids), that no other account on the PC can open the Desktop, the repo, `.env` or the database, and leftover test browsers. It also shows the system drive's encryption state as INFO (not encrypting this home desktop is an accepted risk; see [docs/SECURITY.md](docs/SECURITY.md)). Each FAIL line is followed by the command that fixes it; the exit code is 1 if anything failed. When the tailnet check fails, doctor tests the layers in turn (route to the service address, DNS through Tailscale's resolver, TCP 443) and names the one that fails. It also warns when ProtonVPN is connected: it blocks this PC from the tailnet; see [docs/TAILSCALE.md](docs/TAILSCALE.md#vpns-on-the-host).

The live server only runs a build of a clean, pushed commit (Settings › About shows it as `build <commit>`). `deploy` refuses anything else, and `npm run build` refuses to write `frontend\dist` from a tree with uncommitted changes. Tests and screenshots build into `frontend\dist-test`. `deploy` backs up the database first and stops if that fails; it does not migrate. To migrate, run `server.ps1 migrate`, which backs up first too.

**Updating to a new version:** `git pull`, then `server.ps1 deploy`, then `server.ps1 doctor`. If doctor says the database schema is behind (the changelog entry says "Needs a database migration" too), run `server.ps1 migrate` and doctor again. The phone shows "Update available · Reload"; tap it, or it switches the next time the app opens.

**Backups leave this machine.** Set `HR_BACKUP_DIR` in `.env` to a folder that a sync client copies to the cloud (or, later, a NAS share); see `.env.example`. A synced folder only leaves the machine while its sync app runs: when the folder is in Proton Drive, `doctor` warns if the Proton Drive app is not running (turn on its "Launch at startup" setting). The supervisor backs up once a day (it checks hourly), and `backup`, `deploy` and `migrate` back up on demand. Each backup is a consistent snapshot made with SQLite's online backup while the server runs, integrity-checked before it is copied into the folder, and renamed into place only when complete. Retention: the newest backup of each of the last 14 days and of each of the last 8 weeks; the newest is never deleted. To check a restore without touching the live database: `.\.venv\Scripts\python scripts\windows\backup_db.py restore-test` (restores the newest into a scratch copy, compares row counts with the live database, deletes the copy).

The `tailscale serve` config for `svc:hr` is saved by the Tailscale service itself and survives restarts; check it with `tailscale serve status`. The server needs no network and starts at once; the supervisor then waits for the tailnet, retries `/api/health` over `https://hr.<tailnet>.ts.net` every 15 seconds until it answers (then every minute), and logs each change and the reason to `%LOCALAPPDATA%\HeavenlyRestriction\logs	ailnet.log`. `status` shows the latest result.

Frontend with live reload while developing, at http://127.0.0.1:5173 (it proxies `/api` to the server above):

```powershell
npm --prefix frontend run dev
```

`--host` is refused, because it would put the proxied real data on the LAN. To look at the UI from another device, use demo data with no API at all:

```powershell
npm --prefix frontend run dev:lan-demo
```

## Docker
On the NAS the app runs from `deploy/nas/` with a short `hr` command. See [docs/NAS.md](docs/NAS.md).

The `compose.yaml` at the repo root is the generic version. Requires Docker with Compose v2. The container runs as an unprivileged user on its own network, with a read-only filesystem except the `hr-data` volume (the SQLite database). The spreadsheet is mounted read-only from outside the repo; set `PROGRAM_XLSX_HOST_PATH` in `.env` first (see `.env.example`).

```powershell
docker compose up -d --build
docker compose exec app python -m app.importer
```

The app listens on `127.0.0.1:8000` only; publish it with `tailscale serve` as above. The importer's obstacles report goes to the volume at `/app/data/import-obstacles.md`.

## Checks before committing

```powershell
.\.venv\Scripts\pre-commit run --all-files
.\.venv\Scripts\python -m pytest
npm --prefix frontend test
npm --prefix frontend run test:e2e    # optional: end-to-end, headless Edge or Chrome, demo data
.\.venv\Scripts\pip-audit             # the packages actually installed here (CI audits a fresh install)
```

Every browser the tests, screenshots and icons use is headless and closed even when a run fails; `npm --prefix frontend run browsers:check` lists any left behind and `browsers:clean` ends them.

The pre-commit hooks include the private-strings leak guard. It reads `internal_docs\private-strings.txt` (one string per line, gitignored) and is skipped with a note when that file does not exist.

## Credits
Design and development by Carl Lochstampfor ([CLochstampfor60](https://github.com/CLochstampfor60)).

Built with help from Claude by Anthropic.

Copyright (c) 2026 Carl Lochstampfor (CLochstampfor60). Released under the MIT License; see [LICENSE](LICENSE).
