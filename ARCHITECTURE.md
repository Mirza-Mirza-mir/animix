# ANIMIX — production architecture

**Decision date:** 2026-12-20  
**Status:** architecture selected; no cloud resources or paid services have been activated.

## Product target

ANIMIX is a public PWA/web application for animated content:
- vertical series (9:16);
- horizontal series (16:9);
- feature-length animated films;
- short animated films.

Viewing starts without mandatory registration. The first release is free. The architecture keeps accounts, moderation, notifications, viewing analytics and future monetization available without replacing the core stack.

## Fixed infrastructure

### Primary cloud: Timeweb Cloud, Moscow region

Timeweb Cloud is the primary Russian infrastructure provider. It supports Russian payment methods including bank cards, SBP, SberPay, YooMoney and bank invoice/transfer. The deployment is based on the services below.

1. **Application and API — App Platform**
   - Existing Node.js/Express backend, packaged with Docker.
   - PWA and admin panel served from the same origin as the API.
   - Two identical backend application instances in one private network.
   - Timeweb Cloud load balancer in front of the backend instances.
   - The backend remains stateless: sessions live in PostgreSQL; uploads and persistent media never live in the container filesystem.
   - GitHub-based deployment, versioned releases and rollback.

2. **Primary database — Managed PostgreSQL**
   - PostgreSQL 18, Moscow region.
   - One primary node plus a replica for failover.
   - TLS connections.
   - Automated provider backups, plus a separate encrypted database export.
   - Schema changes are applied through versioned migrations, not by executing the full schema on every application startup.

3. **Primary media storage — Timeweb S3**
   - Posters, banners, thumbnails, subtitles, user-uploaded images and other static files.
   - Large video episodes are not served directly from the application server or the S3 bucket.
   - Bucket credentials stay on the backend; private uploads use short-lived signed URLs where appropriate.

4. **Static asset delivery — Timeweb CDN**
   - Static app assets and image files.
   - Video delivery uses the video platform's own streaming network.

5. **Monitoring**
   - External HTTP checks for the public app and API health endpoint.
   - Alerts for availability, database and infrastructure metrics.
   - Notifications to email and Telegram.

### Video platform: Kinescope

Kinescope is the selected video hosting, transcoding and streaming provider.
- Store and process full-length episodes and films.
- Use its adaptive player and streaming delivery network.
- Integrate its API with the ANIMIX admin panel so the content workflow is managed from ANIMIX.
- Keep provider API tokens on the backend; never expose them in browser code.
- Restrict playback to the ANIMIX domain and use available anti-download controls/DRM according to the chosen plan.

Kinescope's free tier is for limited testing only: 5 videos, 100 minutes of stored video and 200 GB of monthly viewing traffic. The paid Super tier starts at 700 RUB/month and is usage-based. Kinescope states that video files are held in three copies across multiple Russian data centers and accepts cards issued in Russia.

### Independent backup copy: Beget S3

A second, independent Russian object-storage destination is reserved for encrypted database exports and critical configuration backups. This copy is separate from the primary application/database account, reducing the risk that one provider-account incident removes both the live database and its backups.

## Reliability and security requirements

- No persistent user or admin data inside application containers.
- Two backend instances behind a health-checking load balancer.
- Managed PostgreSQL with replica and automatic failover.
- Daily database backup; encrypted off-site backup copy; 30-day retention target.
- Regular restore tests; a backup is not considered valid until restoration is tested.
- HTTPS only; secure cookies; CSRF protection; rate limits; password hashing; strong secret rotation.
- Admin roles, two-step admin authentication, audit log for administrative actions.
- Strict file type and size validation for uploads; no public database ports.
- WAF/DDoS controls according to the selected Timeweb service plan.
- Application, database and content-operations logs with alerts.
- Staging and production environments; updates are tested before publication.
- Database migrations are versioned and reversible where safe.

A zero-downtime guarantee cannot be honestly promised by any hosting provider. The target is high availability with no single application instance, database replica/failover, independent backups and monitoring. Timeweb publishes a 99.98% SLA for specified cloud services/configurations; the exact SLA and exclusions must be checked for the resources selected at purchase.

## Implementation status (code, not yet deployed)

The repository now contains more than the original static preview. The following capabilities have been implemented in code, but they have **not** been run against a provisioned PostgreSQL database or a deployed production service yet:

