"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
const { rateLimit } = require("express-rate-limit");
const multer = require("multer");
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");

const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || "development";
const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "true"
    ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
    : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const app = express();
const subtitleUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, fieldSize: 1000 }
});
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2, fieldSize: 1000 }
});
const S3_BUCKET = String(process.env.S3_BUCKET || "").trim();
const S3_PUBLIC_BASE_URL = String(process.env.S3_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
const s3Client = process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
  ? new S3Client({
      region: process.env.S3_REGION || "ru-1",
      endpoint: process.env.S3_ENDPOINT || "https://s3.twcstorage.ru",
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY,
        secretAccessKey: process.env.S3_SECRET_KEY
      }
    })
  : null;
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://player.kinescope.io", "https://cdn.jsdelivr.net"],
      connectSrc: ["'self'", "https://player.kinescope.io", "https://*.kinescope.io"],
      frameSrc: ["'self'", "https://kinescope.io", "https://*.kinescope.io"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: "256kb" }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Слишком много попыток входа. Попробуйте позже." }
});
const engagementLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Слишком много действий. Попробуйте позже." }
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}
function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength || 5000) : "";
}
function safeUrl(value, allowKinescope) {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return null;
    if (allowKinescope && !/(^|\.)kinescope\.io$/i.test(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
function transliterate(value) {
  const map = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"i",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya" };
  return String(value || "").toLowerCase().replace(/[а-яё]/g, c => map[c] || "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90);
}
function parseGenres(value) {
  if (Array.isArray(value)) return value.map(x => cleanText(x, 40)).filter(Boolean).slice(0, 8);
  if (typeof value === "string") return value.split(",").map(x => cleanText(x, 40)).filter(Boolean).slice(0, 8);
  return [];
}
function validProjectType(type) {
  return ["vertical_series", "horizontal_series", "feature_film", "short_film"].includes(type);
}
function validUuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function validLanguageCode(value) {
  return typeof value === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value.trim());
}
function parseTusMetadata(header) {
  const result = {};
  for (const entry of String(header || "").split(",")) {
    const parts = entry.trim().split(/\s+/, 2);
    if (parts.length !== 2) continue;
    try {
      result[parts[0]] = Buffer.from(parts[1], "base64").toString("utf8");
    } catch { /* ignore malformed metadata */ }
  }
  return result;
}
function requireAdmin(req, res, next) {
  if (!req.session || !req.session.adminId) return sendError(res, 401, "Требуется вход администратора.");
  next();
}
function requireRoles(roles) {
  return function (req, res, next) {
    if (!req.session || !req.session.adminId) return sendError(res, 401, "Требуется вход администратора.");
    if (!roles.includes(req.session.adminRole)) return sendError(res, 403, "Недостаточно прав для этого действия.");
    next();
  };
}
function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function requireCsrf(req, res, next) {
  const expected = req.session && req.session.csrfToken;
  const received = req.get("x-csrf-token");
  if (!constantTimeEqual(expected, received)) return sendError(res, 403, "Проверка безопасности не пройдена. Обновите страницу.");
  next();
}

async function runMigrations() {
  const migrationsDir = path.join(__dirname, "migrations");
  if (!fs.existsSync(migrationsDir)) throw new Error("Папка migrations не найдена.");

  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"
  );

  const files = fs.readdirSync(migrationsDir)
    .filter(function (name) { return /^\d+_[a-z0-9_-]+\.sql$/i.test(name); })
    .sort();

  const client = await pool.connect();
  try {
    for (const file of files) {
      const version = file;
      const migrationSql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        // Transaction-level advisory lock prevents two app instances migrating at once.
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [193681, 1]);
        const applied = await client.query(
          "SELECT 1 FROM schema_migrations WHERE version = $1",
          [version]
        );
        if (applied.rowCount) {
          await client.query("COMMIT");
          continue;
        }
        await client.query(migrationSql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1)",
          [version]
        );
        await client.query("COMMIT");
        console.log("Применена миграция ANIMIX: " + version);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    client.release();
  }
}

async function ensureSchema() {
  await runMigrations();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [193681, 2]);
    const count = await client.query("SELECT COUNT(*)::int AS count FROM admin_users");
    if (count.rows[0].count === 0) {
      if (!ADMIN_EMAIL || ADMIN_PASSWORD.length < 14) {
        console.warn("Первый администратор не создан: задайте ADMIN_EMAIL и ADMIN_PASSWORD (не менее 14 символов) в переменных окружения.");
      } else {
        const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);
        await client.query(
          "INSERT INTO admin_users (id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING",
          [crypto.randomUUID(), ADMIN_EMAIL, hash]
        );
        console.log("Первый администратор создан или уже существует.");
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

app.use("/api", session({
  store: new (connectPgSimple(session))({
    pool: pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  name: "animix.sid",
  secret: process.env.SESSION_SECRET || "invalid-secret-set-env-before-deploy",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 8 * 60 * 60 * 1000
  }
}));
app.use("/api", function (_req, res, next) { res.set("Cache-Control", "no-store"); next(); });
app.use("/api", apiLimiter);

app.get("/api/health", async function (_req, res) {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "animix-api" });
  } catch (_error) {
    sendError(res, 503, "База данных пока недоступна.");
  }
});
app.get("/api/csrf", function (req, res) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  res.json({ csrfToken: req.session.csrfToken });
});

