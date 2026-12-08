# Running on a NAS

The app runs in one Docker container on the NAS (written for Unraid), published to the tailnet as
the Tailscale Service `svc:hr` by Tailscale on the host. `deploy/nas/hr.sh`, installed as
`/boot/config/hr/hr`, does the rest from the web terminal.

| What | Where |
|---|---|
| Database | `/mnt/cache/hr/data/hr.db` (dataset `cache/hr`) |
| App settings | `/mnt/cache/hr/config/app.env`: `WEBAUTHN_RP_ID`, `APP_ORIGINS` (local only) |
| Git checkout the image is built from | `/mnt/cache/hr/src` |
| Script, compose file, compose binary, deployed build | `/boot/config/hr/` |
| Backups | `/mnt/tank/hr-backups` |

The container runs as uid 10001 with no capabilities and a read-only root filesystem, on its own
network, mounts only the database folder, and listens on `127.0.0.1:8000` only.

## Commands

```
hr status            container, deployed and live build, health, newest backup
hr deploy vX.Y.Z     build and run a release tag (a branch on origin also works)
hr start | stop      start or stop the container (stop stays stopped across reboots)
hr backup [reason]   checked copy of the database into the backup folder
```

`hr deploy` checks out the ref from origin into a clean tree (a published tag that moved is
refused), backs up the database first, builds the image with the commit stamped in
(Settings > About shows it), restarts the container (migrations run at start) and checks that
the server reports the new build.

Backups use SQLite's online backup and pass `PRAGMA integrity_check` before they are kept. The
newest backup of each of the last 14 days and of each of the last 8 weeks is kept. A daily cron
entry runs `hr backup daily`.

## Copies off the NAS

The backup folder is an SMB share, private, with one read-only user (LAN only). Backups are
readable by group `users`, so that user can copy them. On the Windows workstation:

```powershell
.\scripts\windows\server.ps1 install-pull   # hourly task, no window, no admin
.\scripts\windows\server.ps1 pull-nas       # run it once now
```

It copies only new files into `HR_BACKUP_DIR` (a folder a sync client copies off the machine),
never deletes anything on the NAS, then applies the same retention and checks the newest copy's
integrity. A failure is logged to `%LOCALAPPDATA%\HeavenlyRestriction\logs\nas-pull.log` and
shown as a Windows notification; `server.ps1 doctor` fails once the newest copy is over 36 hours
old. Set `HR_NAS_BACKUP_SHARE` in `.env` and save the share user's password with `cmdkey`.

## Serving

```
tailscale serve --service=svc:hr --https=443 127.0.0.1:8000
```

The NAS must be tagged `tag:hr-host` (see [TAILSCALE.md](TAILSCALE.md)). Only one host may
serve `svc:hr` at a time: run `tailscale serve clear svc:hr` on the old host first. The hostname
stays the same, so passkeys and sessions keep working.
