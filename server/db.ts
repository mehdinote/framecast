import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Chapter, Privacy, Video } from "../shared/types";

export interface VideoRow {
  id: string;
  title: string;
  description: string;
  tags: string;
  privacy: Privacy;
  password_hash: string | null;
  mime: string;
  original_file: string;
  file: string;
  duration: number;
  original_duration: number;
  source_offset: number;
  size: number;
  views: number;
  trim_start: number;
  trim_end: number;
  chapters: string;
  thumbnail: string | null;
  backup: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

export function openDatabase(dataDir: string) {
  fs.mkdirSync(path.join(dataDir, "media"), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "framecast.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      privacy TEXT NOT NULL DEFAULT 'public',
      password_hash TEXT,
      mime TEXT NOT NULL,
      original_file TEXT NOT NULL,
      file TEXT NOT NULL,
      duration REAL NOT NULL,
      original_duration REAL NOT NULL,
      source_offset REAL NOT NULL DEFAULT 0,
      size INTEGER NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      trim_start REAL NOT NULL DEFAULT 0,
      trim_end REAL NOT NULL,
      chapters TEXT NOT NULL DEFAULT '[]',
      thumbnail TEXT,
      backup TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      time REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reactions (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      time REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS comments_video ON comments(video_id, time);
    CREATE INDEX IF NOT EXISTS reactions_video ON reactions(video_id, time);
    CREATE INDEX IF NOT EXISTS videos_created ON videos(created_at);
  `);
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('secret', ?)").run(randomBytes(32).toString("hex"));
  return db;
}

export type DB = ReturnType<typeof openDatabase>;

export function transaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getVideo(db: DB, id: string): VideoRow | undefined {
  return db.prepare("SELECT * FROM videos WHERE id = ?").get(id) as unknown as VideoRow | undefined;
}

export function serialize(db: DB, v: VideoRow): Video {
  const comments = db.prepare("SELECT COUNT(*) AS n FROM comments WHERE video_id = ?").get(v.id) as { n: number };
  const reactions = db.prepare("SELECT COUNT(*) AS n FROM reactions WHERE video_id = ?").get(v.id) as { n: number };
  return {
    id: v.id,
    title: v.title,
    description: v.description,
    tags: JSON.parse(v.tags) as string[],
    privacy: v.privacy,
    mime: v.mime,
    duration: v.duration,
    size: v.size,
    views: v.views,
    trimStart: v.trim_start,
    trimEnd: v.trim_end,
    trimmed: v.file !== v.original_file,
    chapters: JSON.parse(v.chapters) as Chapter[],
    createdAt: v.created_at,
    updatedAt: v.updated_at,
    revision: v.revision,
    hasThumbnail: Boolean(v.thumbnail),
    commentCount: comments.n,
    reactionCount: reactions.n,
  };
}
