-- ANIMIX platform features: viewers, engagement, playback analytics, moderation and localization.
-- This migration is additive and safe to apply to the existing prototype database.

ALTER TABLE admin_users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_users_role_check') THEN
    ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check
      CHECK (role IN ('owner','admin','moderator','editor','analyst'));
  END IF;
END $$;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS original_title TEXT,
  ADD COLUMN IF NOT EXISTS primary_language TEXT NOT NULL DEFAULT 'ru',
  ADD COLUMN IF NOT EXISTS country_code CHAR(2),
  ADD COLUMN IF NOT EXISTS poster_alt TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

ALTER TABLE seasons
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

ALTER TABLE episodes
  ADD COLUMN IF NOT EXISTS primary_language TEXT NOT NULL DEFAULT 'ru',
  ADD COLUMN IF NOT EXISTS provider_video_id TEXT,
  ADD COLUMN IF NOT EXISTS video_processing_status TEXT NOT NULL DEFAULT 'ready',
  ADD COLUMN IF NOT EXISTS video_error_message TEXT,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'episodes_video_processing_status_check') THEN
    ALTER TABLE episodes ADD CONSTRAINT episodes_video_processing_status_check
      CHECK (video_processing_status IN ('waiting','uploading','processing','ready','failed','suspended'));
  END IF;
END $$;

-- Anonymous, device-scoped viewers. Registration remains optional.
CREATE TABLE IF NOT EXISTS viewer_profiles (
  id UUID PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT 'Зритель',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','deleted')),
  notification_preferences JSONB NOT NULL DEFAULT '{"new_premieres":true,"followed_projects":true,"animix_news":true,"comment_replies":true}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS viewer_profiles_last_seen_idx ON viewer_profiles (last_seen_at DESC);

-- Project subscriptions power release notifications.
CREATE TABLE IF NOT EXISTS viewer_project_subscriptions (
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, project_id)
);
CREATE INDEX IF NOT EXISTS viewer_project_subscriptions_project_idx ON viewer_project_subscriptions (project_id);

CREATE TABLE IF NOT EXISTS viewer_notifications (
  id UUID PRIMARY KEY,
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('new_premieres','followed_projects','animix_news','comment_replies','system')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  target_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS viewer_notifications_inbox_idx ON viewer_notifications (viewer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS viewer_notifications_unread_idx ON viewer_notifications (viewer_id, created_at DESC) WHERE read_at IS NULL;

-- Comments may belong to a whole project or a specific episode; replies remain in the same thread.
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id UUID REFERENCES episodes(id) ON DELETE CASCADE,
  viewer_id UUID REFERENCES viewer_profiles(id) ON DELETE SET NULL,
  parent_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 3000),
  moderation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('pending','published','rejected','hidden')),
  moderated_by UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  moderation_note TEXT,
  moderated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX IF NOT EXISTS comments_project_public_idx ON comments (project_id, created_at DESC) WHERE moderation_status = 'published';
CREATE INDEX IF NOT EXISTS comments_episode_public_idx ON comments (episode_id, created_at DESC) WHERE moderation_status = 'published';
CREATE INDEX IF NOT EXISTS comments_moderation_queue_idx ON comments (moderation_status, created_at ASC);
CREATE INDEX IF NOT EXISTS comments_parent_idx ON comments (parent_id, created_at ASC);

CREATE OR REPLACE FUNCTION animix_validate_comment_scope() RETURNS trigger AS $$
DECLARE
  episode_project UUID;
  parent_project UUID;
  parent_episode UUID;
