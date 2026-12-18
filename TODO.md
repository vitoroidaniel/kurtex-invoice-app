# OILLOG — architecture notes

## Auth model (updated)

OILLOG no longer manages its own user whitelist. It shares the **same
Telegram login + user database** as the Kurtex Alert Bot:

- `storage/user_store.py` here is a copy of the alert bot's own
  `storage/user_store.py`. Both apps read/write the same `users.json`,
  identified by numeric Telegram ID, with a `role` of `developer`,
  `super_admin`, or `agent`.
- **User management happens only in the alert bot**, via its existing
  Telegram commands: `/adduser <id> <name> <role>`, `/removeuser <id>`,
  `/editrole <id> <role>`, `/listusers`. OILLOG has no whitelist commands
  of its own anymore — nothing to configure here for that.
- Login uses Telegram's **redirect flow** (`data-auth-url`), matching the
  alert bot's own dashboard — not the old popup (`data-onauth`) flow. This
  also sidesteps the popup issue you were hitting.
- `role` decides access: `developer` and `super_admin` can use `/admin`;
  any registered user (including plain `agent`) can use the mobile app `/`.
  Not-yet-registered Telegram accounts get a clear on-screen error instead
  of a silent failure.

### This only works if both apps share the same data volume

`storage/user_store.py` reads `DATA_DIR` (defaults to `/app/data`) to find
`users.json`. For OILLOG to see the *same* users as the bot, this app's
`DATA_DIR` must point at the **same physical volume** the alert bot uses.
On Railway that means either:

- Deploy OILLOG as a second process in the **same Railway service** as the
  bot (simplest — one volume, shared automatically), or
- Attach the **same volume** to both services if your Railway plan/project
  supports mounting one volume across services.

If they end up on two independent, unshared volumes, logins will fail with
"not whitelisted" even for people the bot already knows about — because
this app will be reading an empty/different `users.json`.

OILLOG's *own* data (entries.json, units.json, settings.json) still uses
`OILLOG_DATA_DIR` — that can be the same volume or a different one, it's
unrelated to the user/auth store.

## Env vars

| Variable | Used by | Notes |
|---|---|---|
| `BOT_TOKEN` | both | must be the same bot as the alert bot uses |
| `DATA_DIR` | `storage/user_store.py` | must resolve to the same volume as the alert bot |
| `OILLOG_DATA_DIR` | server.py | OILLOG's own entries/units/settings storage |
| `OILLOG_SECRET` | server.py | Flask session signing key, any random string |
| `BACKUP_DIR` | backup.py | Where backup snapshots are stored (default: `<OILLOG_DATA_DIR>/backups`) |
| `MAX_BACKUPS` | backup.py | How many snapshots to keep (default: 30) |
| `BACKUP_INTERVAL_SECONDS` | backup.py | Auto-backup interval in seconds (default: 3600 = 1 hour) |
| `AUTO_BACKUP` | backup.py | Set to `0` to disable automatic background backups |
| `BACKUP_OFFLOAD_ENABLED` | backup.py | Set to `1` to enable copying backups to off-volume storage |
| `BACKUP_OFFLOAD_BUCKET` | backup.py | Target bucket name (required when offload is enabled) |
| `BACKUP_OFFLOAD_ENDPOINT` | backup.py | S3-compatible endpoint (R2: `https://<account>.r2.cloudflarestorage.com`, MinIO, etc.) |
| `BACKUP_OFFLOAD_ACCESS_KEY` | backup.py | Access key for offload storage |
| `BACKUP_OFFLOAD_SECRET_KEY` | backup.py | Secret key for offload storage |
| `BACKUP_OFFLOAD_REGION` | backup.py | Region (default: us-east-1) |
| `BACKUP_OFFLOAD_AUTO` | backup.py | Set to `0` to disable automatic offload after each backup |

`BOT_USERNAME`, `ADMIN_CHAT_IDS`, `TELEGRAM_WEBHOOK_SECRET` are no longer
used by this app (the bot owns the Telegram webhook and command handling).

## Deployment notes

1. The Telegram Login Widget in `static/pages/admin-login.html` references
   the shared bot's username directly (`data-telegram-login="…"`) — update
   that value if the bot's username ever changes.
2. In @BotFather, set the domain for the bot (`/setdomain`) to the domain
   this app is served from — required for the Telegram Login Widget to work
   at all, independent of the code.
3. `oillog-server.py` (the older/legacy server variant, which contained a
   hardcoded bot token) has been removed from the project. `server.py` is
   what Railway runs. If the old token was ever exposed, revoke it in
   @BotFather (`/token`).
4. The old `/web` page (a duplicate PC app with its own third login) was
   retired: `/web` now redirects to `/`. The app at `/` serves both mobile
   and PC.
5. The frontend was split into `static/pages`, `static/css`, `static/js`
   and `static/icons`; the service worker cache is `oillog-v4`.

## Backups

All OILLOG state lives as JSON files on the Railway volume
(`entries.json`, `units.json`, `activity.json`, `settings.json`,
`users_auth.json`, plus the shared `users.json` auth store). There is no
database, so backups are file snapshots.

`backup.py` (pure stdlib) handles this automatically:

- **Automatic backups** run in a background daemon thread every
  `BACKUP_INTERVAL_SECONDS` (default 1 hour) and write timestamped zip
  snapshots to `BACKUP_DIR` (default `<OILLOG_DATA_DIR>/backups`). Only the
  most recent `MAX_BACKUPS` (default 30) are kept; older ones are rotated out.
- Set `AUTO_BACKUP=0` to disable the automatic background backups.

**Admin API** (all require admin role):

- `POST /api/backup` — trigger an on-demand backup. Body: `{ "label": "..." }`.
- `GET /api/backups` — list all stored snapshots (newest first).
- `POST /api/backup/offload` — copy the latest local backup to off-volume
  storage (S3 / Cloudflare R2 / MinIO / any S3-compatible endpoint).
- `POST /api/backup/restore/<name>` — restore data files from a snapshot
  (destructive — overwrites the matching JSON files).

Backups are stored on the same Railway volume as the data, so a volume loss
would still destroy them. Enable off-volume offload for disaster recovery:

  BACKUP_OFFLOAD_ENABLED=1
  BACKUP_OFFLOAD_BUCKET=my-oillog-backups
  BACKUP_OFFLOAD_ENDPOINT=https://<account>.r2.cloudflarestorage.com  # optional, for R2/MinIO
  BACKUP_OFFLOAD_ACCESS_KEY=...
  BACKUP_OFFLOAD_SECRET_KEY=...

With `BACKUP_OFFLOAD_AUTO=1` (the default), every automatic and on-demand
backup is copied to the bucket right after it's created. You can also trigger
an offload on demand with `POST /api/backup/offload`.

Restore still works from local snapshots in `backups/`; to recover from an
offloaded backup, download it from the bucket into the `backups/` directory
and use the restore endpoint.