app.get("/api/public/catalog", async function (_req, res, next) {
  try {
    const sql = "SELECT p.id, p.slug, p.title, p.description, p.project_type, p.video_format, p.genres, p.age_rating, p.release_status, p.cover_url, p.banner_url, p.is_featured, p.created_at, COUNT(e.id) FILTER (WHERE e.is_published)::int AS episode_count, " +
      "(SELECT COUNT(*)::int FROM viewer_project_reactions r WHERE r.project_id = p.id AND r.reaction = 'like') AS like_count, " +
      "(SELECT COUNT(*)::int FROM comments c WHERE c.project_id = p.id AND c.moderation_status = 'published') AS comment_count " +
      "FROM projects p LEFT JOIN seasons s ON s.project_id = p.id LEFT JOIN episodes e ON e.season_id = s.id " +
      "WHERE p.is_published = TRUE AND p.is_archived = FALSE GROUP BY p.id " +
      "ORDER BY p.is_featured DESC, p.sort_order ASC, p.created_at DESC";
    const result = await pool.query(sql);
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

app.get("/api/public/projects/:slug", async function (req, res, next) {
  try {
    const projectResult = await pool.query(
      "SELECT id, slug, title, description, project_type, video_format, genres, age_rating, release_status, cover_url, banner_url, created_at " +
      "FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE",
      [req.params.slug]
    );
    if (!projectResult.rowCount) return sendError(res, 404, "Проект не найден.");
    const project = projectResult.rows[0];
    const seasons = await pool.query(
      "SELECT s.id, s.season_number, s.title, " +
      "COALESCE(json_agg(json_build_object('id', e.id, 'episode_number', e.episode_number, 'title', e.title, 'description', e.description, 'duration_seconds', e.duration_seconds, 'video_provider', e.video_provider, 'video_embed_url', e.video_embed_url, 'thumbnail_url', e.thumbnail_url) ORDER BY e.episode_number) FILTER (WHERE e.id IS NOT NULL AND e.is_published), '[]') AS episodes " +
      "FROM seasons s LEFT JOIN episodes e ON e.season_id = s.id WHERE s.project_id = $1 " +
      "GROUP BY s.id ORDER BY s.season_number",
      [project.id]
    );
    const episodeIds = seasons.rows.flatMap(function (season) { return season.episodes.map(function (episode) { return episode.id; }); });
    if (episodeIds.length) {
      const subtitleResult = await pool.query(
        "SELECT episode_id, language_code, label, is_default FROM episode_subtitle_tracks " +
        "WHERE episode_id = ANY($1::uuid[]) ORDER BY sort_order, language_code",
        [episodeIds]
      );
      const subtitlesByEpisode = new Map();
      for (const track of subtitleResult.rows) {
        if (!subtitlesByEpisode.has(track.episode_id)) subtitlesByEpisode.set(track.episode_id, []);
        subtitlesByEpisode.get(track.episode_id).push(track);
      }
      for (const season of seasons.rows) {
        for (const episode of season.episodes) episode.subtitle_tracks = subtitlesByEpisode.get(episode.id) || [];
      }
    }
    res.json(Object.assign({}, project, { seasons: seasons.rows }));
  } catch (error) { next(error); }
});
app.get("/api/public/news", async function (req, res, next) {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const offset = Math.min(10000, Math.max(0, Number(req.query.offset) || 0));
    const query = cleanText(req.query.q, 100);
    const search = query ? "%" + query + "%" : null;
    const [items, count] = await Promise.all([
      pool.query(
        "SELECT id, title, body, image_url, published_at FROM news " +
        "WHERE is_published = TRUE AND ($1::text IS NULL OR title ILIKE $1 OR body ILIKE $1) " +
        "ORDER BY published_at DESC NULLS LAST, created_at DESC LIMIT $2 OFFSET $3",
        [search, limit, offset]
      ),
      pool.query(
        "SELECT COUNT(*)::int AS total FROM news " +
        "WHERE is_published = TRUE AND ($1::text IS NULL OR title ILIKE $1 OR body ILIKE $1)",
        [search]
      )
    ]);
    const total = count.rows[0].total;
    res.json({
      items: items.rows,
      total,
      limit,
      offset,
      hasMore: offset + items.rowCount < total
    });
  } catch (error) { next(error); }
});

// Public viewer identity is device-scoped; account registration is optional.
app.post("/api/public/viewers", engagementLimiter, async function (req, res, next) {
  try {
    const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
    const displayName = cleanText(req.body && req.body.displayName, 40);
    if (!validUuid(viewerId)) return sendError(res, 400, "Некорректный идентификатор зрителя.");
    const result = await pool.query(
      "INSERT INTO viewer_profiles (id, display_name) VALUES ($1,$2) " +
      "ON CONFLICT (id) DO UPDATE SET last_seen_at = NOW(), " +
      "display_name = CASE WHEN $3 <> '' THEN $3 ELSE viewer_profiles.display_name END " +
      "WHERE viewer_profiles.status = 'active' RETURNING id, display_name, status",
      [viewerId, displayName || "Зритель", displayName]
    );
    if (!result.rowCount) return sendError(res, 403, "Этот профиль зрителя недоступен.");
    res.json({ viewer: result.rows[0] });
  } catch (error) { next(error); }
});

app.get("/api/public/projects/:slug/stats", async function (req, res, next) {
  try {
    const project = await pool.query(
      "SELECT id FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE",
      [req.params.slug]
    );
    if (!project.rowCount) return sendError(res, 404, "Проект не найден.");
    const viewerId = validUuid(req.query.viewerId) ? req.query.viewerId : null;
    const result = await pool.query(
      "SELECT " +
      "(SELECT COUNT(*)::int FROM viewer_project_reactions WHERE project_id = $1 AND reaction = 'like') AS likes, " +
      "(SELECT COUNT(*)::int FROM comments WHERE project_id = $1 AND moderation_status = 'published') AS comments, " +
      "CASE WHEN $2::uuid IS NULL THEN NULL ELSE (SELECT reaction FROM viewer_project_reactions WHERE project_id = $1 AND viewer_id = $2) END AS viewer_reaction, " +
      "CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (SELECT 1 FROM viewer_project_subscriptions WHERE project_id = $1 AND viewer_id = $2) END AS viewer_following",
      [project.rows[0].id, viewerId]
    );
    res.json(result.rows[0]);
  } catch (error) { next(error); }
});

app.put("/api/public/projects/:slug/reaction", engagementLimiter, async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const reaction = cleanText(req.body && req.body.reaction, 10);
  if (!validUuid(viewerId)) return sendError(res, 400, "Сначала создайте профиль зрителя.");
  if (!["like","dislike","none"].includes(reaction)) return sendError(res, 400, "Недопустимая реакция.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const viewer = await client.query(
      "SELECT id FROM viewer_profiles WHERE id = $1 AND status = 'active' FOR UPDATE",
      [viewerId]
    );
    if (!viewer.rowCount) { await client.query("ROLLBACK"); return sendError(res, 403, "Профиль зрителя недоступен."); }
    const project = await client.query(
      "SELECT id FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE FOR UPDATE",
      [req.params.slug]
    );
    if (!project.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Проект не найден."); }
    const projectId = project.rows[0].id;
    const previous = await client.query(
      "SELECT reaction FROM viewer_project_reactions WHERE viewer_id = $1 AND project_id = $2",
      [viewerId, projectId]
    );
    const oldLike = previous.rowCount && previous.rows[0].reaction === "like";
    if (reaction === "none") {
      await client.query("DELETE FROM viewer_project_reactions WHERE viewer_id = $1 AND project_id = $2", [viewerId, projectId]);
    } else {
      await client.query(
        "INSERT INTO viewer_project_reactions (viewer_id, project_id, reaction) VALUES ($1,$2,$3) " +
        "ON CONFLICT (viewer_id, project_id) DO UPDATE SET reaction = EXCLUDED.reaction, updated_at = NOW()",
        [viewerId, projectId, reaction]
      );
    }
    const newLike = reaction === "like";
    const delta = Number(newLike) - Number(oldLike);
    if (delta !== 0) {
      await client.query(
        "INSERT INTO project_daily_stats (project_id, stat_date, likes) VALUES ($1,CURRENT_DATE,GREATEST($2,0)) " +
        "ON CONFLICT (project_id, stat_date) DO UPDATE SET likes = GREATEST(0, project_daily_stats.likes + $2)",
        [projectId, delta]
      );
    }
    const count = await client.query(
      "SELECT COUNT(*)::int AS likes FROM viewer_project_reactions WHERE project_id = $1 AND reaction = 'like'",
      [projectId]
    );
    await client.query("COMMIT");
    res.json({ reaction, likes: count.rows[0].likes });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally { client.release(); }
});

app.get("/api/public/projects/:slug/comments", async function (req, res, next) {
  try {
    const project = await pool.query(
      "SELECT id FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE",
      [req.params.slug]
    );
    if (!project.rowCount) return sendError(res, 404, "Проект не найден.");
    const projectId = project.rows[0].id;
    const viewerId = validUuid(req.query.viewerId) ? req.query.viewerId : null;
    const episodeId = validUuid(req.query.episodeId) ? req.query.episodeId : null;
    const projectOnly = req.query.scope === "project";
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const offset = Math.max(0, Math.min(10000, Number(req.query.offset) || 0));
    const top = await pool.query(
      "SELECT c.id, c.body, c.episode_id, c.created_at, COALESCE(v.display_name,'Гость') AS author, " +
      "(SELECT COUNT(*)::int FROM viewer_comment_reactions r WHERE r.comment_id = c.id AND r.reaction = 'like') AS likes, " +
      "CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (SELECT 1 FROM viewer_comment_reactions r WHERE r.comment_id = c.id AND r.viewer_id = $2 AND r.reaction = 'like') END AS liked_by_viewer, " +
      "(SELECT COUNT(*)::int FROM comments child WHERE child.parent_id = c.id AND child.moderation_status = 'published') AS reply_count " +
      "FROM comments c LEFT JOIN viewer_profiles v ON v.id = c.viewer_id " +
      "WHERE c.project_id = $1 AND c.parent_id IS NULL AND c.moderation_status = 'published' " +
      "AND ($5::uuid IS NULL OR c.episode_id = $5) " +
      "AND (NOT $6::boolean OR c.episode_id IS NULL) " +
      "ORDER BY c.created_at DESC LIMIT $3 OFFSET $4",
      [projectId, viewerId, limit, offset, episodeId, projectOnly]
    );
    const ids = top.rows.map(function (row) { return row.id; });
    let replies = [];
    if (ids.length) {
      const result = await pool.query(
        "SELECT c.id, c.parent_id, c.body, c.episode_id, c.created_at, COALESCE(v.display_name,'Гость') AS author, " +
        "(SELECT COUNT(*)::int FROM viewer_comment_reactions r WHERE r.comment_id = c.id AND r.reaction = 'like') AS likes, " +
        "CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (SELECT 1 FROM viewer_comment_reactions r WHERE r.comment_id = c.id AND r.viewer_id = $2 AND r.reaction = 'like') END AS liked_by_viewer " +
        "FROM comments c LEFT JOIN viewer_profiles v ON v.id = c.viewer_id " +
        "WHERE c.parent_id = ANY($1::uuid[]) AND c.moderation_status = 'published' ORDER BY c.created_at ASC",
        [ids, viewerId]
      );
      replies = result.rows;
    }
    const byParent = new Map();
    for (const reply of replies) {
      if (!byParent.has(reply.parent_id)) byParent.set(reply.parent_id, []);
      byParent.get(reply.parent_id).push(reply);
    }
    const items = top.rows.map(function (row) {
      return Object.assign({}, row, { replies: byParent.get(row.id) || [] });
    });
    res.json({ items, hasMore: top.rowCount === limit, limit, offset });
  } catch (error) { next(error); }
});

app.post("/api/public/projects/:slug/comments", engagementLimiter, async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const body = cleanText(req.body && req.body.body, 3000);
  const episodeId = req.body && req.body.episodeId ? cleanText(req.body.episodeId, 50).toLowerCase() : null;
  const parentId = req.body && req.body.parentId ? cleanText(req.body.parentId, 50).toLowerCase() : null;
  if (!validUuid(viewerId)) return sendError(res, 400, "Сначала создайте профиль зрителя.");
  if (!body) return sendError(res, 400, "Комментарий не может быть пустым.");
  if ((episodeId && !validUuid(episodeId)) || (parentId && !validUuid(parentId))) return sendError(res, 400, "Некорректная ссылка на серию или комментарий.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const viewer = await client.query(
      "SELECT id FROM viewer_profiles WHERE id = $1 AND status = 'active' FOR UPDATE",
      [viewerId]
    );
    if (!viewer.rowCount) { await client.query("ROLLBACK"); return sendError(res, 403, "Профиль зрителя недоступен."); }
    const project = await client.query(
      "SELECT id FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE",
      [req.params.slug]
    );
    if (!project.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Проект не найден."); }
    const projectId = project.rows[0].id;
    if (parentId) {
      const parent = await client.query(
        "SELECT id FROM comments WHERE id = $1 AND project_id = $2 AND episode_id IS NOT DISTINCT FROM $3::uuid AND moderation_status = 'published'",
        [parentId, projectId, episodeId]
      );
      if (!parent.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Комментарий для ответа не найден."); }
    }
    const flagged = /https?:\/\/|www\./i.test(body) || /(.)\1{9,}/u.test(body);
    const status = flagged ? "pending" : "published";
    const result = await client.query(
      "INSERT INTO comments (id, project_id, episode_id, viewer_id, parent_id, body, moderation_status) " +
      "VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, project_id, episode_id, body, moderation_status, created_at",
      [crypto.randomUUID(), projectId, episodeId, viewerId, parentId, body, status]
    );
    if (status === "published") {
      await client.query(
        "INSERT INTO project_daily_stats (project_id, stat_date, comments) VALUES ($1,CURRENT_DATE,1) " +
        "ON CONFLICT (project_id, stat_date) DO UPDATE SET comments = project_daily_stats.comments + 1",
        [projectId]
      );
      if (parentId) {
        const parentOwner = await client.query("SELECT viewer_id FROM comments WHERE id = $1", [parentId]);
        const targetViewer = parentOwner.rows[0] && parentOwner.rows[0].viewer_id;
        if (targetViewer && targetViewer !== viewerId) {
          await client.query(
            "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
            "SELECT $1,v.id,'comment_replies','Новый ответ на комментарий',$3,$4 FROM viewer_profiles v " +
            "WHERE v.id = $2 AND COALESCE((v.notification_preferences->>'comment_replies')::boolean, TRUE)",
            [crypto.randomUUID(), targetViewer, body.slice(0, 180), "#details/" + req.params.slug]
          );
        }
      }
    }
    await client.query("COMMIT");
    res.status(201).json({ item: result.rows[0], message: status === "published" ? "Комментарий опубликован." : "Комментарий отправлен на проверку." });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23503" || error.code === "23514") return sendError(res, 400, "Проверьте выбранную серию и комментарий.");
    next(error);
  } finally { client.release(); }
});

app.post("/api/public/comments/:id/reports", engagementLimiter, async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const reason = cleanText(req.body && req.body.reason, 500);
  if (!validUuid(viewerId)) return sendError(res, 400, "Сначала создайте профиль зрителя.");
  if (reason.length < 3) return sendError(res, 400, "Укажите причину жалобы.");
  try {
    const viewer = await pool.query("SELECT id FROM viewer_profiles WHERE id = $1 AND status = 'active'", [viewerId]);
    if (!viewer.rowCount) return sendError(res, 403, "Профиль зрителя недоступен.");
    const result = await pool.query(
      "INSERT INTO comment_reports (id, comment_id, viewer_id, reason) VALUES ($1,$2,$3,$4) " +
      "ON CONFLICT (comment_id, viewer_id) DO NOTHING RETURNING id",
      [crypto.randomUUID(), req.params.id, viewerId, reason]
    );
    if (!result.rowCount) return sendError(res, 409, "Ты уже отправлял жалобу на этот комментарий.");
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error.code === "23503") return sendError(res, 404, "Комментарий не найден.");
    next(error);
  }
});

app.put("/api/public/projects/:slug/follow", engagementLimiter, async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const following = req.body && req.body.following === true;
  if (!validUuid(viewerId)) return sendError(res, 400, "Сначала создайте профиль зрителя.");
  try {
    const viewer = await pool.query("SELECT id FROM viewer_profiles WHERE id = $1 AND status = 'active'", [viewerId]);
    if (!viewer.rowCount) return sendError(res, 403, "Профиль зрителя недоступен.");
    const project = await pool.query(
      "SELECT id FROM projects WHERE slug = $1 AND is_published = TRUE AND is_archived = FALSE",
      [req.params.slug]
    );
    if (!project.rowCount) return sendError(res, 404, "Проект не найден.");
    if (following) {
      await pool.query(
        "INSERT INTO viewer_project_subscriptions (viewer_id, project_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
        [viewerId, project.rows[0].id]
      );
    } else {
      await pool.query("DELETE FROM viewer_project_subscriptions WHERE viewer_id = $1 AND project_id = $2", [viewerId, project.rows[0].id]);
    }
    res.json({ following });
  } catch (error) { next(error); }
});

