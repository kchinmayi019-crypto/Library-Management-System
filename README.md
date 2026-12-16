# Library Management System

## Project Description

This project manages library operations.

### Features
- Add books
- Manage students
- Issue and return books

## Backend tests

From the `backend` directory, run `npm test` to execute the complete Node.js test suite.

The suite uses Node's built-in `node:test` runner and covers:

- Admin login, JWT verification/expiry, protected routes, and login rate limiting.
- Admin-provisioned student login, role separation, self-scoped profile/loan/fine data, and additive authentication migration.
- Student available-book catalogue, self-scoped requests, duplicate/race protection, and admin approval/rejection workflow.
- Books and students CRUD, search, validation, uniqueness, and issue-history restrictions.
- Issue/return validation, inventory consistency, foreign keys, duplicate returns, and concurrent issue attempts.
- Fine date calculations, partial/full payments, balances, payment history, and idempotent payment retries including concurrent duplicates and conflicting key reuse.
- Dashboard aggregates, report rankings, monthly activity, and date-range validation.
- CORS/deployment configuration and frontend API URL wiring/contracts.

Each database integration test sets `LIBRARY_DB_PATH` to an isolated temporary SQLite database before loading the application, then closes and removes it. Tests must not use `backend/database/library.db`. Frontend checks validate API/page contracts; they do not launch a browser or simulate DOM interactions.

## Local development

1. Keep `backend/.env` local and untracked. Set `JWT_SECRET` to a strong random value.
2. From `backend`, run `npm install` and `npm run configure:frontend`.
3. Start the API with `node server.js` and serve `frontend` with a static development server. The frontend API URL defaults to the local API at `http://localhost:5000/api`.
4. The development CORS allowlist includes `http://localhost:5501` and `http://127.0.0.1:5501`. If your frontend uses another origin, set `CORS_ORIGINS` in `backend/.env` to the exact comma-separated origins.

`npm run configure:frontend` writes `frontend/runtime-config.js`. This generated file contains only the public API base URL and is ignored by Git. Run the command again whenever the API URL changes.

## Production deployment

Configure these environment variables in the deployment environment; do not commit `.env` files or secrets:

- `NODE_ENV=production`
- `JWT_SECRET` with a strong, unique secret
- `PORT` for the backend listener
- `FRONTEND_API_BASE_URL` as the HTTPS API base URL ending in `/api`
- `CORS_ORIGINS` as a comma-separated list of exact HTTPS frontend origins, without paths or trailing slashes
- `TRUST_PROXY_HOPS` as the number of trusted reverse-proxy hops (for example, `1` for one proxy)

Run `npm run configure:frontend` with the production environment variables during frontend deployment so the generated runtime configuration points to the HTTPS API. The URL is public configuration; never put credentials or secrets in this file.

Terminate TLS at a trusted reverse proxy, configure it to redirect HTTP to HTTPS and set `X-Forwarded-Proto` and `X-Forwarded-For`, and restrict network access so clients cannot bypass the proxy. The backend trusts only the configured proxy-hop count and rejects non-HTTPS requests in production. Do not place TLS certificates or private keys in the application repository.

Authentication uses JWT Bearer headers rather than cookies, so cross-origin requests do not enable credentialed cookies. The CORS policy permits only the configured origins, required API methods, and `Authorization`, `Content-Type`, and payment `Idempotency-Key` headers.

Administrator JWTs include an explicit `admin` role claim. Existing administrator tokens without a role claim remain valid for administrator routes until their one-hour expiry; tokens with a different role are denied.

Students do not self-register. An administrator creates the student record, then provisions or resets that student's password with `PUT /api/students/:id/account`. Students sign in at `POST /api/auth/student-login`; their explicit `student`-role JWT can access only `GET /api/student/me`, which returns their own profile, issue history, fines, and payments. Student tokens are rejected by administrator routes.

The login page provides separate administrator and student sign-in options. Students use the separate `frontend/student-dashboard.html` portal; it loads only their authenticated `/api/student/me` data and does not load administrator dashboard code. Administrators set a temporary password from the Students page; the UI confirms success without displaying or reading the successful response body.

Students can search available books by title, author, or category in their dashboard. `GET /api/student/catalog` returns only books with available copies. A student submits `POST /api/student/requests` with `{ "book_id": 123 }`; the server derives the student ID from the student JWT. Students see only their own request history at `GET /api/student/requests`. Admins review all requests at `GET /api/book-requests` and process pending items with `PUT /api/book-requests/:id` and `{ "status": "Approved" }` or `{ "status": "Rejected" }`. Approval does not issue or reserve a copy; staff must still use Issue Books. Approval checks current availability, and a request that has already been processed cannot be processed again.

## Database backup, restore, and migrations

The SQLite file defaults to `backend/database/library.db`; set `LIBRARY_DB_PATH` in `backend/.env` to select another file. Startup applies ordered, transactional schema migrations tracked by SQLite `PRAGMA user_version`, currently through schema version 4. Existing unversioned databases are adopted by an additive baseline migration. Before applying a migration to an existing database, the application creates and validates a pre-migration backup. Startup stops if the backup or migration fails.

Backups are stored outside the repository by default:

- Windows: `%USERPROFILE%\.library-management-system\backups`
- macOS/Linux: `~/.library-management-system/backups`

Set `LIBRARY_BACKUP_DIR` to use another directory outside the project. The scripts use SQLite's backup API, validate backup integrity and foreign keys, and refuse to overwrite an existing backup. Restore validates the version-specific schema, including required tables, columns, indexes, foreign keys, and inventory triggers for the current schema.

The server and database maintenance commands use an exclusive lock directory beside the configured database. The owner metadata is prepared in a private staging directory and published atomically; the server holds the lock for its lifetime. Stop the server before running backup, migration, admin setup, or restore commands; a command refuses to open the database if another application process holds the lock. The lock is also released on graceful server shutdown.

From `backend`, run:

```text
npm run db:migrate
npm run db:backup
npm run db:backup -- --directory "D:\LibraryBackups"
```

To restore, provide the full path to a validated backup and the explicit confirmation flag. The lock enforces that the API server is stopped:

```text
npm run db:restore -- "C:\Users\<you>\.library-management-system\backups\library-manual-....db" --confirm
```

Restore refuses missing confirmation, a backup inside the repository, an invalid/incompatible database, an absent live database, or a held maintenance lock. It validates the source and staged replacement before creating an external pre-restore safety backup and replacing the database. If installation fails, it rolls back the file swap. Supported legacy schema version 0 backups remain eligible for restore and are migrated at the next startup; unknown/future schema versions are rejected.

If a process crashes without releasing the lock, the next command fails closed and reports the recorded PID and role. First verify that the process is no longer running, then manually remove the `.maintenance.lock` directory beside the configured database. Do not remove a lock merely because its recorded PID appears stale; PIDs can be reused. Lock coordination applies to this application's entry points on a local filesystem; unrelated SQLite clients and network filesystems are not coordinated.

Do not commit database files or backups. The default and configurable backup directories are outside the repository; the tracked test suite uses isolated temporary database and backup directories.