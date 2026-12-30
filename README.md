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