app.get("/api/public/viewers/:id/notifications", async function (req, res, next) {
  if (!validUuid(req.params.id)) return sendError(res, 400, "Некорректный профиль зрителя.");
  try {
    const viewer = await pool.query("SELECT id, notification_preferences FROM viewer_profiles WHERE id = $1 AND status = 'active'", [req.params.id]);
    if (!viewer.rowCount) return sendError(res, 403, "Профиль зрителя недоступен.");
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const result = await pool.query(
      "SELECT id, category, title, body, target_url, created_at, read_at FROM viewer_notifications " +
      "WHERE viewer_id = $1 ORDER BY created_at DESC LIMIT $2",
      [req.params.id, limit]
    );
    const unread = await pool.query(
      "SELECT COUNT(*)::int AS count FROM viewer_notifications WHERE viewer_id = $1 AND read_at IS NULL",
      [req.params.id]
    );
    res.json({ items: result.rows, unreadCount: unread.rows[0].count, preferences: viewer.rows[0].notification_preferences });
  } catch (error) { next(error); }
});

app.patch("/api/public/viewers/:id/preferences", engagementLimiter, async function (req, res, next) {
  const allowed = ["new_premieres","followed_projects","animix_news","comment_replies"];
  const incoming = req.body && req.body.preferences;
  if (!validUuid(req.params.id) || !incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return sendError(res, 400, "Некорректные настройки уведомлений.");
  }
  for (const key of Object.keys(incoming)) {
    if (!allowed.includes(key) || typeof incoming[key] !== "boolean") return sendError(res, 400, "Проверьте категории уведомлений.");
  }
  try {
    const result = await pool.query(
      "UPDATE viewer_profiles SET notification_preferences = notification_preferences || $2::jsonb, last_seen_at = NOW() " +
      "WHERE id = $1 AND status = 'active' RETURNING notification_preferences",
      [req.params.id, JSON.stringify(incoming)]
    );
    if (!result.rowCount) return sendError(res, 403, "Профиль зрителя недоступен.");
    res.json({ preferences: result.rows[0].notification_preferences });
  } catch (error) { next(error); }
});

app.patch("/api/public/notifications/:id/read", async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  if (!validUuid(viewerId)) return sendError(res, 400, "Некорректный профиль зрителя.");
  try {
    const result = await pool.query(
      "UPDATE viewer_notifications SET read_at = COALESCE(read_at,NOW()) WHERE id = $1 AND viewer_id = $2 RETURNING id, read_at",
      [req.params.id, viewerId]
    );
    if (!result.rowCount) return sendError(res, 404, "Уведомление не найдено.");
    res.json({ item: result.rows[0] });
  } catch (error) { next(error); }
});

app.post("/api/public/watch-sessions", engagementLimiter, async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const episodeId = cleanText(req.body && req.body.episodeId, 50).toLowerCase();
  if (!validUuid(viewerId) || !validUuid(episodeId)) return sendError(res, 400, "Некорректный зритель или серия.");
  try {
    const viewer = await pool.query("SELECT id FROM viewer_profiles WHERE id = $1 AND status = 'active'", [viewerId]);
    if (!viewer.rowCount) return sendError(res, 403, "Профиль зрителя недоступен.");
    const episode = await pool.query(
      "SELECT e.id FROM episodes e JOIN seasons s ON s.id = e.season_id JOIN projects p ON p.id = s.project_id " +
      "WHERE e.id = $1 AND e.is_published = TRUE AND p.is_published = TRUE AND p.is_archived = FALSE",
      [episodeId]
    );
    if (!episode.rowCount) return sendError(res, 404, "Опубликованная серия не найдена.");
    const sessionId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO watch_sessions (id, viewer_id, episode_id) VALUES ($1,$2,$3)",
      [sessionId, viewerId, episodeId]
    );
    res.status(201).json({ sessionId });
  } catch (error) { next(error); }
});

