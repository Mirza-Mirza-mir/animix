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
      scriptSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'"],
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
function requireAdmin(req, res, next) {
  if (!req.session || !req.session.adminId) return sendError(res, 401, "Требуется вход администратора.");
  next();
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
    .filter(function (name) { return /^\\d+_[a-z0-9_-]+\\.sql$/i.test(name); })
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
  const count = await pool.query("SELECT COUNT(*)::int AS count FROM admin_users");
  if (count.rows[0].count === 0) {
    if (!ADMIN_EMAIL || ADMIN_PASSWORD.length < 14) {
      console.warn("Первый администратор не создан: задайте ADMIN_EMAIL и ADMIN_PASSWORD (не менее 14 символов) в переменных окружения.");
      return;
    }
    const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);
    await pool.query(
      "INSERT INTO admin_users (id, email, password_hash) VALUES ($1, $2, $3)",
      [crypto.randomUUID(), ADMIN_EMAIL, hash]
    );
    console.log("Первый администратор создан.");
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
    const sql = "SELECT p.id, p.slug, p.title, p.description, p.project_type, p.video_format, p.genres, p.age_rating, p.release_status, p.cover_url, p.banner_url, p.is_featured, p.created_at, COUNT(e.id) FILTER (WHERE e.is_published)::int AS episode_count " +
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
    res.json(Object.assign({}, project, { seasons: seasons.rows }));
  } catch (error) { next(error); }
});
app.get("/api/public/news", async function (_req, res, next) {
  try {
    const result = await pool.query("SELECT id, title, body, image_url, published_at FROM news WHERE is_published = TRUE ORDER BY published_at DESC LIMIT 20");
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

app.post("/api/admin/login", loginLimiter, requireCsrf, async function (req, res, next) {
  try {
    const email = cleanText(req.body && req.body.email, 254).toLowerCase();
    const password = req.body && typeof req.body.password === "string" ? req.body.password : "";
    if (!email || !password) return sendError(res, 400, "Введите почту и пароль.");
    const result = await pool.query("SELECT id, email, password_hash FROM admin_users WHERE email = $1", [email]);
    const admin = result.rows[0];
    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) return sendError(res, 401, "Неверная почта или пароль.");
    await new Promise(function (resolve, reject) {
      req.session.regenerate(function (error) { if (error) reject(error); else resolve(); });
    });
    req.session.adminId = admin.id;
    req.session.adminEmail = admin.email;
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    await pool.query("UPDATE admin_users SET last_login_at = NOW() WHERE id = $1", [admin.id]);
    res.json({ ok: true, email: admin.email, csrfToken: req.session.csrfToken });
  } catch (error) { next(error); }
});
app.get("/api/admin/me", requireAdmin, function (req, res) {
  res.json({ authenticated: true, email: req.session.adminEmail || "" });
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
      "(SELECT COALESCE(json_agg(json_build_object('id', e.id, 'episode_number', e.episode_number, 'title', e.title, 'video_embed_url', e.video_embed_url, 'is_published', e.is_published) ORDER BY e.episode_number), '[]'::json) FROM episodes e WHERE e.season_id = s.id)) ORDER BY s.season_number) FROM seasons s WHERE s.project_id = p.id), '[]'::json) AS seasons " +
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
app.patch("/api/admin/projects/:id", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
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
    res.json({ item: result.rows[0] });
  } catch (error) { next(error); }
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
app.patch("/api/admin/episodes/:id", requireAdmin, requireCsrf, async function (req, res, next) {
  try {
    if (req.body && req.body.isPublished === true) {
      const existing = await pool.query("SELECT video_embed_url FROM episodes WHERE id = $1", [req.params.id]);
      if (!existing.rowCount) return sendError(res, 404, "Серия не найдена.");
      const candidate = Object.prototype.hasOwnProperty.call(req.body, "videoEmbedUrl") ? safeUrl(req.body.videoEmbedUrl, true) : existing.rows[0].video_embed_url;
      if (!candidate) return sendError(res, 400, "Сначала добавьте ссылку на видео Kinescope.");
    }
    const allowed = {
      title: ["title", function (v) { return cleanText(v, 160); }],
      description: ["description", function (v) { return cleanText(v, 3000); }],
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
    res.json({ item: result.rows[0] });
  } catch (error) { next(error); }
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
    res.status(201).json({ item: result.rows[0] });
  } catch (error) { next(error); }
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
  console.error(error);
  if (res.headersSent) return;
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
