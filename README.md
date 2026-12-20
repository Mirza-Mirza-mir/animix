# ANIMIX — PWA + backend

ANIMIX is a progressive web app for vertical AI series (9:16), horizontal animated series (16:9), feature films and short films.

## Frontend
- Responsive mobile and desktop application.
- Home sections: continue watching, news, popular, top by likes, coming soon.
- Unified catalog with format filters, search, genre/status/age filters and progressive loading.
- Project pages, season and episode lists, adaptive vertical/horizontal player slot.
- Local favorites and viewing history on the current device.
- PWA manifest, service worker and installable app icon.

The app uses local sample projects as a preview. Once the backend is deployed and published records exist in PostgreSQL, the app reads the live catalog and project pages from the API.

## Backend
Node.js / Express API intended for Timeweb Cloud App Platform. PostgreSQL stores metadata, seasons, episodes, news, administrator accounts and server sessions. The backend serves the PWA and admin panel on the same origin.

### Public API
- GET /api/health
- GET /api/public/catalog
- GET /api/public/projects/:slug
- GET /api/public/news

### Admin API
- GET /api/csrf
- POST /api/admin/login
- POST /api/admin/logout
- GET /api/admin/me
- GET /api/admin/projects
- POST /api/admin/projects
- PATCH /api/admin/projects/:id
- POST /api/admin/projects/:id/seasons
- POST /api/admin/seasons/:id/episodes
- PATCH /api/admin/episodes/:id
- POST /api/admin/news

Admin write routes require a logged-in administrator and session-bound CSRF token. Sessions are stored in PostgreSQL. Login attempts are rate-limited. Video URL input currently accepts HTTPS Kinescope embed URLs only.

## Admin panel
After deployment, open /admin.html. It allows the administrator to create project drafts, add seasons and episodes, attach Kinescope embed links, publish/unpublish projects and episodes, archive projects and add news.

## Database
Schema is in schema.sql and is applied at startup. The first admin account is created only if no admin exists, using ADMIN_EMAIL and ADMIN_PASSWORD environment variables. Use a unique password of at least 14 characters and never commit real secrets.

## Environment variables
Set these in the hosting platform, not in Git:
- DATABASE_URL — PostgreSQL connection string.
- DATABASE_SSL=true — enable TLS according to the provider's instructions.
- DATABASE_SSL_REJECT_UNAUTHORIZED=true — verify the database certificate if the provider supplies a trusted certificate.
- SESSION_SECRET — random secret, at least 32 characters.
- ADMIN_EMAIL — initial admin email.
- ADMIN_PASSWORD — initial admin password, at least 14 characters.
- NODE_ENV=production
- PORT — supplied by the hosting platform.

See .env.example for the format. Never upload real secrets to GitHub.

## Deployment layout
- Timeweb Cloud App Platform: Node.js app and API.
- Timeweb Cloud Managed PostgreSQL: catalog and account metadata.
- Kinescope: planned video upload, processing and playback.
- Timeweb S3: optional posters and static media. S3 is not intended to replace Kinescope for streaming full video episodes.

Connect this GitHub repository to App Platform. Configure PostgreSQL and the environment variables before deployment. The frontend and admin are served from the same origin after deployment.

## Important status
The GitHub Pages link is still a static preview. The API/admin become functional only after the Node.js app and PostgreSQL are provisioned and deployed. Hosting/database services have not been created or paid for yet. The initial prototype uses local sample data until the API returns published database records.