app.post("/api/public/watch-sessions/:id/heartbeat", async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  const positionSeconds = Number(req.body && req.body.positionSeconds);
  if (!validUuid(viewerId) || !Number.isInteger(positionSeconds) || positionSeconds < 0 || positionSeconds > 86400) {
    return sendError(res, 400, "Некорректные данные просмотра.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(
      "WITH prior AS (" +
      " SELECT ws.id, ws.viewer_id, ws.episode_id, ws.watched_seconds, e.duration_seconds, " +
      " CASE WHEN NOW() - ws.last_heartbeat_at <= INTERVAL '60 seconds' " +
      " THEN LEAST(30,GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (NOW() - ws.last_heartbeat_at)))::int)) ELSE 0 END AS delta " +
      " FROM watch_sessions ws JOIN episodes e ON e.id = ws.episode_id " +
      " WHERE ws.id = $1 AND ws.viewer_id = $2 AND ws.finished_at IS NULL FOR UPDATE OF ws" +
      "), changed AS (" +
      " UPDATE watch_sessions ws SET watched_seconds = prior.watched_seconds + prior.delta, " +
      " last_position_seconds = LEAST($3, COALESCE(prior.duration_seconds,$3)), last_heartbeat_at = NOW(), " +
      " qualified_at = CASE WHEN prior.watched_seconds + prior.delta >= 30 THEN COALESCE(ws.qualified_at,NOW()) ELSE ws.qualified_at END " +
      " FROM prior WHERE ws.id = prior.id " +
      " RETURNING ws.id, ws.viewer_id, ws.episode_id, ws.watched_seconds, ws.last_position_seconds, ws.qualified_at, prior.delta, prior.duration_seconds" +
      ") SELECT * FROM changed",
      [req.params.id, viewerId, positionSeconds]
    );
    if (!updated.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Сеанс просмотра не найден или уже завершён."); }
    const sessionRow = updated.rows[0];
    const projectResult = await client.query(
      "SELECT s.project_id FROM episodes e JOIN seasons s ON s.id = e.season_id WHERE e.id = $1",
      [sessionRow.episode_id]
    );
    const projectId = projectResult.rows[0].project_id;
    const duration = sessionRow.duration_seconds;
    const completed = duration !== null &&
      sessionRow.last_position_seconds >= Math.max(0, duration - 3) &&
      sessionRow.watched_seconds >= Math.ceil(duration * 0.8);
    await client.query(
      "INSERT INTO watch_progress (viewer_id, episode_id, position_seconds, duration_seconds, completed_at) " +
      "VALUES ($1,$2,$3,$4,CASE WHEN $5 THEN NOW() ELSE NULL END) " +
      "ON CONFLICT (viewer_id, episode_id) DO UPDATE SET position_seconds = EXCLUDED.position_seconds, " +
      "duration_seconds = EXCLUDED.duration_seconds, updated_at = NOW(), " +
      "completed_at = CASE WHEN EXCLUDED.completed_at IS NOT NULL THEN COALESCE(watch_progress.completed_at,EXCLUDED.completed_at) ELSE watch_progress.completed_at END",
      [viewerId, sessionRow.episode_id, sessionRow.last_position_seconds, duration, completed]
    );
    let newQualifiedView = false;
    if (sessionRow.qualified_at) {
      const view = await client.query(
        "INSERT INTO episode_views (id, episode_id, viewer_id, watch_session_id, watched_seconds) " +
        "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (episode_id, viewer_id, view_date) DO NOTHING RETURNING id",
        [crypto.randomUUID(), sessionRow.episode_id, viewerId, sessionRow.id, sessionRow.watched_seconds]
      );
      newQualifiedView = view.rowCount > 0;
    }
    if (sessionRow.delta > 0 || newQualifiedView) {
      const addViews = Number(newQualifiedView);
      await client.query(
        "INSERT INTO episode_daily_stats (episode_id, stat_date, qualified_views, unique_viewers, watch_seconds) " +
        "VALUES ($1,CURRENT_DATE,$2,$2,$3) ON CONFLICT (episode_id, stat_date) DO UPDATE SET " +
        "qualified_views = episode_daily_stats.qualified_views + EXCLUDED.qualified_views, " +
        "unique_viewers = episode_daily_stats.unique_viewers + EXCLUDED.unique_viewers, " +
        "watch_seconds = episode_daily_stats.watch_seconds + EXCLUDED.watch_seconds",
        [sessionRow.episode_id, addViews, sessionRow.delta]
      );
      let projectUniqueViewers = 0;
      if (newQualifiedView) {
        const uniqueResult = await client.query(
          "INSERT INTO project_viewers_daily (project_id, viewer_id, stat_date) VALUES ($1,$2,CURRENT_DATE) " +
          "ON CONFLICT DO NOTHING RETURNING viewer_id",
          [projectId, viewerId]
        );
        projectUniqueViewers = uniqueResult.rowCount;
      }
      await client.query(
        "INSERT INTO project_daily_stats (project_id, stat_date, qualified_views, unique_viewers, watch_seconds) " +
        "VALUES ($1,CURRENT_DATE,$2,$3,$4) ON CONFLICT (project_id, stat_date) DO UPDATE SET " +
        "qualified_views = project_daily_stats.qualified_views + EXCLUDED.qualified_views, " +
        "unique_viewers = project_daily_stats.unique_viewers + EXCLUDED.unique_viewers, " +
        "watch_seconds = project_daily_stats.watch_seconds + EXCLUDED.watch_seconds",
        [projectId, addViews, projectUniqueViewers, sessionRow.delta]
      );
    }
    await client.query("COMMIT");
    res.json({
      watchedSeconds: sessionRow.watched_seconds,
      positionSeconds: sessionRow.last_position_seconds,
      qualifiedView: !!sessionRow.qualified_at,
      newViewCounted: newQualifiedView,
      completed
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally { client.release(); }
});

app.post("/api/public/watch-sessions/:id/finish", async function (req, res, next) {
  const viewerId = cleanText(req.body && req.body.viewerId, 50).toLowerCase();
  if (!validUuid(viewerId)) return sendError(res, 400, "Некорректный профиль зрителя.");
  try {
    const result = await pool.query(
      "UPDATE watch_sessions SET finished_at = NOW() WHERE id = $1 AND viewer_id = $2 AND finished_at IS NULL RETURNING id",
      [req.params.id, viewerId]
    );
    if (!result.rowCount) return sendError(res, 404, "Сеанс просмотра не найден.");
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.post("/api/admin/login", loginLimiter, requireCsrf, async function (req, res, next) {
  try {
    const email = cleanText(req.body && req.body.email, 254).toLowerCase();
    const password = req.body && typeof req.body.password === "string" ? req.body.password : "";
    if (!email || !password) return sendError(res, 400, "Введите почту и пароль.");
    const result = await pool.query("SELECT id, email, password_hash, role FROM admin_users WHERE email = $1", [email]);
    const admin = result.rows[0];
    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) return sendError(res, 401, "Неверная почта или пароль.");
    await new Promise(function (resolve, reject) {
      req.session.regenerate(function (error) { if (error) reject(error); else resolve(); });
    });
    req.session.adminId = admin.id;
    req.session.adminEmail = admin.email;
    req.session.adminRole = admin.role;
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    await pool.query("UPDATE admin_users SET last_login_at = NOW() WHERE id = $1", [admin.id]);
    res.json({ ok: true, email: admin.email, csrfToken: req.session.csrfToken });
  } catch (error) { next(error); }
});
app.get("/api/admin/me", requireAdmin, function (req, res) {
  res.json({ authenticated: true, email: req.session.adminEmail || "", role: req.session.adminRole || "admin" });
});
app.post("/api/admin/logout", requireAdmin, requireCsrf, function (req, res, next) {
  req.session.destroy(function (error) {
    if (error) return next(error);
    res.clearCookie("animix.sid", { httpOnly: true, secure: NODE_ENV === "production", sameSite: "lax" });
    res.json({ ok: true });
  });
});

app.get("/api/admin/projects", requireAdmin, async function (_req, res, next) {
  try {
    const sql = "SELECT p.*, " +
      "(SELECT COUNT(*)::int FROM episodes e JOIN seasons s ON s.id = e.season_id WHERE s.project_id = p.id AND e.is_published = TRUE) AS episode_count, " +
      "COALESCE((SELECT json_agg(json_build_object('id', s.id, 'season_number', s.season_number, 'title', s.title, 'episodes', " +
      "(SELECT COALESCE(json_agg(json_build_object('id', e.id, 'episode_number', e.episode_number, 'title', e.title, 'description', e.description, 'duration_seconds', e.duration_seconds, 'primary_language', e.primary_language, 'thumbnail_url', e.thumbnail_url, 'video_embed_url', e.video_embed_url, 'is_published', e.is_published, 'video_processing_status', e.video_processing_status, 'video_error_message', e.video_error_message, 'subtitle_tracks', (SELECT COALESCE(json_agg(json_build_object('id', st.id, 'language_code', st.language_code, 'label', st.label) ORDER BY st.sort_order), '[]'::json) FROM episode_subtitle_tracks st WHERE st.episode_id = e.id)) ORDER BY e.episode_number), '[]'::json) FROM episodes e WHERE e.season_id = s.id)) ORDER BY s.season_number) FROM seasons s WHERE s.project_id = p.id), '[]'::json) AS seasons " +
      "FROM projects p ORDER BY p.created_at DESC";
    const result = await pool.query(sql);
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});
app.post("/api/admin/projects", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    const title = cleanText(req.body && req.body.title, 160);
    const projectType = cleanText(req.body && req.body.projectType, 40);
    const description = cleanText(req.body && req.body.description, 5000);
    const ageRating = cleanText(req.body && req.body.ageRating, 4) || "0+";
    const releaseStatus = cleanText(req.body && req.body.releaseStatus, 30) || "in_development";
    const genres = parseGenres(req.body && req.body.genres);
    if (!title) return sendError(res, 400, "Укажите название.");
    if (!validProjectType(projectType)) return sendError(res, 400, "Выберите корректный тип проекта.");
    if (!["0+","6+","12+","16+","18+"].includes(ageRating)) return sendError(res, 400, "Некорректный возрастной рейтинг.");
    if (!["in_development","coming_soon","ongoing","completed"].includes(releaseStatus)) return sendError(res, 400, "Некорректный статус.");
    const baseSlug = transliterate(req.body && req.body.slug || title) || "project";
    let slug = baseSlug;
    for (let i = 2; ; i++) {
      const exists = await pool.query("SELECT 1 FROM projects WHERE slug = $1", [slug]);
      if (!exists.rowCount) break;
      slug = baseSlug + "-" + i;
    }
    const format = projectType === "vertical_series" ? "9:16" : "16:9";
    const coverUrl = safeUrl(req.body && req.body.coverUrl, false);
    const bannerUrl = safeUrl(req.body && req.body.bannerUrl, false);
    const result = await pool.query(
      "INSERT INTO projects (id, slug, title, description, project_type, video_format, genres, age_rating, release_status, cover_url, banner_url) " +
      "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, slug, title, project_type, video_format, is_published",
      [crypto.randomUUID(), slug, title, description, projectType, format, genres, ageRating, releaseStatus, coverUrl, bannerUrl]
    );
    res.status(201).json({ item: result.rows[0] });
  } catch (error) { next(error); }
});
app.patch("/api/admin/projects/:id", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  try {
    const beforeProject = await pool.query("SELECT is_published, published_at, cover_url, banner_url FROM projects WHERE id = $1", [req.params.id]);
    if (!beforeProject.rowCount) return sendError(res, 404, "Проект не найден.");
    const wasPublished = beforeProject.rows[0].is_published;
    const wasEverPublished = !!beforeProject.rows[0].published_at;
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "coverUrl") && req.body.coverUrl && !safeUrl(req.body.coverUrl, false)) return sendError(res, 400, "Укажите корректную HTTPS-ссылку на постер.");
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "bannerUrl") && req.body.bannerUrl && !safeUrl(req.body.bannerUrl, false)) return sendError(res, 400, "Укажите корректную HTTPS-ссылку на баннер.");
    if (req.body && req.body.ageRating && !["0+","6+","12+","16+","18+"].includes(req.body.ageRating)) return sendError(res, 400, "Некорректный возрастной рейтинг.");
    if (req.body && req.body.releaseStatus && !["in_development","coming_soon","ongoing","completed"].includes(req.body.releaseStatus)) return sendError(res, 400, "Некорректный статус.");
    const allowed = {
      title: ["title", function (v) { return cleanText(v, 160); }],
      description: ["description", function (v) { return cleanText(v, 5000); }],
      genres: ["genres", parseGenres],
      ageRating: ["age_rating", function (v) { return cleanText(v, 4); }],
      releaseStatus: ["release_status", function (v) { return cleanText(v, 30); }],
      coverUrl: ["cover_url", function (v) { return safeUrl(v, false); }],
      bannerUrl: ["banner_url", function (v) { return safeUrl(v, false); }],
      isPublished: ["is_published", function (v) { return v === true; }],
      isFeatured: ["is_featured", function (v) { return v === true; }],
      isArchived: ["is_archived", function (v) { return v === true; }]
    };
    const assignments = [];
    const values = [];
    for (const key of Object.keys(allowed)) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        values.push(allowed[key][1](req.body[key]));
        assignments.push(allowed[key][0] + " = $" + values.length);
        if (key === "isPublished" && values[values.length - 1] === true) assignments.push("published_at = COALESCE(published_at, NOW())");
      }
    }
    if (!assignments.length) return sendError(res, 400, "Нет полей для изменения.");
    assignments.push("updated_at = NOW()");
    values.push(req.params.id);
    const result = await pool.query(
      "UPDATE projects SET " + assignments.join(", ") + " WHERE id = $" + values.length +
      " RETURNING id, slug, title, is_published, is_archived",
      values
    );
    if (!result.rowCount) return sendError(res, 404, "Проект не найден.");
    if (!wasPublished && !wasEverPublished && result.rows[0].is_published) {
      await pool.query(
        "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
        "SELECT gen_random_uuid(), v.id, 'new_premieres', 'Новая премьера: ' || p.title, 'Проект уже доступен на ANIMIX.', '#details/' || p.slug " +
        "FROM viewer_profiles v CROSS JOIN projects p WHERE p.id = $1 AND v.status = 'active' " +
        "AND COALESCE((v.notification_preferences->>'new_premieres')::boolean, TRUE)",
        [req.params.id]
      );
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "coverUrl")) {
      const nextCover = req.body.coverUrl ? safeUrl(req.body.coverUrl, false) : null;
      if (beforeProject.rows[0].cover_url && beforeProject.rows[0].cover_url !== nextCover) await cleanupReplacedImage(beforeProject.rows[0].cover_url);
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "bannerUrl")) {
      const nextBanner = req.body.bannerUrl ? safeUrl(req.body.bannerUrl, false) : null;
      if (beforeProject.rows[0].banner_url && beforeProject.rows[0].banner_url !== nextBanner) await cleanupReplacedImage(beforeProject.rows[0].banner_url);
    }
    res.json({ item: result.rows[0] });
  } catch (error) { next(error); }
});
app.patch("/api/admin/seasons/:id", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    const allowed = {};
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "title")) {
      const title = cleanText(req.body.title, 120);
      if (!title) return sendError(res, 400, "Укажите название сезона.");
      allowed.title = title;
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "seasonNumber")) {
      const number = Number(req.body.seasonNumber);
      if (!Number.isInteger(number) || number < 1 || number > 100) return sendError(res, 400, "Номер сезона должен быть от 1 до 100.");
      allowed.season_number = number;
    }
    const keys = Object.keys(allowed);
    if (!keys.length) return sendError(res, 400, "Нет полей для изменения.");
    const assignments = keys.map((key,i)=>key+" = $"+(i+1));
    const values = keys.map(key=>allowed[key]);
    values.push(req.params.id);
    const result = await pool.query(
      "UPDATE seasons SET "+assignments.join(", ")+" WHERE id = $"+values.length+" RETURNING id, project_id, season_number, title",
      values
    );
    if (!result.rowCount) return sendError(res, 404, "Сезон не найден.");
    res.json({ item: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") return sendError(res, 409, "Такой номер сезона уже существует.");
    next(error);
  }
});