BEGIN
  IF NEW.episode_id IS NOT NULL THEN
    SELECT s.project_id INTO episode_project
    FROM episodes e JOIN seasons s ON s.id = e.season_id
    WHERE e.id = NEW.episode_id;
    IF episode_project IS NULL OR episode_project <> NEW.project_id THEN
      RAISE EXCEPTION 'Comment episode must belong to the selected project';
    END IF;
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    SELECT project_id, episode_id INTO parent_project, parent_episode
    FROM comments WHERE id = NEW.parent_id;
    IF parent_project IS NULL OR parent_project <> NEW.project_id
       OR parent_episode IS DISTINCT FROM NEW.episode_id THEN
      RAISE EXCEPTION 'Comment reply must stay in the same project and episode thread';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS comments_scope_guard ON comments;
CREATE TRIGGER comments_scope_guard
  BEFORE INSERT OR UPDATE OF project_id, episode_id, parent_id ON comments
  FOR EACH ROW EXECUTE FUNCTION animix_validate_comment_scope();

CREATE TABLE IF NOT EXISTS comment_reports (
  id UUID PRIMARY KEY,
  comment_id UUID NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  handled_by UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  handled_at TIMESTAMPTZ,
  UNIQUE (comment_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS comment_reports_queue_idx ON comment_reports (status, created_at ASC);

CREATE TABLE IF NOT EXISTS viewer_project_reactions (
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL DEFAULT 'like' CHECK (reaction IN ('like','dislike')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, project_id)
);
CREATE INDEX IF NOT EXISTS viewer_project_reactions_project_idx ON viewer_project_reactions (project_id, reaction);

CREATE TABLE IF NOT EXISTS viewer_episode_reactions (
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL DEFAULT 'like' CHECK (reaction IN ('like','dislike')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, episode_id)
);
CREATE INDEX IF NOT EXISTS viewer_episode_reactions_episode_idx ON viewer_episode_reactions (episode_id, reaction);

CREATE TABLE IF NOT EXISTS viewer_comment_reactions (
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  comment_id UUID NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL DEFAULT 'like' CHECK (reaction IN ('like','dislike')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, comment_id)
);
CREATE INDEX IF NOT EXISTS viewer_comment_reactions_comment_idx ON viewer_comment_reactions (comment_id, reaction);

-- The API records periodic server-side heartbeats. A qualified view is written only after 30 seconds.
CREATE TABLE IF NOT EXISTS watch_sessions (
  id UUID PRIMARY KEY,
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  watched_seconds INTEGER NOT NULL DEFAULT 0 CHECK (watched_seconds >= 0),
  last_position_seconds INTEGER NOT NULL DEFAULT 0 CHECK (last_position_seconds >= 0),
  qualified_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS watch_sessions_viewer_idx ON watch_sessions (viewer_id, started_at DESC);
CREATE INDEX IF NOT EXISTS watch_sessions_episode_idx ON watch_sessions (episode_id, started_at DESC);
CREATE INDEX IF NOT EXISTS watch_sessions_active_idx ON watch_sessions (last_heartbeat_at) WHERE finished_at IS NULL;

CREATE TABLE IF NOT EXISTS episode_views (
  id UUID PRIMARY KEY,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  watch_session_id UUID NOT NULL REFERENCES watch_sessions(id) ON DELETE CASCADE,
  view_date DATE NOT NULL DEFAULT CURRENT_DATE,
  watched_seconds INTEGER NOT NULL CHECK (watched_seconds >= 30),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (episode_id, viewer_id, view_date)
);
CREATE INDEX IF NOT EXISTS episode_views_episode_date_idx ON episode_views (episode_id, view_date DESC);
CREATE INDEX IF NOT EXISTS episode_views_date_idx ON episode_views (view_date DESC);

CREATE TABLE IF NOT EXISTS watch_progress (
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  position_seconds INTEGER NOT NULL DEFAULT 0 CHECK (position_seconds >= 0),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, episode_id)
);
CREATE INDEX IF NOT EXISTS watch_progress_recent_idx ON watch_progress (viewer_id, updated_at DESC);

-- Audio and subtitle versions per episode, with language metadata for the player.
CREATE TABLE IF NOT EXISTS episode_audio_tracks (
  id UUID PRIMARY KEY,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  language_code TEXT NOT NULL,
  label TEXT NOT NULL,
  source_url TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (episode_id, language_code, label)
);
CREATE INDEX IF NOT EXISTS episode_audio_tracks_order_idx ON episode_audio_tracks (episode_id, sort_order);

CREATE TABLE IF NOT EXISTS episode_subtitle_tracks (
  id UUID PRIMARY KEY,
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  language_code TEXT NOT NULL,
  label TEXT NOT NULL,
  source_url TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'vtt' CHECK (format IN ('vtt','srt','ass')),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_forced BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (episode_id, language_code, label)
);
CREATE INDEX IF NOT EXISTS episode_subtitle_tracks_order_idx ON episode_subtitle_tracks (episode_id, sort_order);
ALTER TABLE episode_subtitle_tracks
  ADD COLUMN IF NOT EXISTS provider_track_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_status TEXT NOT NULL DEFAULT 'done';
CREATE UNIQUE INDEX IF NOT EXISTS episode_subtitle_provider_track_unique
  ON episode_subtitle_tracks (provider_track_id) WHERE provider_track_id IS NOT NULL;


-- Daily aggregates allow analytics screens without repeatedly scanning the full event tables.
CREATE TABLE IF NOT EXISTS episode_daily_stats (
  episode_id UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  stat_date DATE NOT NULL,
  qualified_views BIGINT NOT NULL DEFAULT 0 CHECK (qualified_views >= 0),
  unique_viewers BIGINT NOT NULL DEFAULT 0 CHECK (unique_viewers >= 0),
  watch_seconds BIGINT NOT NULL DEFAULT 0 CHECK (watch_seconds >= 0),
  completed_views BIGINT NOT NULL DEFAULT 0 CHECK (completed_views >= 0),
  PRIMARY KEY (episode_id, stat_date)
);

CREATE TABLE IF NOT EXISTS project_daily_stats (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stat_date DATE NOT NULL,
  qualified_views BIGINT NOT NULL DEFAULT 0 CHECK (qualified_views >= 0),
  unique_viewers BIGINT NOT NULL DEFAULT 0 CHECK (unique_viewers >= 0),
  watch_seconds BIGINT NOT NULL DEFAULT 0 CHECK (watch_seconds >= 0),
  likes BIGINT NOT NULL DEFAULT 0 CHECK (likes >= 0),
  comments BIGINT NOT NULL DEFAULT 0 CHECK (comments >= 0),
  PRIMARY KEY (project_id, stat_date)
);

-- Distinct project viewers are counted once per project and calendar day, regardless of episodes watched.
CREATE TABLE IF NOT EXISTS project_viewers_daily (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES viewer_profiles(id) ON DELETE CASCADE,
  stat_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, viewer_id, stat_date)
);
CREATE INDEX IF NOT EXISTS project_viewers_daily_date_idx ON project_viewers_daily (project_id, stat_date);

-- Media metadata only; binary objects remain in S3, never in PostgreSQL.
CREATE TABLE IF NOT EXISTS media_assets (
  id UUID PRIMARY KEY,
  storage_provider TEXT NOT NULL CHECK (storage_provider IN ('timeweb_s3','beget_s3','external')),
  bucket_name TEXT,
  object_key TEXT,
  public_url TEXT,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  width INTEGER,
  height INTEGER,
  checksum_sha256 TEXT,
  uploaded_by UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (object_key IS NOT NULL OR public_url IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS media_assets_uploaded_idx ON media_assets (created_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id UUID PRIMARY KEY,
  admin_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id UUID,
  before_data JSONB,
  after_data JSONB,
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log (target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_actions (
  id UUID PRIMARY KEY,
  moderator_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('comment','report','project','episode','news')),
  target_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('approve','hide','reject','restore','dismiss_report','resolve_report')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS moderation_actions_target_idx ON moderation_actions (target_type, target_id, created_at DESC);