- Versioned SQL migrations with a PostgreSQL advisory lock, so concurrent app instances do not apply the same migration simultaneously.
- Anonymous device-scoped viewer records; no mandatory viewer registration.
- Project likes and follow/unfollow subscriptions.
- Comment threads and replies, guest submissions, comment reports and a moderation queue in the admin panel.
- In-app notifications for premieres, followed-project episode releases, ANIMIX news and replies, with viewer-controlled category preferences.
- Official Kinescope IFrame Player API integration, server-side playback heartbeats, progress storage and a qualified view after 30 seconds of observed playback.
- Kinescope subtitle upload (SRT/VTT) from the admin panel, language metadata in the project API and remembered per-video subtitle selection in the player.
- Multilingual audio through Kinescope multi-audio MKV uploads; the player exposes available audio tracks in its native controls.
- Real season switcher and season-grouped episode list; visual editors for project, season and episode metadata.
- Cancellable 10-second next-episode countdown.
- Admin analytics API and dashboard for views, watch time, active viewers, top projects and moderation load.
- Kinescope resumable TUS upload initialization from the admin panel. The browser sends the video file directly to Kinescope; the API token stays on the server. An authenticated webhook updates processing state.
- Timeweb S3 image uploads for project posters, banners, episode thumbnails and news images, with server-side file-signature validation and media metadata records.
- Visual admin forms for editing projects, seasons and episodes; creating seasons and episodes; and atomically creating the film section plus its main episode. Video URLs and subtitle language are entered through form fields rather than browser prompt dialogs.
- News administration with list, edit, publish/unpublish and image replacement; newly published news creates in-app notifications according to each viewer's preferences.
- Instant image previews in the admin editor for project posters, banners, episode thumbnails and news artwork.

The code is syntactically checked, but database migrations, SQL queries, image uploads to a real bucket, browser player behavior, TUS upload, webhooks and concurrent traffic still need integration/runtime tests after the infrastructure exists. GitHub Pages remains a static preview and cannot run these backend features.

## Remaining production work

- Add image resizing/thumbnail generation and CDN cache invalidation. The protected S3 upload route validates image signatures and size, writes metadata transactionally, removes failed uploads, and deletes replaced images only after confirming they are no longer referenced. The same cleanup runs when an admin changes image URLs manually. Bucket credentials, public-read policy and custom media URL still need configuration.
- Add news categories, pinned announcements and richer notification linking; the searchable paginated viewer news archive and admin news management are implemented.
- Add a dedicated visual workflow for building multi-audio MKV packages or importing audio tracks; the current workflow uses a multi-track MKV prepared with MKVToolNix and Kinescope's native player controls.
- Add subtitle track management details such as setting a default language, reordering and automatic subtitle generation from ANIMIX; current implementation uploads and deletes SRT/VTT and relies on Kinescope for language selection.
- Add admin account/role management, two-step administrator authentication and recovery workflows.
- Add abuse prevention beyond request rate limits: moderation tools, retention rules, comment/report quotas and audit review.
- Decide whether notification delivery is in-app only at launch or also browser push; push delivery is not implemented yet.
- Finish account registration/linking and cross-device sync only if/when required; current viewer identity is anonymous and device-scoped.
- Add automated integration tests for database migrations, public APIs, admin permissions, uploads, webhooks, publishing and playback.
- Run performance and security tests for the catalogue, player, media uploads, admin and concurrent viewers.
- Set up backups, external restore tests, monitoring, alerts, staging and production release/rollback workflows on the chosen Russian infrastructure.

## Deployment and billing policy

- No account is created, resource is provisioned or payment is made without the owner's explicit approval.
- Development and repository work continue without activating paid infrastructure.
- Before activating production resources, produce a complete monthly estimate for the selected instance sizes, PostgreSQL replica/backups, load balancer, S3, CDN, Kinescope and domain.
- The production deployment uses this architecture; no planned switch from MySQL to PostgreSQL, no temporary 30-day database and no dependence on Render/Neon/GitHub Pages for production.

## Official service references

- Timeweb Cloud App Platform: https://timeweb.cloud/services/apps
- Timeweb Cloud PostgreSQL: https://timeweb.cloud/services/postgresql
- Timeweb Cloud S3: https://timeweb.cloud/services/s3-storage
- Timeweb Cloud CDN: https://timeweb.cloud/docs/cdn/billing
- Timeweb Cloud load balancer for App Platform: https://timeweb.cloud/docs/apps/configuring-load-balancer
- Timeweb Cloud payment methods: https://timeweb.cloud/faq
- Kinescope pricing and payment: https://kinescope.ru/pricing
- Kinescope infrastructure and storage: https://kinescope.ru/llm-info
- Beget S3: https://beget.com/ru/cloud/storage