app.post("/api/admin/projects/:id/seasons", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    const seasonNumber = Number(req.body && req.body.seasonNumber);
    const title = cleanText(req.body && req.body.title, 120);
    if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100) return sendError(res, 400, "Укажите номер сезона от 1 до 100.");
    if (!title) return sendError(res, 400, "Укажите название сезона.");
    const project = await pool.query("SELECT project_type FROM projects WHERE id = $1", [req.params.id]);
    if (!project.rowCount) return sendError(res, 404, "Проект не найден.");
    const isFilm = project.rows[0].project_type === "feature_film" || project.rows[0].project_type === "short_film";
    if (isFilm && seasonNumber !== 1) return sendError(res, 400, "Для фильма используется один раздел «Фильм».");
    if (isFilm) {
      const existing = await pool.query("SELECT 1 FROM seasons WHERE project_id = $1", [req.params.id]);
      if (existing.rowCount) return sendError(res, 409, "Раздел фильма уже создан.");
    }
    const result = await pool.query(
      "INSERT INTO seasons (id, project_id, season_number, title) VALUES ($1,$2,$3,$4) RETURNING id, project_id, season_number, title",
      [crypto.randomUUID(), req.params.id, seasonNumber, title]
    );
    res.status(201).json({ item: result.rows[0] });
  } catch (error) {
    if (error.code === "23503") return sendError(res, 404, "Проект не найден.");
    if (error.code === "23505") return sendError(res, 409, "Такой сезон уже существует.");
    next(error);
  }
});
app.post("/api/admin/projects/:id/film", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  const title = cleanText(req.body && req.body.title, 160);
  const description = cleanText(req.body && req.body.description, 3000);
  const durationSeconds = req.body && req.body.durationSeconds !== "" && req.body.durationSeconds != null ? Number(req.body.durationSeconds) : null;
  if (!title) return sendError(res, 400, "Укажите название фильма.");
  if (durationSeconds !== null && (!Number.isInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 86400)) return sendError(res, 400, "Проверьте продолжительность.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const project = await client.query("SELECT project_type FROM projects WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!project.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Проект не найден."); }
    if (!["feature_film","short_film"].includes(project.rows[0].project_type)) {
      await client.query("ROLLBACK");
      return sendError(res, 400, "Для сериалов используйте сезоны и серии.");
    }
    const existing = await client.query("SELECT 1 FROM seasons WHERE project_id = $1", [req.params.id]);
    if (existing.rowCount) { await client.query("ROLLBACK"); return sendError(res, 409, "Раздел фильма уже существует."); }
    const seasonId = crypto.randomUUID();
    const episodeId = crypto.randomUUID();
    const season = await client.query(
      "INSERT INTO seasons (id, project_id, season_number, title) VALUES ($1,$2,1,'Фильм') RETURNING id, project_id, season_number, title",
      [seasonId, req.params.id]
    );
    const episode = await client.query(
      "INSERT INTO episodes (id, season_id, episode_number, title, description, duration_seconds, primary_language, is_published) VALUES ($1,$2,1,$3,$4,$5,'ru',FALSE) RETURNING id, season_id, episode_number, title, description, duration_seconds, is_published",
      [episodeId, seasonId, title, description, durationSeconds]
    );
    await client.query("COMMIT");
    res.status(201).json({ season: season.rows[0], episode: episode.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally { client.release(); }
});

app.post("/api/admin/seasons/:id/episodes", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    const episodeNumber = Number(req.body && req.body.episodeNumber);
    const title = cleanText(req.body && req.body.title, 160);
    const description = cleanText(req.body && req.body.description, 3000);
    const durationSeconds = req.body && req.body.durationSeconds !== "" && req.body.durationSeconds != null ? Number(req.body.durationSeconds) : null;
    const embedUrl = safeUrl(req.body && req.body.videoEmbedUrl, true);
    const thumbnailUrl = safeUrl(req.body && req.body.thumbnailUrl, false);
    const isPublished = !!(req.body && req.body.isPublished === true);
    if (!Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 10000) return sendError(res, 400, "Укажите номер серии.");
    if (!title) return sendError(res, 400, "Укажите название серии.");
    if (durationSeconds !== null && (!Number.isInteger(durationSeconds) || durationSeconds < 0)) return sendError(res, 400, "Проверьте продолжительность.");
    if (req.body && req.body.videoEmbedUrl && !embedUrl) return sendError(res, 400, "Нужна HTTPS-ссылка на плеер Kinescope.");
    if (isPublished && !embedUrl) return sendError(res, 400, "Сначала добавьте ссылку на видео Kinescope.");
    const seasonInfo = await pool.query("SELECT p.project_type FROM seasons s JOIN projects p ON p.id = s.project_id WHERE s.id = $1", [req.params.id]);
    if (!seasonInfo.rowCount) return sendError(res, 404, "Сезон не найден.");
    const film = seasonInfo.rows[0].project_type === "feature_film" || seasonInfo.rows[0].project_type === "short_film";
    if (film && episodeNumber !== 1) return sendError(res, 400, "У фильма используется одна основная версия.");
    if (film) {
      const existingFilmEpisode = await pool.query("SELECT 1 FROM episodes WHERE season_id = $1", [req.params.id]);
      if (existingFilmEpisode.rowCount) return sendError(res, 409, "Версия фильма уже добавлена. Измените ссылку у существующей записи.");
    }
    const result = await pool.query(
      "INSERT INTO episodes (id, season_id, episode_number, title, description, duration_seconds, video_provider, video_embed_url, thumbnail_url, is_published, published_at) " +
      "VALUES ($1,$2,$3,$4,$5,$6,'kinescope',$7,$8,$9,CASE WHEN $9 THEN NOW() ELSE NULL END) " +
      "RETURNING id, season_id, episode_number, title, video_embed_url, is_published",
      [crypto.randomUUID(), req.params.id, episodeNumber, title, description, durationSeconds, embedUrl, thumbnailUrl, isPublished]
    );
    res.status(201).json({ item: result.rows[0] });
  } catch (error) {
    if (error.code === "23503") return sendError(res, 404, "Сезон не найден.");
    if (error.code === "23505") return sendError(res, 409, "Такая серия уже существует.");
    next(error);
  }
});
app.patch("/api/admin/episodes/:id", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  try {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "durationSeconds")) {
      const duration = req.body.durationSeconds === null || req.body.durationSeconds === "" ? null : Number(req.body.durationSeconds);
      if (duration !== null && (!Number.isInteger(duration) || duration < 0 || duration > 86400)) return sendError(res, 400, "Продолжительность должна быть от 0 до 24 часов.");
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "thumbnailUrl") && req.body.thumbnailUrl && !safeUrl(req.body.thumbnailUrl, false)) return sendError(res, 400, "Укажите корректную HTTPS-ссылку на миниатюру.");
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "primaryLanguage") && !validLanguageCode(req.body.primaryLanguage)) {
      return sendError(res, 400, "Укажите корректный код языка, например ru или en-US.");
    }
    const existing = await pool.query(
      "SELECT e.video_embed_url, e.thumbnail_url, e.is_published, e.published_at, e.video_processing_status, s.project_id FROM episodes e JOIN seasons s ON s.id = e.season_id WHERE e.id = $1",
      [req.params.id]
    );
    if (!existing.rowCount) return sendError(res, 404, "Серия не найдена.");
    const wasPublished = existing.rows[0].is_published;
    const wasEverPublished = !!existing.rows[0].published_at;
    if (req.body && req.body.isPublished === true) {
      const hasVideoUpdate = Object.prototype.hasOwnProperty.call(req.body, "videoEmbedUrl");
      const candidate = hasVideoUpdate ? safeUrl(req.body.videoEmbedUrl, true) : existing.rows[0].video_embed_url;
      const isManualReplacement = hasVideoUpdate && !!candidate && candidate !== existing.rows[0].video_embed_url;
      if (!candidate) return sendError(res, 400, "Сначала добавьте видео Kinescope.");
      if (existing.rows[0].video_processing_status !== "ready" && !isManualReplacement) return sendError(res, 409, "Дождитесь окончания обработки видео.");
    }
    const allowed = {
      title: ["title", function (v) { return cleanText(v, 160); }],
      description: ["description", function (v) { return cleanText(v, 3000); }],
      durationSeconds: ["duration_seconds", function (v) { return v === null || v === "" ? null : Number(v); }],
      primaryLanguage: ["primary_language", function (v) { return cleanText(v, 20).toLowerCase(); }],
      videoEmbedUrl: ["video_embed_url", function (v) { return v ? safeUrl(v, true) : null; }],
      thumbnailUrl: ["thumbnail_url", function (v) { return safeUrl(v, false); }],
      isPublished: ["is_published", function (v) { return v === true; }]
    };
    const assignments = [];
    const values = [];
    for (const key of Object.keys(allowed)) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        const value = allowed[key][1](req.body[key]);
        if ((key === "videoEmbedUrl" && req.body[key] && !value) || (key === "thumbnailUrl" && req.body[key] && !value)) return sendError(res, 400, "Проверьте HTTPS-ссылку.");
        values.push(value);
        assignments.push(allowed[key][0] + " = $" + values.length);
        if (key === "videoEmbedUrl" && value !== existing.rows[0].video_embed_url) {
          assignments.push("provider_video_id = NULL");
          assignments.push("video_processing_status = 'ready'");
          assignments.push("video_error_message = NULL");
        }
        if (key === "isPublished" && value === true) assignments.push("published_at = COALESCE(published_at, NOW())");
      }
    }
    if (!assignments.length) return sendError(res, 400, "Нет полей для изменения.");
    assignments.push("updated_at = NOW()");
    values.push(req.params.id);
    const result = await pool.query(
      "UPDATE episodes SET " + assignments.join(", ") + " WHERE id = $" + values.length +
      " RETURNING id, title, is_published, video_embed_url",
      values
    );
    if (!result.rowCount) return sendError(res, 404, "Серия не найдена.");
    if (!wasPublished && !wasEverPublished && result.rows[0].is_published) {
      await pool.query(
        "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
        "SELECT gen_random_uuid(), v.id, 'followed_projects', 'Новая серия: ' || p.title, $2, '#watch/' || p.slug || '/' || $1 " +
        "FROM viewer_project_subscriptions sub JOIN viewer_profiles v ON v.id = sub.viewer_id " +
        "JOIN projects p ON p.id = sub.project_id WHERE sub.project_id = $3 AND v.status = 'active' " +
        "AND COALESCE((v.notification_preferences->>'followed_projects')::boolean, TRUE)",
        [req.params.id, result.rows[0].title, existing.rows[0].project_id]
      );
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "thumbnailUrl")) {
      const nextThumbnail = req.body.thumbnailUrl ? safeUrl(req.body.thumbnailUrl, false) : null;
      if (existing.rows[0].thumbnail_url && existing.rows[0].thumbnail_url !== nextThumbnail) await cleanupReplacedImage(existing.rows[0].thumbnail_url);
    }
    res.json({ item: result.rows[0] });
  } catch (error) { next(error); }
});
app.post("/api/admin/episodes/:id/video-upload", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  const apiToken = String(process.env.KINESCOPE_API_TOKEN || "").trim();
  const parentId = String(process.env.KINESCOPE_PARENT_ID || "").trim();
  if (!apiToken || !parentId) return sendError(res, 503, "Загрузка через Kinescope не настроена на сервере.");
  if (!validUuid(apiToken) || !validUuid(parentId)) return sendError(res, 503, "Проверьте серверные настройки Kinescope.");
  const length = Number(req.get("Upload-Length"));
  if (!Number.isSafeInteger(length) || length <= 0) return sendError(res, 400, "Не удалось определить размер файла.");
  const metadata = parseTusMetadata(req.get("Upload-Metadata"));
  const fileName = cleanText(metadata.filename, 240).replaceAll("\\", "_").replaceAll("/", "_").trim() || "video";
  const fileType = cleanText(metadata.filetype, 120).toLowerCase();
  if (!/\.(mp4|mov|m4v|mkv|webm|avi)$/i.test(fileName) && !fileType.startsWith("video/")) {
    return sendError(res, 415, "Выбери видеофайл (MP4, MOV, MKV, WebM или AVI).");
  }
  try {
    const episode = await pool.query(
      "SELECT e.id, e.title, e.description, e.is_published, e.video_processing_status, e.provider_video_id " +
      "FROM episodes e WHERE e.id = $1",
      [req.params.id]
    );
    if (!episode.rowCount) return sendError(res, 404, "Серия не найдена.");
    const current = episode.rows[0];
    if (current.is_published) return sendError(res, 409, "Сначала сними серию с публикации, затем загружай замену.");
    if (["uploading","processing","waiting"].includes(current.video_processing_status)) {
      return sendError(res, 409, "Для этой серии уже идёт загрузка или обработка видео.");
    }
    const init = await fetch("https://uploader.kinescope.io/v2/init", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        type: "video",
        parent_id: parentId,
        title: current.title,
        description: current.description || "",
        filename: fileName,
        filesize: length,
        client_ip: req.ip
      }),
      signal: AbortSignal.timeout(20000)
    });
    let payload = {};
    try { payload = await init.json(); } catch { /* provider returned a non-JSON response */ }
    if (!init.ok) {
      console.error("Kinescope upload initialization failed with HTTP", init.status);
      return sendError(res, 502, "Kinescope не выдал ссылку для загрузки. Проверь API-токен и ID проекта.");
    }
    const videoId = payload && payload.data && String(payload.data.id || "");
    const endpoint = payload && payload.data && String(payload.data.endpoint || "");
    let endpointUrl;
    try { endpointUrl = new URL(endpoint); } catch { endpointUrl = null; }
    if (!videoId || !endpointUrl || endpointUrl.protocol !== "https:" || !/(^|\.)kinescope\.io$/i.test(endpointUrl.hostname)) {
      console.error("Kinescope returned an invalid upload initialization payload.");
      return sendError(res, 502, "Kinescope вернул некорректную ссылку загрузки.");
    }
    const embedUrl = safeUrl("https://kinescope.io/" + encodeURIComponent(videoId), true);
    if (!embedUrl) return sendError(res, 502, "Не удалось сформировать ссылку видео.");
    await pool.query(
      "UPDATE episodes SET provider_video_id = $1, video_embed_url = $2, video_processing_status = 'uploading', " +
      "video_error_message = NULL, is_published = FALSE, updated_at = NOW() WHERE id = $3",
      [videoId, embedUrl, req.params.id]
    );
    res.set({
      "Location": endpointUrl.toString(),
      "Tus-Resumable": "1.0.0",
      "Access-Control-Expose-Headers": "Location",
      "Cache-Control": "no-store"
    });
    return res.status(201).end();
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return sendError(res, 504, "Kinescope не ответил вовремя. Повтори попытку.");
    next(error);
  }
});

