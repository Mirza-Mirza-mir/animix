"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const failures = [];

function read(relativePath) {
  const fullPath = path.join(root, relativePath);
  if (!fs.existsSync(fullPath)) {
    failures.push("Missing required file: " + relativePath);
    return "";
  }
  return fs.readFileSync(fullPath, "utf8");
}

function checkJavaScript(relativePath, source) {
  if (!source) return;
  try {
    new vm.Script(source, { filename: relativePath });
    console.log("OK JS  " + relativePath);
  } catch (error) {
    failures.push(relativePath + ": " + error.message);
  }
}

function checkInlineScript(relativePath, html) {
  const marker = "<script>\n(function(){";
  const start = html.indexOf(marker);
  const end = html.lastIndexOf("</script>");
  if (start < 0 || end <= start) {
    failures.push(relativePath + ": inline application script not found");
    return;
  }
  checkJavaScript(relativePath + " (inline)", html.slice(start + "<script>\n".length, end));
}

function checkJson(relativePath, source) {
  if (!source) return;
  try {
    JSON.parse(source);
    console.log("OK JSON " + relativePath);
  } catch (error) {
    failures.push(relativePath + ": " + error.message);
  }
}

const server = read("server.js");
const index = read("index.html");
const admin = read("admin.html");
const worker = read("sw.js");
const pkgText = read("package.json");
const manifest = read("manifest.webmanifest");

checkJavaScript("server.js", server);
checkInlineScript("index.html", index);
checkInlineScript("admin.html", admin);
checkJavaScript("sw.js", worker);
checkJson("package.json", pkgText);
checkJson("manifest.webmanifest", manifest);

const pkg = pkgText ? JSON.parse(pkgText) : {};
if (pkg.engines && !String(pkg.engines.node || "").includes("22")) {
  failures.push("package.json: Node.js 22 must remain the production runtime.");
}
if (!pkg.dependencies || !pkg.dependencies.pg || !pkg.dependencies["@aws-sdk/client-s3"]) {
  failures.push("package.json: PostgreSQL and S3 SDK dependencies are required.");
}
if (!pkg.dependencies || !pkg.dependencies.multer) {
  failures.push("package.json: Multer is required for validated image/subtitle uploads.");
}

const migrationsDir = path.join(root, "migrations");
if (!fs.existsSync(migrationsDir)) {
  failures.push("migrations/: directory is missing");
} else {
  const names = fs.readdirSync(migrationsDir).filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
  if (names.length < 2) failures.push("migrations/: expected at least the core and viewer-platform migrations");
  if (names.length !== 2 || names[0] !== "001_core.sql" || names[1] !== "002_viewer_platform.sql") {
    failures.push("migrations/: unexpected migration sequence: " + names.join(", "));
  }
  console.log("OK SQL filenames " + names.join(", "));
}

const requiredServerFeatures = [
  "async function runMigrations()",
  "pg_advisory_xact_lock",
  "/api/public/watch-sessions",
  "/api/public/projects/:slug/comments",
  "/api/admin/moderation/comments",
  "/api/admin/analytics/overview",
  "/api/admin/media/upload",
  "DeleteObjectCommand",
  "cleanupReplacedImage",
  "app.get(\"/api/public/news\"",
  "items.rowCount < total",
  "app.get(\"/api/admin/news\"",
  "app.patch(\"/api/admin/news/:id\"",
  "app.patch(\"/api/admin/projects/:id\", requireAdmin, requireRoles([\"owner\",\"admin\",\"editor\"])",
  "app.patch(\"/api/admin/episodes/:id\", requireAdmin, requireRoles([\"owner\",\"admin\",\"editor\"])",
  "before.image_url && before.image_url !== nextImage",
  "SELECT cover_url AS current_url FROM projects WHERE id = $1 FOR UPDATE",
  "SELECT thumbnail_url AS current_url FROM episodes WHERE id = $1 FOR UPDATE",
  "SELECT image_url AS current_url FROM news WHERE id = $1 FOR UPDATE",
  "UPDATE news SET image_url = $1, updated_at = NOW() WHERE id = $2",
  "/api/admin/episodes/:id/video-upload",
  "/api/admin/episodes/:id/subtitles"
];
for (const feature of requiredServerFeatures) {
  if (!server.includes(feature)) failures.push("server.js: missing expected feature " + feature);
}

const requiredFrontendFeatures = [
  "onKinescopeIframeAPIReady",
  "data-season-select",
  "function newsPage()",
  "function loadNewsArchive(reset,query)",
  'id="newsArchiveSearchForm"',
  'data-action="moreNews"',
  "autoNextNotice",
  "loadNotifications",
  "loadRemoteComments"
];
for (const feature of requiredFrontendFeatures) {
  if (!index.includes(feature)) failures.push("index.html: missing expected feature " + feature);
}

const requiredAdminFeatures = [
  'data-image-upload="project_cover"',
  'data-image-upload="project_banner"',
  'data-image-upload="episode_thumbnail"',
  'data-image-upload="news_image"',
  "function openProjectEditor(p)",
  "data-upload-video",
  "function setMediaPreview",
  'id="editCoverPreview"',
  'id="editBannerPreview"',
  'id="editEpisodeThumbnailPreview"',
  'id="newsImagePreview"',
  'id="editNewsImagePreview"',
  "id=\"newsList\"",
  "id=\"editNewsForm\"",
  "async function loadNews()",
  "data-toggle-news"
];
for (const feature of requiredAdminFeatures) {
  if (!admin.includes(feature)) failures.push("admin.html: missing expected feature " + feature);
}
if (admin.includes('btn secondary" <button')) {
  failures.push("admin.html: malformed nested button markup in the episode list");
}

if (failures.length) {
  console.error("\nValidation failed:");
  for (const failure of failures) console.error(" - " + failure);
  process.exitCode = 1;
} else {
  console.log("\nANIMIX source validation passed.");
}
