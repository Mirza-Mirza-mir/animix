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

## ANIMIX functionality to complete before public launch

The current repository is an early prototype, not a finished production service. The current backend already uses Node.js, Express and PostgreSQL and includes initial catalogue, project, season, episode, news and admin-login routes. The schema and admin interface need to be expanded before launch.

- Complete visual content management: edit project metadata, posters, banners, thumbnails, subtitles, seasons and episodes.
- Direct Kinescope API upload/processing workflow from the admin panel.
- Optional viewer identity without mandatory registration; device-local favorites and history.
- Comments and threaded replies, reports, moderation queue and moderation history.
- Reactions/likes and project popularity metrics.
- View counting after 30 seconds; playback progress and analytics.
- Age ratings, multi-genre catalog, status and format filters.
- Multiple audio/subtitle language tracks.
- News management, notifications and configurable viewer preferences.
- Admin roles, two-step login, audit history and recovery procedures.
- Automated tests for public API, admin permissions, publishing and playback.
- Performance tests for catalogue pages, API and concurrent viewers.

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