app.post("/api/webhooks/kinescope", async function (req, res, next) {
  const expectedLogin = String(process.env.KINESCOPE_WEBHOOK_LOGIN || "");
  const expectedPassword = String(process.env.KINESCOPE_WEBHOOK_PASSWORD || "");
  if (!expectedLogin || !expectedPassword) return sendError(res, 503, "Webhook authentication is not configured.");
  const authorization = String(req.get("authorization") || "");
  const match = /^Basic\s+(.+)$/i.exec(authorization);
  if (!match) return sendError(res, 401, "Unauthorized.");
  let credentials = "";
  try { credentials = Buffer.from(match[1], "base64").toString("utf8"); } catch { return sendError(res, 401, "Unauthorized."); }
  const split = credentials.indexOf(":");
  if (split < 0 || !constantTimeEqual(credentials.slice(0, split), expectedLogin) ||
      !constantTimeEqual(credentials.slice(split + 1), expectedPassword)) {
    return sendError(res, 401, "Unauthorized.");
  }
  const event = req.body && req.body.event;
  const data = req.body && req.body.data;
  if (event !== "media.update.status" || !data || !data.id || !data.status) return res.status(200).json({ ok: true, ignored: true });
  const statusMap = {
    pending: "waiting",
    uploading: "uploading",
    "pre-processing": "processing",
    processing: "processing",
    done: "ready",
    error: "failed",
    aborted: "failed",
    suspended: "suspended"
  };
  const status = statusMap[String(data.status)];
  if (!status) return res.status(200).json({ ok: true, ignored: true });
  try {
    const result = await pool.query(
      "UPDATE episodes SET video_processing_status = $1, video_error_message = $2, " +
      "updated_at = NOW() WHERE provider_video_id = $3 RETURNING id",
      [status, status === "failed" ? cleanText(data.message, 1000) || "Ошибка обработки видео Kinescope." : null, String(data.id)]
    );
    res.json({ ok: true, updated: result.rowCount });
  } catch (error) { next(error); }
});

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  if (buffer.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff]))) return { ext: "jpg", mime: "image/jpeg" };
  if (buffer.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return { ext: "png", mime: "image/png" };
  if (buffer.subarray(0,6).toString("ascii") === "GIF87a" || buffer.subarray(0,6).toString("ascii") === "GIF89a") return { ext: "gif", mime: "image/gif" };
  if (buffer.subarray(0,4).toString("ascii") === "RIFF" && buffer.subarray(8,12).toString("ascii") === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (buffer.subarray(4,8).toString("ascii") === "ftyp" &&
      ["avif","avis"].includes(buffer.subarray(8,12).toString("ascii"))) return { ext: "avif", mime: "image/avif" };
  return null;
}

function getTimewebObjectKey(publicUrl) {
  if (!S3_PUBLIC_BASE_URL || typeof publicUrl !== "string") return null;
  const prefix = S3_PUBLIC_BASE_URL + "/";
  if (!publicUrl.startsWith(prefix)) return null;
  const encoded = publicUrl.slice(prefix.length).split("?")[0];
  try {
    const key = encoded.split("/").map(decodeURIComponent).join("/");
    return key && !key.split("/").some(part => part === "." || part === "..") ? key : null;
  } catch {
    return null;
  }
}

async function cleanupReplacedImage(publicUrl) {
  const objectKey = getTimewebObjectKey(publicUrl);
  if (!objectKey || !s3Client || !S3_BUCKET) return;
  try {
    const references = await pool.query(
      "SELECT EXISTS (SELECT 1 FROM projects WHERE cover_url = $1 OR banner_url = $1) " +
      "OR EXISTS (SELECT 1 FROM episodes WHERE thumbnail_url = $1) " +
      "OR EXISTS (SELECT 1 FROM news WHERE image_url = $1) AS is_referenced",
      [publicUrl]
    );
    if (references.rows[0] && references.rows[0].is_referenced) return;

    const asset = await pool.query(
      "SELECT id FROM media_assets WHERE storage_provider = 'timeweb_s3' AND bucket_name = $1 AND object_key = $2",
      [S3_BUCKET, objectKey]
    );
    if (!asset.rowCount) return;

    await s3Client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }));
    await pool.query("DELETE FROM media_assets WHERE id = $1", [asset.rows[0].id]);
  } catch (error) {
    // Cleanup must never undo a successful media replacement. A maintenance retry can handle failures.
    console.error("Previous image cleanup failed:", error && error.name ? error.name : "UnknownError");
  }
}

app.post("/api/admin/media/upload", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, imageUpload.single("file"), async function (req, res, next) {
  if (!s3Client || !S3_BUCKET || !S3_PUBLIC_BASE_URL) {
    return sendError(res, 503, "Хранилище изображений Timeweb S3 ещё не настроено на сервере.");
  }
  const file = req.file;
  if (!file) return sendError(res, 400, "Выбери изображение.");
  const detected = detectImageType(file.buffer);
  if (!detected) return sendError(res, 415, "Поддерживаются только настоящие JPEG, PNG, GIF, WebP и AVIF изображения.");

  const targetType = cleanText(req.body && req.body.targetType, 32);
  const targetId = cleanText(req.body && req.body.targetId, 50).toLowerCase();
  if (!validUuid(targetId) || !["project_cover","project_banner","episode_thumbnail","news_image"].includes(targetType)) {
    return sendError(res, 400, "Некорректная цель загрузки.");
  }

  let scope = "";
  if (targetType === "project_cover" || targetType === "project_banner") {
    const project = await pool.query("SELECT id, slug FROM projects WHERE id = $1", [targetId]);
    if (!project.rowCount) return sendError(res, 404, "Проект не найден.");
    scope = "projects/" + project.rows[0].slug + (targetType === "project_cover" ? "/cover" : "/banner");
  } else if (targetType === "episode_thumbnail") {
    const episode = await pool.query("SELECT id FROM episodes WHERE id = $1", [targetId]);
    if (!episode.rowCount) return sendError(res, 404, "Серия не найдена.");
    scope = "episodes/" + targetId + "/thumbnail";
  } else {
    const newsItem = await pool.query("SELECT id FROM news WHERE id = $1", [targetId]);
    if (!newsItem.rowCount) return sendError(res, 404, "Новость не найдена.");
    scope = "news/" + targetId + "/image";
  }

  const objectKey = "animix/" + scope + "/" + crypto.randomUUID() + "." + detected.ext;
  const checksum = crypto.createHash("sha256").update(file.buffer).digest("hex");
  const encodedKey = objectKey.split("/").map(encodeURIComponent).join("/");
  const publicUrl = S3_PUBLIC_BASE_URL + "/" + encodedKey;
  const mediaId = crypto.randomUUID();
  let objectUploaded = false;
  let previousUrl = null;
  let client = null;

  try {
    await s3Client.send(new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: objectKey,
      Body: file.buffer,
      ContentLength: file.size,
      ContentType: detected.mime,
      CacheControl: "public, max-age=31536000, immutable",
      Metadata: { "sha256": checksum }
    }));
    objectUploaded = true;

    // Acquire a database connection only after the network upload has completed.
    client = await pool.connect();
    await client.query("BEGIN");
    let current;
    if (targetType === "project_cover") {
      current = await client.query("SELECT cover_url AS current_url FROM projects WHERE id = $1 FOR UPDATE", [targetId]);
    } else if (targetType === "project_banner") {
      current = await client.query("SELECT banner_url AS current_url FROM projects WHERE id = $1 FOR UPDATE", [targetId]);
    } else if (targetType === "episode_thumbnail") {
      current = await client.query("SELECT thumbnail_url AS current_url FROM episodes WHERE id = $1 FOR UPDATE", [targetId]);
    } else {
      current = await client.query("SELECT image_url AS current_url FROM news WHERE id = $1 FOR UPDATE", [targetId]);
    }
    if (!current.rowCount) {
      const missing = new Error(targetType === "episode_thumbnail" ? "Серия не найдена." : targetType === "news_image" ? "Новость не найдена." : "Проект не найден.");
      missing.statusCode = 404;
      throw missing;
    }
    previousUrl = current.rows[0].current_url;

    await client.query(
      "INSERT INTO media_assets (id, storage_provider, bucket_name, object_key, public_url, original_filename, mime_type, size_bytes, checksum_sha256, uploaded_by) " +
      "VALUES ($1,'timeweb_s3',$2,$3,$4,$5,$6,$7,$8,$9)",
      [mediaId, S3_BUCKET, objectKey, publicUrl, cleanText(file.originalname, 240), detected.mime, file.size, checksum, req.session.adminId]
    );

    if (targetType === "project_cover") {
      await client.query("UPDATE projects SET cover_url = $1, updated_at = NOW() WHERE id = $2", [publicUrl, targetId]);
    } else if (targetType === "project_banner") {
      await client.query("UPDATE projects SET banner_url = $1, updated_at = NOW() WHERE id = $2", [publicUrl, targetId]);
    } else if (targetType === "episode_thumbnail") {
      await client.query("UPDATE episodes SET thumbnail_url = $1, updated_at = NOW() WHERE id = $2", [publicUrl, targetId]);
    } else {
      await client.query("UPDATE news SET image_url = $1, updated_at = NOW() WHERE id = $2", [publicUrl, targetId]);
    }

    await client.query("COMMIT");
    objectUploaded = false;
    if (previousUrl && previousUrl !== publicUrl) await cleanupReplacedImage(previousUrl);
    res.status(201).json({ item: { id: mediaId, url: publicUrl, objectKey, mimeType: detected.mime, sizeBytes: file.size } });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { /* transaction may already be closed */ }
    }
    if (objectUploaded) {
      try { await s3Client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey })); }
      catch (cleanupError) {
        console.error("Failed to remove incomplete image upload:", cleanupError && cleanupError.name ? cleanupError.name : "UnknownError");
      }
    }
    if (error.statusCode) return sendError(res, error.statusCode, error.message);
    console.error("Media upload failed:", error && error.name ? error.name : "UnknownError");
    next(error);
  } finally {
    if (client) client.release();
  }
});

