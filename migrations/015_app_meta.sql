-- Migration: app_meta
-- Key-value application metadata (admin password hash, etc.).

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);