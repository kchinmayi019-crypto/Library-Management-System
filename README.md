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
- Books and students CRUD, search, validation, uniqueness, and issue-history restrictions.
- Issue/return validation, inventory consistency, foreign keys, duplicate returns, and concurrent issue attempts.
- Fine date calculations, partial/full payments, balances, payment history, and idempotent payment retries including concurrent duplicates and conflicting key reuse.
- Dashboard aggregates, report rankings, monthly activity, and date-range validation.
- CORS/deployment configuration and frontend API URL wiring/contracts.

Each database integration test sets `LIBRARY_DB_PATH` to an isolated temporary SQLite database before loading the application, then closes and removes it. Tests must not use `backend/database/library.db`. The frontend checks are API/config contract tests; they do not launch a browser or simulate DOM interactions.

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