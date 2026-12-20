# ANIMIX — PWA + backend

ANIMIX is a progressive web app for vertical AI series (9:16), horizontal animated series (16:9), feature films and short films.

## Frontend
- Responsive mobile and desktop application.
- Home sections: continue watching, latest news, popular, top by likes, coming soon; a separate searchable, paginated news archive is available.
- Unified catalog with format filters, search, genre/status/age filters and progressive loading.
- Project pages, season and episode lists, adaptive vertical/horizontal player slot.
- Local favorites and viewing history on the current device.
- PWA manifest, service worker and installable app icon.

The app uses local sample projects as a preview. Once the backend is deployed and published records exist in PostgreSQL, the app reads the live catalog and project pages from the API.

## Backend
Node.js / Express API intended for Timeweb Cloud App Platform. PostgreSQL stores metadata, seasons, episodes, news, administrator accounts and server sessions. The backend serves the PWA and admin panel on the same origin.

### Public API
- GET /api/health
- GET /api/public/catalog — projects, published episode counts and like counts
- GET /api/public/projects/:slug — project details, seasons, episodes and available subtitle-language metadata
- GET /api/public/projects/:slug/stats — likes, comments and viewer subscription state
- GET /api/public/projects/:slug/comments — published comments and replies
- POST /api/public/projects/:slug/comments — guest comment or reply
- PUT /api/public/projects/:slug/reaction — like/dislike/remove reaction
- PUT /api/public/projects/:slug/follow — subscribe/unsubscribe from a project
- POST /api/public/viewers — create/update anonymous device-scoped viewer profile
- GET /api/public/viewers/:id/notifications — notification inbox
- PATCH /api/public/viewers/:id/preferences — notification preferences
- PATCH /api/public/notifications/:id/read — mark notification as read
- POST /api/public/comments/:id/reports — report a comment
- POST /api/public/watch-sessions — start a playback session
- POST /api/public/watch-sessions/:id/heartbeat — save playback progress and qualify a view after 30 seconds
- POST /api/public/watch-sessions/:id/finish — finish a playback session
- GET /api/public/news — searchable public news with limit/offset pagination

### Admin API
- GET /api/csrf
- POST /api/admin/login
- POST /api/admin/logout
- GET /api/admin/me
- GET /api/admin/projects
- POST /api/admin/projects
- PATCH /api/admin/projects/:id
- POST /api/admin/projects/:id/seasons
- POST /api/admin/projects/:id/film — atomically create the film section and its main episode
- POST /api/admin/seasons/:id/episodes
- PATCH /api/admin/episodes/:id
- POST /api/admin/news
- GET /api/admin/news — list and search the latest 100 news entries for the admin panel
- PATCH /api/admin/news/:id — edit title, body, image and publication status
- POST /api/admin/episodes/:id/video-upload — secure TUS upload initialization; video bytes go directly to Kinescope
- POST /api/admin/media/upload — validate and store project posters, banners, episode thumbnails and news images in Timeweb S3
- POST /api/admin/episodes/:id/subtitles — upload SRT/VTT subtitle track to Kinescope
- DELETE /api/admin/subtitles/:id — remove the subtitle track from Kinescope and ANIMIX
- POST /api/webhooks/kinescope — authenticated Kinescope processing-status webhook
- GET /api/admin/analytics/overview — moderation and viewing analytics
- GET /api/admin/moderation/comments
- PATCH /api/admin/moderation/comments/:id
- GET /api/admin/moderation/reports
- PATCH /api/admin/moderation/reports/:id

Admin write routes require a logged-in administrator and session-bound CSRF token. Sessions are stored in PostgreSQL. Login attempts and public engagement routes are rate-limited. Moderation changes are recorded in the audit trail. Admin roles are stored in the database; moderation requires owner, admin or moderator privileges. Kinescope videos use the official IFrame Player API so server-side watch sessions are only counted after playback heartbeats. Project posters, banners, episode thumbnails and news images (up to 10 MB) are uploaded through a protected admin endpoint to Timeweb S3; server-side file signatures are validated, database updates are transactional, failed uploads are cleaned up and replaced S3 files are deleted only after checking that no other content references them. This cleanup also runs when image URLs are changed manually in the project, episode or news editors. Access keys never reach the browser. The S3 bucket must be configured for public read access for the configured `S3_PUBLIC_BASE_URL` (or exposed through a CDN/custom domain).

