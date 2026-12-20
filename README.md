# Gift List

Family gift tracker for Caesar and Sarah: who we buy for, what we got them, by year and occasion.
Live at https://gifts.knackai.net.

- `app/app.py`: Quart API + static file server, SQLite at `$DB_PATH` (named volume `giftdata`).
- `app/static/`: plain HTML/CSS/JS, no build step.
- Login: one shared password (`APP_PASSWORD`), signed cookie for 180 days.
- Secret Santa lives on the By year page: one group per year (members, budget, who Caesar and Sarah drew, wish lists). A gift is either a direct gift or a Secret Santa gift, so people in the group can still get direct gifts.
- Backup: People tab > Export backup (JSON of every table).

## Run locally

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
DB_PATH=./gifts.db APP_PASSWORD=test SECRET_KEY=dev COOKIE_SECURE=false \
  .venv/bin/hypercorn app.app:app --bind 127.0.0.1:8000
```

## Deploy

Follows the workspace SaaS deploy contract: one service, no host ports, Traefik labels,
`/health` pings SQLite. Env vars are in `.env.example`; the CRM writes `.env` on every
deploy, so every key must exist on the deployment config.