app.post("/api/admin/episodes/:id/subtitles", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, subtitleUpload.single("file"), async function (req, res, next) {
  const language = cleanText(req.body && req.body.language, 12).toLowerCase();
  const description = cleanText(req.body && req.body.description, 160);
  const file = req.file;
  if (!/^[a-z]{2}$/i.test(language)) return sendError(res, 400, "Для субтитров укажи двухбуквенный код языка, например ru или en.");
  if (!file) return sendError(res, 400, "Выбери файл субтитров.");
  const extension = path.extname(file.originalname || "").toLowerCase();
  if (![".vtt",".srt"].includes(extension)) return sendError(res, 415, "Поддерживаются только файлы VTT и SRT.");
  if (file.buffer.includes(0)) return sendError(res, 415, "Файл субтитров должен быть текстовым.");
  const subtitleText = file.buffer.toString("utf8").replace(/^\uFEFF/, "");
  if (extension === ".vtt" && !/^WEBVTT(?:[ \t].*)?$/m.test(subtitleText.slice(0, 200))) {
    return sendError(res, 415, "Файл VTT должен начинаться с заголовка WEBVTT.");
  }
  if (extension === ".srt" && !/\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(subtitleText)) {
    return sendError(res, 415, "Файл SRT не содержит корректных временных меток.");
  }
  const apiToken = String(process.env.KINESCOPE_API_TOKEN || "").trim();
  if (!apiToken || !validUuid(apiToken)) return sendError(res, 503, "API-токен Kinescope не настроен на сервере.");
  try {
    const episode = await pool.query(
      "SELECT provider_video_id, video_processing_status FROM episodes WHERE id = $1",
      [req.params.id]
    );
    if (!episode.rowCount) return sendError(res, 404, "Серия не найдена.");
    if (!episode.rows[0].provider_video_id || episode.rows[0].video_processing_status !== "ready") {
      return sendError(res, 409, "Сначала загрузи видео и дождись окончания обработки.");
    }
    const form = new FormData();
    form.append("language", language);
    form.append("description", description || file.originalname);
    form.append("file", new Blob([file.buffer], { type: extension === ".vtt" ? "text/vtt" : "application/x-subrip" }), path.basename(file.originalname || ("subtitles"+extension)));
    const response = await fetch(
      "https://api.kinescope.io/v1/videos/" + encodeURIComponent(episode.rows[0].provider_video_id) + "/subtitles",
      { method: "POST", headers: { "Authorization": "Bearer " + apiToken }, body: form, signal: AbortSignal.timeout(60000) }
    );
    let payload = {};
    try { payload = await response.json(); } catch { /* malformed provider response */ }
    if (!response.ok || !payload.data || !payload.data.id) {
      console.error("Kinescope subtitle upload failed with HTTP", response.status);
      return sendError(res, 502, "Kinescope не смог обработать файл субтитров.");
    }
    const track = payload.data;
    const maxOrder = await pool.query(
      "SELECT COALESCE(MAX(sort_order),0)::int AS sort_order FROM episode_subtitle_tracks WHERE episode_id = $1",
      [req.params.id]
    );
    const result = await pool.query(
      "INSERT INTO episode_subtitle_tracks (id, episode_id, language_code, label, source_url, format, is_default, sort_order, provider_track_id, provider_status) " +
      "VALUES ($1,$2,$3,$4,$5,$6,FALSE,$7,$8,$9) RETURNING id, language_code, label, format, provider_status",
      [crypto.randomUUID(), req.params.id, track.language || language, description || file.originalname, track.url || "", extension.slice(1), (maxOrder.rows[0].sort_order || 0) + 1, String(track.id), "done"]
    );
    res.status(201).json({ item: result.rows[0] });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return sendError(res, 504, "Kinescope не ответил вовремя. Повтори загрузку.");
    next(error);
  }
});

app.delete("/api/admin/subtitles/:id", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  const apiToken = String(process.env.KINESCOPE_API_TOKEN || "").trim();
  try {
    const result = await pool.query(
      "SELECT st.id, st.provider_track_id, e.provider_video_id FROM episode_subtitle_tracks st " +
      "JOIN episodes e ON e.id = st.episode_id WHERE st.id = $1",
      [req.params.id]
    );
    if (!result.rowCount) return sendError(res, 404, "Дорожка субтитров не найдена.");
    const track = result.rows[0];
    if (track.provider_track_id && track.provider_video_id && (!apiToken || !validUuid(apiToken))) {
      return sendError(res, 503, "Для удаления дорожки требуется API-токен Kinescope.");
    }
    if (track.provider_track_id && track.provider_video_id && apiToken) {
      const remote = await fetch(
        "https://api.kinescope.io/v1/videos/" + encodeURIComponent(track.provider_video_id) + "/subtitles/" + encodeURIComponent(track.provider_track_id),
        { method: "DELETE", headers: { "Authorization": "Bearer " + apiToken }, signal: AbortSignal.timeout(20000) }
      );
      if (!remote.ok && remote.status !== 404) return sendError(res, 502, "Kinescope не смог удалить дорожку субтитров.");
    }
    await pool.query("DELETE FROM episode_subtitle_tracks WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return sendError(res, 504, "Kinescope не ответил вовремя.");
    next(error);
  }
});