## Admin panel
After deployment, open /admin.html. The admin panel provides project editing, visual forms for creating seasons, episodes and films, poster/banner/thumbnail/news-image upload controls with instant previews (the project editor opens immediately after a new project is created), resumable direct video uploads to Kinescope, video-link attachment, publishing controls, news creation, news editing and publish/unpublish controls, analytics and comment/report moderation. The Kinescope API token remains on the server. Subtitle files up to 5 MB can be uploaded from the admin panel and are attached to the corresponding Kinescope video. The player remembers subtitle-language choice per video. For multilingual audio, prepare one MKV file with multiple audio streams (for example with MKVToolNix) and upload that file as the episode video; Kinescope exposes the audio choices in its own player controls.

## Database
Database structure is managed by ordered SQL files in migrations/. The server creates schema_migrations and applies each version exactly once inside a transaction protected by a PostgreSQL advisory lock. Migration 001 creates the original catalogue foundation; migration 002 adds anonymous viewers, follows, notifications, comments/replies, moderation, reactions, watch sessions, 30-second qualified views, playback progress, daily analytics, media metadata, audio tracks and subtitle tracks. schema.sql is retained as the original baseline reference and is not the migration runner.

The first owner account is created only if no administrator exists, using ADMIN_EMAIL and ADMIN_PASSWORD environment variables. Use a unique password of at least 14 characters and never commit real secrets.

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
- KINESCOPE_API_TOKEN — server-only Kinescope API token (UUID format).
- KINESCOPE_PARENT_ID — Kinescope project or folder UUID where uploaded videos are stored.
- KINESCOPE_WEBHOOK_LOGIN / KINESCOPE_WEBHOOK_PASSWORD — credentials for HTTP Basic authentication on the Kinescope status webhook.
- S3_ENDPOINT — Timeweb S3 endpoint (default `https://s3.twcstorage.ru`).
- S3_REGION — Timeweb S3 region (default `ru-1`).
- S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY — private bucket name and server-side credentials.
- S3_PUBLIC_BASE_URL — public base URL of the media bucket or its CDN/custom domain; the bucket must allow public reads for image delivery.

In the Kinescope dashboard, configure a webhook for `media.update.status` pointing to `https://YOUR-ANIMIX-DOMAIN/api/webhooks/kinescope`, using the same login and password as the server environment variables. Kinescope sends status events such as uploading, processing, done and error; the application maps them to its episode processing state. The API token and webhook password must never be added to GitHub or browser code.

See .env.example for the format. Never upload real secrets to GitHub.

## Production infrastructure
The selected target is a Russian production stack:
- Timeweb Cloud App Platform for the Node.js backend and PWA.
- Timeweb Cloud Managed PostgreSQL with a replica and automated backups.
- Two identical backend app instances behind a Timeweb Cloud load balancer for production availability.
- Timeweb S3 for posters, banners, thumbnails and static uploads.
- Timeweb CDN for static assets.
- Kinescope for video storage, transcoding, adaptive streaming and playback.
- An independent encrypted backup copy in a separate Russian S3 provider.
- Monitoring and notifications for service outages.

The detailed decision, reliability requirements, product gaps and official service references are documented in [ARCHITECTURE.md](./ARCHITECTURE.md).

## Important status
The GitHub Pages link is a static preview only. The API/admin become functional after the Node.js app and PostgreSQL are provisioned and deployed. Hosting/database services have not been created or paid for. The prototype uses local sample data until the API returns published database records.

No paid infrastructure is to be activated without the owner's explicit approval.
