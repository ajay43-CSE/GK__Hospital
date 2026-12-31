# GK Hospital

GK Hospital is a responsive hospital website with a Flask-powered administration
area for managing departments, doctors, appointments, and enquiries.

## Run locally

See [admin-backend/README.md](admin-backend/README.md) for setup instructions,
administrator configuration, and how to start the local server.

## Project structure

- Public website pages and assets are in the project root.
- The Flask application, admin templates, API, and tests are in `admin-backend/`.
- Bundled doctor portraits and their credits are in `doctor-portraits/`.
- Local administrator configuration, uploaded files, and hospital records are
  excluded from Git; the app initializes its data file from the bundled catalog.

## Tests

From `admin-backend`, run `python -m unittest discover -v`.

## Deploy to Vercel

This is a Flask application, not a static-only export. In Vercel, set the
project's **Root Directory** to the repository root (`.`), use the `dev` branch
as the Production Branch until `main` is updated, and leave the Build Command
and Output Directory unset. The root `pyproject.toml`, `requirements.txt`, and
`wsgi.py` select the current Flask app; Vercel serves the public pages, admin
panel, APIs, and bundled portraits through that app.

The current app uses `admin-backend/data/hospital_data.json` for local
development. Vercel function filesystems are not durable, so production data
must be initialized in Supabase before deploying. Create a public Supabase
Storage bucket named `doctor-images` with a 5 MB file limit. Admin photo bytes
upload directly to Supabase with a short-lived signed URL, then the backend
verifies the uploaded image before saving its URL; this avoids Vercel's request
body limit. Set the environment variables below in Vercel for Production and
Preview, and keep the Supabase service-role key private:

- `DATABASE_URL` — Supabase Supavisor transaction-pooler connection string using SSL
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_SERVICE_ROLE_KEY` — server-side service-role key
- `SUPABASE_STORAGE_BUCKET` — `doctor-images` (or the bucket you created)
- `GK_ADMIN_USERNAME` — production administrator username
- `GK_ADMIN_PASSWORD_HASH` — Werkzeug password hash for the production password
- `GK_SECRET_KEY` — persistent, random Flask session key
- `GK_COOKIE_SECURE` — `true`

Install dependencies from the repository root and run
`python -m pip install -r requirements.txt`. Then run
`python migrate_to_supabase.py` from `admin-backend` with `DATABASE_URL`,
`SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` set in the local shell. The
script creates a local backup, refuses to overwrite existing production data,
imports the current JSON records, and transfers any locally uploaded doctor
photos. Verify the import before changing Vercel's Production Branch to `dev`
and promoting the deployment. Never commit local data, backups, or credentials.

The production URLs use the same Vercel domain: `/` for the public site and
`/admin/login` for the admin panel. Refreshing the HTML pages and admin routes
is handled by Flask; no SPA fallback or separate frontend build is needed.