app.post("/api/admin/news", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    const title = cleanText(req.body && req.body.title, 180);
    const body = cleanText(req.body && req.body.body, 10000);
    const imageUrl = safeUrl(req.body && req.body.imageUrl, false);
    const isPublished = !!(req.body && req.body.isPublished === true);
    if (!title || !body) return sendError(res, 400, "Укажите заголовок и текст новости.");
    const result = await pool.query(
      "INSERT INTO news (id, title, body, image_url, is_published, published_at) VALUES ($1,$2,$3,$4,$5,CASE WHEN $5 THEN NOW() ELSE NULL END) RETURNING id, title, is_published",
      [crypto.randomUUID(), title, body, imageUrl, isPublished]
    );
    if (isPublished) {
      await pool.query(
        "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
        "SELECT gen_random_uuid(), id, 'animix_news', 'Новости ANIMIX', $1, '/#home' " +
        "FROM viewer_profiles WHERE status = 'active' AND COALESCE((notification_preferences->>'animix_news')::boolean, TRUE)",
        [title]
      );
    }
    res.status(201).json({ item: result.rows[0] });
  } catch (error) { next(error); }
});
app.get("/api/admin/news", requireAdmin, requireRoles(["owner","admin","editor"]), async function (_req, res, next) {
  try {
    const result = await pool.query(
      "SELECT id, title, body, image_url, is_published, published_at, created_at, updated_at " +
      "FROM news ORDER BY created_at DESC LIMIT 100"
    );
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

app.patch("/api/admin/news/:id", requireAdmin, requireRoles(["owner","admin","editor"]), requireCsrf, async function (req, res, next) {
  const title = Object.prototype.hasOwnProperty.call(req.body || {}, "title")
    ? cleanText(req.body.title, 180) : null;
  const body = Object.prototype.hasOwnProperty.call(req.body || {}, "body")
    ? cleanText(req.body.body, 10000) : null;
  const imageUrlProvided = Object.prototype.hasOwnProperty.call(req.body || {}, "imageUrl");
  const imageUrl = imageUrlProvided
    ? (req.body.imageUrl ? safeUrl(req.body.imageUrl, false) : null) : null;
  const publishProvided = Object.prototype.hasOwnProperty.call(req.body || {}, "isPublished");
  const isPublished = publishProvided ? req.body.isPublished === true : null;

  if (title !== null && !title) return sendError(res, 400, "Заголовок новости не может быть пустым.");
  if (body !== null && !body) return sendError(res, 400, "Текст новости не может быть пустым.");
  if (imageUrlProvided && req.body.imageUrl && !imageUrl) return sendError(res, 400, "Укажите корректную HTTPS-ссылку на изображение.");
  if (publishProvided && typeof req.body.isPublished !== "boolean") return sendError(res, 400, "Некорректный статус публикации.");
  if (title === null && body === null && !imageUrlProvided && !publishProvided) {
    return sendError(res, 400, "Нет полей для изменения.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previous = await client.query(
      "SELECT id, title, body, image_url, is_published, published_at FROM news WHERE id = $1 FOR UPDATE",
      [req.params.id]
    );
    if (!previous.rowCount) {
      await client.query("ROLLBACK");
      return sendError(res, 404, "Новость не найдена.");
    }
    const before = previous.rows[0];
    const nextTitle = title === null ? before.title : title;
    const nextBody = body === null ? before.body : body;
    const nextImage = imageUrlProvided ? imageUrl : before.image_url;
    const nextPublished = publishProvided ? isPublished : before.is_published;

    const updated = await client.query(
      "UPDATE news SET title = $1, body = $2, image_url = $3, is_published = $4, " +
      "published_at = CASE WHEN $4 THEN COALESCE(published_at, NOW()) ELSE published_at END, updated_at = NOW() " +
      "WHERE id = $5 RETURNING id, title, body, image_url, is_published, published_at, updated_at",
      [nextTitle, nextBody, nextImage, nextPublished, req.params.id]
    );

    if (!before.is_published && !before.published_at && nextPublished) {
      await client.query(
        "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
        "SELECT gen_random_uuid(), id, 'animix_news', 'Новости ANIMIX', $1, '/#home' " +
        "FROM viewer_profiles WHERE status = 'active' AND COALESCE((notification_preferences->>'animix_news')::boolean, TRUE)",
        [nextTitle]
      );
    }
    await client.query(
      "INSERT INTO admin_audit_log (id, admin_id, action, target_type, target_id, before_data, after_data, ip_address, user_agent) " +
      "VALUES ($1,$2,'update_news','news',$3,$4::jsonb,$5::jsonb,$6,$7)",
      [
        crypto.randomUUID(), req.session.adminId, req.params.id,
        JSON.stringify({ title: before.title, isPublished: before.is_published, imageUrl: before.image_url }),
        JSON.stringify({ title: nextTitle, isPublished: nextPublished, imageUrl: nextImage }),
        req.ip, cleanText(req.get("user-agent"), 500)
      ]
    );
    await client.query("COMMIT");
    if (before.image_url && before.image_url !== nextImage) await cleanupReplacedImage(before.image_url);
    res.json({ item: updated.rows[0] });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* transaction may already be closed */ }
    next(error);
  } finally { client.release(); }
});

app.get("/api/admin/analytics/overview", requireAdmin, requireRoles(["owner","admin","analyst"]), async function (req, res, next) {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  try {
    const [daily, topProjects, totals] = await Promise.all([
      pool.query(
        "WITH calendar AS (SELECT generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day')::date AS stat_date) " +
        "SELECT c.stat_date, COALESCE(SUM(s.qualified_views),0)::bigint AS views, " +
        "COALESCE(SUM(s.unique_viewers),0)::bigint AS unique_viewers, COALESCE(SUM(s.watch_seconds),0)::bigint AS watch_seconds " +
        "FROM calendar c LEFT JOIN project_daily_stats s ON s.stat_date = c.stat_date " +
        "GROUP BY c.stat_date ORDER BY c.stat_date",
        [days]
      ),
      pool.query(
        "SELECT p.id, p.slug, p.title, COALESCE(SUM(s.qualified_views),0)::bigint AS views, " +
        "COALESCE(SUM(s.unique_viewers),0)::bigint AS unique_viewers, COALESCE(SUM(s.watch_seconds),0)::bigint AS watch_seconds " +
        "FROM projects p LEFT JOIN project_daily_stats s ON s.project_id = p.id AND s.stat_date >= CURRENT_DATE - ($1::int - 1) " +
        "WHERE p.is_archived = FALSE GROUP BY p.id ORDER BY views DESC, p.title ASC LIMIT 10",
        [days]
      ),
      pool.query(
        "SELECT " +
        "(SELECT COALESCE(SUM(qualified_views),0)::bigint FROM project_daily_stats WHERE stat_date >= CURRENT_DATE - ($1::int - 1)) AS views, " +
        "(SELECT COALESCE(SUM(watch_seconds),0)::bigint FROM project_daily_stats WHERE stat_date >= CURRENT_DATE - ($1::int - 1)) AS watch_seconds, " +
        "(SELECT COUNT(*)::int FROM comments WHERE moderation_status = 'pending') AS pending_comments, " +
        "(SELECT COUNT(*)::int FROM comment_reports WHERE status IN ('open','reviewing')) AS open_reports, " +
        "(SELECT COUNT(*)::int FROM viewer_profiles WHERE status = 'active' AND last_seen_at >= NOW() - INTERVAL '30 days') AS active_viewers",
        [days]
      )
    ]);
    res.json({
      periodDays: days,
      daily: daily.rows,
      topProjects: topProjects.rows,
      totals: totals.rows[0]
    });
  } catch (error) { next(error); }
});

app.get("/api/admin/moderation/comments", requireAdmin, async function (req, res, next) {
  try {
    const status = ["pending","published","rejected","hidden"].includes(req.query.status) ? req.query.status : "pending";
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const result = await pool.query(
      "SELECT c.id, c.project_id, c.episode_id, c.parent_id, c.body, c.moderation_status, c.created_at, " +
      "p.title AS project_title, p.slug AS project_slug, COALESCE(v.display_name,'Гость') AS author " +
      "FROM comments c JOIN projects p ON p.id = c.project_id LEFT JOIN viewer_profiles v ON v.id = c.viewer_id " +
      "WHERE c.moderation_status = $1 ORDER BY c.created_at ASC LIMIT $2",
      [status, limit]
    );
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

app.patch("/api/admin/moderation/comments/:id", requireAdmin, requireRoles(["owner","admin","moderator"]), requireCsrf, async function (req, res, next) {
  const status = cleanText(req.body && req.body.status, 20);
  const note = cleanText(req.body && req.body.note, 1000);
  if (!["published","rejected","hidden"].includes(status)) return sendError(res, 400, "Недопустимый статус комментария.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previous = await client.query(
      "SELECT c.id, c.project_id, c.moderation_status, c.created_at, c.parent_id, c.viewer_id, c.body, p.slug " +
      "FROM comments c JOIN projects p ON p.id = c.project_id WHERE c.id = $1 FOR UPDATE OF c",
      [req.params.id]
    );
    if (!previous.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Комментарий не найден."); }
    const before = previous.rows[0];
    const updated = await client.query(
      "UPDATE comments SET moderation_status = $1, moderated_by = $2, moderation_note = $3, moderated_at = NOW(), updated_at = NOW() " +
      "WHERE id = $4 RETURNING id, project_id, moderation_status",
      [status, req.session.adminId, note || null, req.params.id]
    );
    const wasPublic = before.moderation_status === "published";
    const isPublic = status === "published";
    if (wasPublic !== isPublic) {
      const delta = isPublic ? 1 : -1;
      await client.query(
        "INSERT INTO project_daily_stats (project_id, stat_date, comments) VALUES ($1,$2,GREATEST($3,0)) " +
        "ON CONFLICT (project_id, stat_date) DO UPDATE SET comments = GREATEST(0, project_daily_stats.comments + $3)",
        [before.project_id, before.created_at.toISOString().slice(0,10), delta]
      );
    }
    if (!wasPublic && isPublic && before.parent_id && before.viewer_id) {
      const parentOwner = await client.query(
        "SELECT parent.viewer_id FROM comments child JOIN comments parent ON parent.id = child.parent_id " +
        "WHERE child.id = $1 AND parent.viewer_id IS NOT NULL",
        [req.params.id]
      );
      const targetViewer = parentOwner.rows[0] && parentOwner.rows[0].viewer_id;
      if (targetViewer && targetViewer !== before.viewer_id) {
        await client.query(
          "INSERT INTO viewer_notifications (id, viewer_id, category, title, body, target_url) " +
          "SELECT $1,v.id,'comment_replies','Новый ответ на комментарий',$3,$4 FROM viewer_profiles v " +
          "WHERE v.id = $2 AND COALESCE((v.notification_preferences->>'comment_replies')::boolean, TRUE)",
          [crypto.randomUUID(), targetViewer, before.body.slice(0, 180), "/#details/" + before.slug]
        );
      }
    }
    await client.query(
      "INSERT INTO moderation_actions (id, moderator_id, target_type, target_id, action, note) VALUES ($1,$2,'comment',$3,$4,$5)",
      [crypto.randomUUID(), req.session.adminId, req.params.id, status === "published" ? "approve" : status === "hidden" ? "hide" : "reject", note || null]
    );
    await client.query(
      "INSERT INTO admin_audit_log (id, admin_id, action, target_type, target_id, before_data, after_data, ip_address, user_agent) " +
      "VALUES ($1,$2,'moderate_comment','comment',$3,$4::jsonb,$5::jsonb,$6,$7)",
      [crypto.randomUUID(), req.session.adminId, req.params.id, JSON.stringify({ status: before.moderation_status }), JSON.stringify({ status }), req.ip, cleanText(req.get("user-agent"), 500)]
    );
    await client.query("COMMIT");
    res.json({ item: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally { client.release(); }
});

app.get("/api/admin/moderation/reports", requireAdmin, async function (_req, res, next) {
  try {
    const result = await pool.query(
      "SELECT r.id, r.reason, r.status, r.created_at, c.id AS comment_id, c.body, c.moderation_status, " +
      "p.title AS project_title, COALESCE(v.display_name,'Гость') AS reporter " +
      "FROM comment_reports r JOIN comments c ON c.id = r.comment_id " +
      "JOIN projects p ON p.id = c.project_id LEFT JOIN viewer_profiles v ON v.id = r.viewer_id " +
      "WHERE r.status IN ('open','reviewing') ORDER BY r.created_at ASC LIMIT 100"
    );
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

app.patch("/api/admin/moderation/reports/:id", requireAdmin, requireRoles(["owner","admin","moderator"]), requireCsrf, async function (req, res, next) {
  const status = cleanText(req.body && req.body.status, 20);
  const action = cleanText(req.body && req.body.action, 30) || "none";
  if (!["reviewing","resolved","dismissed"].includes(status)) return sendError(res, 400, "Недопустимый статус жалобы.");
  if (!["none","hide_comment"].includes(action)) return sendError(res, 400, "Недопустимое действие.");
  if (action === "hide_comment" && status !== "resolved") return sendError(res, 400, "Для скрытия комментария закройте жалобу как решённую.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const report = await client.query(
      "SELECT r.id, r.status, c.id AS comment_id, c.project_id, c.moderation_status, c.created_at " +
      "FROM comment_reports r JOIN comments c ON c.id = r.comment_id WHERE r.id = $1 FOR UPDATE OF r,c",
      [req.params.id]
    );
    if (!report.rowCount) { await client.query("ROLLBACK"); return sendError(res, 404, "Жалоба не найдена."); }
    const before = report.rows[0];
    await client.query(
      "UPDATE comment_reports SET status = $1, handled_by = $2, handled_at = CASE WHEN $1 IN ('resolved','dismissed') THEN NOW() ELSE handled_at END WHERE id = $3",
      [status, req.session.adminId, req.params.id]
    );
    if (action === "hide_comment" && before.moderation_status !== "hidden") {
      await client.query(
        "UPDATE comments SET moderation_status = 'hidden', moderated_by = $1, moderation_note = 'Скрыто по жалобе зрителя', moderated_at = NOW(), updated_at = NOW() WHERE id = $2",
        [req.session.adminId, before.comment_id]
      );
      if (before.moderation_status === "published") {
        await client.query(
          "INSERT INTO project_daily_stats (project_id, stat_date, comments) VALUES ($1,$2,0) " +
          "ON CONFLICT (project_id, stat_date) DO UPDATE SET comments = GREATEST(0, project_daily_stats.comments - 1)",
          [before.project_id, before.created_at.toISOString().slice(0,10)]
        );
      }
      await client.query(
        "INSERT INTO moderation_actions (id, moderator_id, target_type, target_id, action, note) VALUES ($1,$2,'comment',$3,'hide','Скрыто по жалобе зрителя')",
        [crypto.randomUUID(), req.session.adminId, before.comment_id]
      );
    }
    if (status === "resolved" || status === "dismissed") {
      await client.query(
        "INSERT INTO moderation_actions (id, moderator_id, target_type, target_id, action) VALUES ($1,$2,'report',$3,$4)",
        [crypto.randomUUID(), req.session.adminId, req.params.id, status === "resolved" ? "resolve_report" : "dismiss_report"]
      );
    }
    await client.query(
      "INSERT INTO admin_audit_log (id, admin_id, action, target_type, target_id, before_data, after_data, ip_address, user_agent) " +
      "VALUES ($1,$2,'moderate_report','report',$3,$4::jsonb,$5::jsonb,$6,$7)",
      [crypto.randomUUID(), req.session.adminId, req.params.id, JSON.stringify({ status: before.status, commentStatus: before.moderation_status }), JSON.stringify({ status, action }), req.ip, cleanText(req.get("user-agent"), 500)]
    );
    await client.query("COMMIT");
    res.json({ item: { id: req.params.id, status, action } });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally { client.release(); }
});

function sendStatic(res, file) {
  const target = path.join(__dirname, file);
  if (!fs.existsSync(target)) return res.status(404).send("Not found");
  res.sendFile(target);
}
app.get("/", function (_req, res) { sendStatic(res, "index.html"); });
app.get("/index.html", function (_req, res) { sendStatic(res, "index.html"); });
app.get("/admin.html", function (_req, res) { sendStatic(res, "admin.html"); });
app.get("/manifest.webmanifest", function (_req, res) { res.type("application/manifest+json"); sendStatic(res, "manifest.webmanifest"); });
app.get("/sw.js", function (_req, res) { res.type("application/javascript"); sendStatic(res, "sw.js"); });
app.get("/icon.svg", function (_req, res) { res.type("image/svg+xml"); sendStatic(res, "icon.svg"); });

app.use(function (error, _req, res, _next) {
  if (res.headersSent) return;
  if (error && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Файл превышает допустимый размер: изображения до 10 МБ, субтитры до 5 МБ." });
  }
  if (error && error.name === "MulterError") {
    return res.status(400).json({ error: "Не удалось принять файл субтитров. Проверь формат и размер." });
  }
  console.error(error);
  res.status(500).json({ error: "Внутренняя ошибка сервера." });
});

async function start() {
  if (!DATABASE_URL) throw new Error("DATABASE_URL не задана.");
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET должна содержать не менее 32 символов.");
  await ensureSchema();
  app.listen(PORT, "0.0.0.0", function () { console.log("ANIMIX API listening on " + PORT); });
}
start().catch(function (error) {
  console.error("Не удалось запустить ANIMIX:", error);
  process.exit(1);
});
