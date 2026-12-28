import express, { type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { EMOJIS, type Chapter, type Comment, type Privacy, type Reaction, type VideoDetail } from "../shared/types";
import { getVideo, openDatabase, serialize, transaction, type VideoRow } from "./db";
import { cutVideo, detectImage, detectVideo, hasCommand, HttpError, parseRange, probeDuration, removeFile, run } from "./media";
import { seedDemo } from "./seed";

const derive = promisify(scrypt);

export interface AppOptions {
  dataDir: string;
  assetsDir?: string;
  webDir?: string;
  seed?: boolean;
  adminToken?: string;
  ffmpeg?: boolean;
  maxUploadMb?: number;
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = (await derive(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${key.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string) {
  const [, salt, hash] = stored.split(":");
  const key = (await derive(password, salt, 64)) as Buffer;
  const expected = Buffer.from(hash, "hex");
  return key.length === expected.length && timingSafeEqual(key, expected);
}

function safeEqual(a: string, b: string) {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) return {};
  return req.body as Record<string, unknown>;
}

function str(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") throw new HttpError(400, `${name} must be text.`);
  const result = value.trim();
  if ((!allowEmpty && !result) || result.length > max) {
    throw new HttpError(400, `${name} must contain ${allowEmpty ? 0 : 1}–${max} characters.`);
  }
  return result;
}

function num(value: unknown, name: string): number {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") {
    throw new HttpError(400, `${name} must be a number.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(400, `${name} must be a finite number.`);
  return n;
}

function tagsOf(value: unknown): string[] {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { throw new HttpError(400, "Tags must be a JSON array."); }
  }
  if (!Array.isArray(value) || value.length > 12) throw new HttpError(400, "Use an array of up to 12 tags.");
  const result: string[] = [];
  for (const item of value) {
    const tag = str(item, "Tag", 32);
    if (!result.some((t) => t.toLowerCase() === tag.toLowerCase())) result.push(tag);
  }
  return result;
}

function privacyOf(value: unknown): Privacy {
  if (value !== "public" && value !== "unlisted" && value !== "password") {
    throw new HttpError(400, "Privacy must be public, unlisted, or password.");
  }
  return value;
}

function passwordOf(value: unknown): string {
  if (typeof value !== "string" || value.length < 4 || value.length > 128) {
    throw new HttpError(400, "Passcode must contain 4–128 characters.");
  }
  return value;
}

function cookies(req: Request): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) result[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return result;
}

export function createApp(options: AppOptions) {
  const dataDir = path.resolve(options.dataDir);
  const mediaDir = path.join(dataDir, "media");
  const db = openDatabase(dataDir);
  const ffmpeg = options.ffmpeg ?? hasCommand("ffmpeg");
  const ffprobe = ffmpeg && hasCommand("ffprobe");
  const adminToken = options.adminToken || "";
  const maxUploadMb = options.maxUploadMb ?? 500;
  const secret = (db.prepare("SELECT value FROM settings WHERE key='secret'").get() as { value: string }).value;
  const busy = new Set<string>();
  const attempts = new Map<string, { count: number; reset: number }>();
  const media = (name: string) => path.join(mediaDir, path.basename(name));

  if (options.seed !== false) seedDemo(db, mediaDir, options.assetsDir || path.resolve("assets"));

  const app = express();
  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) {
          throw new Error("origin mismatch");
        }
      } catch {
        res.status(403).json({ error: "Cross-origin requests are not allowed." });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: "256kb" }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });

  function signature(scope: string, expires: string) {
    return createHmac("sha256", secret).update(`${scope}| ${expires}`).digest("base64url");
  }
  function issue(res: Response, req: Request, name: string, scope: string) {
    const maxAge = 12 * 60 * 60 * 1000;
    const expires = String(Date.now() + maxAge);
    res.cookie(name, `${expires}.${signature(scope, expires)}`, {
      httpOnly: true, sameSite: "lax", secure: req.secure || process.env.COOKIE_SECURE === "1",
      maxAge, path: "/",
    });
  }
  function valid(req: Request, name: string, scope: string) {
    const token = cookies(req)[name];
    if (!token) return false;
    const [expires, sig] = token.split(".");
    if (!expires || !sig || Number(expires) < Date.now() || !Number.isFinite(Number(expires))) return false;
    return safeEqual(sig, signature(scope, expires));
  }
  const ownerScope = () => "owner:" + createHash("sha256").update(adminToken).digest("hex");
  const videoScope = (v: VideoRow) => `video:${v.id}:${v.password_hash || ""}`;

  function isOwner(req: Request) {
    if (req.query.viewer === "1") return false;
    return !adminToken || valid(req, "fc_owner", ownerScope());
  }
  function requireOwner(req: Request, _res: Response, next: NextFunction) {
    if (!isOwner(req)) throw new HttpError(401, "Sign in as the workspace owner to continue.");
    next();
  }
  function load(req: Request): VideoRow {
    const v = getVideo(db, String(req.params.id));
    if (!v) throw new HttpError(404, "Video not found.");
    return v;
  }
  function unlocked(req: Request, v: VideoRow) {
    return v.privacy !== "password" || isOwner(req) || valid(req, `fc_v_${v.id}`, videoScope(v));
  }
  function access(req: Request): VideoRow {
    const v = load(req);
    if (!unlocked(req, v)) throw new HttpError(401, "This video requires a passcode.");
    return v;
  }
  function idle(v: VideoRow) {
    if (busy.has(v.id)) throw new HttpError(409, "This video is being processed. Try again in a moment.");
  }
  function rateLimit(req: Request, scope: string) {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.reset < now) attempts.delete(key);
    const key = `${req.ip}:${scope}`;
    const entry = attempts.get(key) || { count: 0, reset: now + 15 * 60 * 1000 };
    if (entry.count >= 10) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
    entry.count++;
    attempts.set(key, entry);
    return () => attempts.delete(key);
  }

  function detail(req: Request, v: VideoRow): VideoDetail {
    const offset = v.source_offset;
    const within = (t: number) => t >= offset - 0.001 && t <= offset + v.duration + 0.001;
    const relative = (t: number) => Math.max(0, Math.min(v.duration, t - offset));
    const comments = (db.prepare("SELECT id,author,body,time,created_at AS createdAt FROM comments WHERE video_id=? ORDER BY time,created_at").all(v.id) as unknown as Comment[])
      .filter((c) => within(c.time)).map((c) => ({ ...c, time: relative(c.time) }));
    const reactions = (db.prepare("SELECT id,emoji,time,created_at AS createdAt FROM reactions WHERE video_id=? ORDER BY time").all(v.id) as unknown as Reaction[])
      .filter((r) => within(r.time)).map((r) => ({ ...r, time: relative(r.time) }));
    const reactionCounts: Record<string, number> = Object.fromEntries(EMOJIS.map((e) => [e, 0]));
    for (const r of reactions) reactionCounts[r.emoji] = (reactionCounts[r.emoji] || 0) + 1;
    const base = serialize(db, v);
    return {
      ...base,
      chapters: base.chapters.filter((c) => within(c.time)).map((c) => ({ ...c, time: relative(c.time) })),
      comments, reactions, reactionCounts,
      commentCount: comments.length, reactionCount: reactions.length,
      canManage: isOwner(req),
    };
  }

  function touch(id: string) {
    db.prepare("UPDATE videos SET updated_at=? WHERE id=?").run(new Date().toISOString(), id);
  }

  app.get("/api/health", (_req, res) => { res.json({ ok: true, ffmpeg }); });
  app.get("/api/session", (req, res) => {
    res.json({ owner: isOwner(req), authRequired: Boolean(adminToken), ffmpeg, maxUploadMb });
  });
  app.post("/api/session", (req, res) => {
    const clear = rateLimit(req, "owner");
    const token = body(req).token;
    if (!adminToken || typeof token !== "string" || !safeEqual(token, adminToken)) {
      throw new HttpError(401, "Incorrect owner token.");
    }
    clear();
    issue(res, req, "fc_owner", ownerScope());
    res.json({ ok: true });
  });
  app.delete("/api/session", (_req, res) => {
    res.clearCookie("fc_owner", { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/videos", (req, res) => {
    const owner = isOwner(req);
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const tag = typeof req.query.tag === "string" ? req.query.tag.toLowerCase() : "";
    const privacy = typeof req.query.privacy === "string" ? req.query.privacy : "";
    const sort = req.query.sort === "views" ? "views DESC, created_at DESC"
      : req.query.sort === "oldest" ? "created_at ASC" : "created_at DESC";
    const rows = db.prepare(`SELECT * FROM videos ${owner ? "" : "WHERE privacy='public'"} ORDER BY ${sort}`).all() as unknown as VideoRow[];
    const all = rows.map((v) => {
      const { comments: _c, reactions: _r, reactionCounts: _rc, canManage: _m, ...video } = detail(req, v);
      return video;
    });
    const tags = [...new Set(all.flatMap((v) => v.tags))].sort((a, b) => a.localeCompare(b));
    const videos = all.filter((v) =>
      (!q || [v.title, v.description, ...v.tags].some((s) => s.toLowerCase().includes(q))) &&
      (!tag || v.tags.some((t) => t.toLowerCase() === tag)) &&
      (!privacy || v.privacy === privacy));
    res.json({
      videos, tags,
      stats: {
        total: all.length,
        views: all.reduce((s, v) => s + v.views, 0),
        duration: all.reduce((s, v) => s + v.trimEnd - v.trimStart, 0),
        size: all.reduce((s, v) => s + v.size, 0),
        comments: all.reduce((s, v) => s + v.commentCount, 0),
      },
    });
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, mediaDir),
      filename: (_req, _file, cb) => cb(null, `upload-${randomUUID()}.tmp`),
    }),
    limits: { fileSize: Math.floor(maxUploadMb * 1024 * 1024), files: 2, fields: 12, fieldSize: 64 * 1024 },
  }).fields([{ name: "video", maxCount: 1 }, { name: "thumbnail", maxCount: 1 }]);

  app.post("/api/videos", requireOwner, upload, async (req, res) => {
    const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const file = files.video?.[0];
    const thumb = files.thumbnail?.[0];
    const cleanup = new Set<string>([file?.path, thumb?.path].filter((p): p is string => Boolean(p)));
    let saved = false;
    try {
      if (!file) throw new HttpError(400, "Attach a WebM or MP4 video.");
      const mime = detectVideo(file.path);
      if (!mime) throw new HttpError(415, "Only WebM and MP4 videos are supported.");
      const b = body(req);
      const title = str(b.title ?? "Untitled recording", "Title", 160);
      const description = str(b.description ?? "", "Description", 4000, true);
      const tags = b.tags === undefined ? [] : tagsOf(b.tags);
      const privacy = privacyOf(b.privacy ?? "public");
      const passwordHash = privacy === "password" ? await hashPassword(passwordOf(b.password)) : null;
      const id = randomUUID();
      const ext = mime === "video/webm" ? "webm" : "mp4";
      const filename = `${id}.${ext}`;
      const target = media(filename);
      cleanup.add(target);

      let normalized = false;
      if (ffmpeg) {
        try {
          const args = ["-y", "-v", "error", "-i", file.path, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy"];
          if (mime === "video/mp4") args.push("-movflags", "+faststart");
          args.push(target);
          await run("ffmpeg", args, 120000);
          normalized = fs.existsSync(target) && fs.statSync(target).size > 0;
        } catch {
          removeFile(target);
        }
      }
      if (!normalized) fs.copyFileSync(file.path, target);

      const probed = ffprobe ? await probeDuration(target) : null;
      const supplied = b.duration !== undefined && b.duration !== "" ? num(b.duration, "Duration") : 0;
      const duration = probed || supplied;
      if (!duration || duration <= 0 || duration > 86400) {
        throw new HttpError(400, "Could not determine the video duration. Provide a valid duration in seconds.");
      }

      let thumbnail: string | null = null;
      if (thumb) {
        if (thumb.size > 5 * 1024 * 1024 || !detectImage(thumb.path)) {
          throw new HttpError(400, "Thumbnail must be a JPEG, PNG, or WebP image smaller than 5 MB.");
        }
        thumbnail = `${id}-thumb`;
        cleanup.add(media(thumbnail));
        fs.copyFileSync(thumb.path, media(thumbnail));
      } else if (ffmpeg) {
        const candidate = `${id}-thumb`;
        cleanup.add(media(candidate));
        try {
          await run("ffmpeg", ["-y", "-v", "error", "-i", target, "-frames:v", "1", "-vf", "scale=960:-2", "-f", "image2", "-c:v", "mjpeg", media(candidate)], 15000);
          if (fs.existsSync(media(candidate))) thumbnail = candidate;
        } catch { removeFile(media(candidate)); }
      }

      const now = new Date().toISOString();
      db.prepare(`INSERT INTO videos
        (id,title,description,tags,privacy,password_hash,mime,original_file,file,duration,original_duration,size,trim_start,trim_end,thumbnail,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, title, description, JSON.stringify(tags), privacy, passwordHash, mime, filename, filename,
          duration, duration, fs.statSync(target).size, 0, duration, thumbnail, now, now);
      saved = true;
      cleanup.delete(target);
      if (thumbnail) cleanup.delete(media(thumbnail));
      res.status(201).json(detail(req, getVideo(db, id)!));
    } finally {
      if (!saved || cleanup.size) for (const p of cleanup) removeFile(p);
    }
  });

  app.get("/api/videos/:id", (req, res) => {
    const v = load(req);
    if (!unlocked(req, v)) {
      res.status(401).json({ error: "This video requires a passcode.", locked: true });
      return;
    }
    res.json(detail(req, v));
  });

  app.post("/api/videos/:id/unlock", async (req, res) => {
    const v = load(req);
    if (v.privacy !== "password" || !v.password_hash) {
      res.json({ ok: true });
      return;
    }
    const clear = rateLimit(req, v.id);
    const password = body(req).password;
    if (typeof password !== "string" || password.length > 128 || !(await verifyPassword(password, v.password_hash))) {
      throw new HttpError(401, "Incorrect passcode.");
    }
    const current = load(req);
    if (current.password_hash !== v.password_hash) throw new HttpError(409, "The passcode changed. Try again.");
    clear();
    issue(res, req, `fc_v_${v.id}`, videoScope(v));
    res.json({ ok: true });
  });

  app.patch("/api/videos/:id", requireOwner, async (req, res) => {
    let v = load(req);
    idle(v);
    const b = body(req);
    const title = b.title === undefined ? v.title : str(b.title, "Title", 160);
    const description = b.description === undefined ? v.description : str(b.description, "Description", 4000, true);
    const tags = b.tags === undefined ? JSON.parse(v.tags) as string[] : tagsOf(b.tags);
    const privacy = b.privacy === undefined ? v.privacy : privacyOf(b.privacy);
    let hash = v.password_hash;
    if (privacy === "password") {
      if (b.password !== undefined && b.password !== "") hash = await hashPassword(passwordOf(b.password));
      else if (!hash || v.privacy !== "password") throw new HttpError(400, "Set a passcode for this video.");
    } else hash = null;

    // Only update supplied fields so concurrent edits to other fields are preserved.
    v = load(req);
    idle(v);
    const updates: Record<string, string | null> = {};
    if (b.title !== undefined) updates.title = title;
    if (b.description !== undefined) updates.description = description;
    if (b.tags !== undefined) updates.tags = JSON.stringify(tags);
    if (b.privacy !== undefined || b.password !== undefined) {
      updates.privacy = privacy;
      updates.password_hash = hash;
    }
    updates.updated_at = new Date().toISOString();
    const keys = Object.keys(updates);
    db.prepare(`UPDATE videos SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`)
      .run(...keys.map((k) => updates[k]), v.id);
    res.json(detail(req, getVideo(db, v.id)!));
  });

  app.delete("/api/videos/:id", requireOwner, (req, res) => {
    const v = load(req);
    idle(v);
    db.prepare("DELETE FROM videos WHERE id=?").run(v.id);
    for (const name of new Set([v.file, v.original_file, v.thumbnail])) if (name) removeFile(media(name));
    res.status(204).end();
  });

  app.get("/api/videos/:id/thumbnail", (req, res) => {
    const v = access(req);
    if (!v.thumbnail || !fs.existsSync(media(v.thumbnail))) throw new HttpError(404, "Thumbnail not found.");
    const file = media(v.thumbnail);
    res.type(detectImage(file) || "application/octet-stream").send(fs.readFileSync(file));
  });

  app.get("/api/videos/:id/stream", (req, res) => {
    const v = access(req);
    const file = media(v.file);
    if (!fs.existsSync(file)) throw new HttpError(404, "Video file not found.");
    const size = fs.statSync(file).size;
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", v.mime);
    if (req.query.download === "1") {
      const ext = v.mime === "video/mp4" ? "mp4" : "webm";
      const safe = v.title.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 100) || "framecast-video";
      res.setHeader("Content-Disposition", `attachment; filename="${safe}.${ext}"`);
    }
    let start = 0;
    let end = size - 1;
    const range = req.headers.range;
    if (range && !range.includes(",")) {
      const parsed = parseRange(range, size);
      if (!parsed) {
        res.setHeader("Content-Range", `bytes */${size}`);
        res.status(416).end();
        return;
      }
      ({ start, end } = parsed);
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.setHeader("Content-Length", String(Math.max(0, end - start + 1)));
    if (req.method === "HEAD") { res.end(); return; }
    const stream = fs.createReadStream(file, { start, end });
    stream.on("error", () => res.destroy());
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  });

  app.post("/api/videos/:id/view", (req, res) => {
    const v = access(req);
    db.prepare("UPDATE videos SET views=views+1 WHERE id=?").run(v.id);
    res.json({ views: getVideo(db, v.id)!.views });
  });

  app.post("/api/videos/:id/trim", requireOwner, async (req, res) => {
    const v = load(req);
    idle(v);
    const b = body(req);
    const start = num(b.start, "Start");
    const end = num(b.end, "End");
    const mode = b.mode ?? "playback";
    if (mode !== "playback" && mode !== "ffmpeg") throw new HttpError(400, "Trim mode must be playback or ffmpeg.");
    if (start < 0 || end > v.duration + 0.01 || end - start < 0.1) {
      throw new HttpError(400, "Choose a trim range within the video, at least 0.1 seconds long.");
    }
    const boundedEnd = Math.min(end, v.duration);
    if (mode === "playback" || !ffmpeg) {
      db.prepare("UPDATE videos SET trim_start=?,trim_end=?,updated_at=? WHERE id=?")
        .run(start, boundedEnd, new Date().toISOString(), v.id);
      res.json({ video: detail(req, getVideo(db, v.id)!), mode: "playback", fallback: mode === "ffmpeg" });
      return;
    }

    busy.add(v.id);
    const ext = v.mime === "video/mp4" ? "mp4" : "webm";
    const filename = `${v.id}-${randomUUID()}.${ext}`;
    const output = media(filename);
    try {
      const absoluteStart = v.source_offset + start;
      const absoluteEnd = v.source_offset + boundedEnd;
      try {
        await cutVideo(media(v.original_file), output, absoluteStart, absoluteEnd, v.mime);
      } catch (error) {
        console.error("Trim failed:", error);
        throw new HttpError(500, "Could not encode the trimmed video. The original video is unchanged.");
      }
      db.prepare(`UPDATE videos SET file=?,duration=?,source_offset=?,size=?,trim_start=0,trim_end=?,
        revision=revision+1,updated_at=? WHERE id=?`)
        .run(filename, absoluteEnd - absoluteStart, absoluteStart, fs.statSync(output).size,
          absoluteEnd - absoluteStart, new Date().toISOString(), v.id);
      if (v.file !== v.original_file) removeFile(media(v.file));
      res.json({ video: detail(req, getVideo(db, v.id)!), mode: "ffmpeg", fallback: false });
    } catch (error) {
      removeFile(output);
      throw error;
    } finally {
      busy.delete(v.id);
    }
  });

  app.post("/api/videos/:id/restore", requireOwner, (req, res) => {
    const v = load(req);
    idle(v);
    db.prepare(`UPDATE videos SET file=original_file,duration=original_duration,source_offset=0,size=?,
      trim_start=0,trim_end=original_duration,revision=revision+1,updated_at=? WHERE id=?`)
      .run(fs.statSync(media(v.original_file)).size, new Date().toISOString(), v.id);
    if (v.file !== v.original_file) removeFile(media(v.file));
    res.json(detail(req, getVideo(db, v.id)!));
  });

  app.put("/api/videos/:id/chapters", requireOwner, (req, res) => {
    const v = load(req);
    idle(v);
    const input = body(req).chapters;
    if (!Array.isArray(input) || input.length > 100) throw new HttpError(400, "Use an array of up to 100 chapters.");
    const chapters: Chapter[] = input.map((item) => {
      if (!item || typeof item !== "object") throw new HttpError(400, "Invalid chapter.");
      const c = item as Record<string, unknown>;
      const time = num(c.time, "Chapter time");
      if (time < 0 || time > v.duration) throw new HttpError(400, "Chapter time is outside the video.");
      return { time: time + v.source_offset, title: str(c.title, "Chapter title", 120) };
    });
    chapters.sort((a, b) => a.time - b.time);
    for (let i = 1; i < chapters.length; i++) {
      if (Math.abs(chapters[i].time - chapters[i - 1].time) < 0.01) {
        throw new HttpError(400, "Two chapters cannot start at the same time.");
      }
    }
    const hidden = (JSON.parse(v.chapters) as Chapter[]).filter(
      (c) => c.time < v.source_offset - 0.001 || c.time > v.source_offset + v.duration + 0.001);
    db.prepare("UPDATE videos SET chapters=? WHERE id=?")
      .run(JSON.stringify([...hidden, ...chapters].sort((a, b) => a.time - b.time)), v.id);
    touch(v.id);
    res.json(detail(req, getVideo(db, v.id)!));
  });

  function timestamp(v: VideoRow, value: unknown) {
    const time = num(value, "Timestamp");
    if (time < 0 || time > v.duration + 0.05) throw new HttpError(400, "Timestamp is outside the video.");
    return Math.min(time, v.duration) + v.source_offset;
  }

  app.post("/api/videos/:id/comments", (req, res) => {
    const v = access(req);
    const b = body(req);
    const author = str(b.author ?? "Guest", "Name", 60);
    const text = str(b.body, "Comment", 2000);
    const time = timestamp(v, b.time);
    const id = randomUUID();
    db.prepare("INSERT INTO comments(id,video_id,author,body,time,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, v.id, author, text, time, new Date().toISOString());
    res.status(201).json(detail(req, getVideo(db, v.id)!));
  });

  app.delete("/api/videos/:id/comments/:commentId", requireOwner, (req, res) => {
    const v = load(req);
    const result = db.prepare("DELETE FROM comments WHERE id=? AND video_id=?").run(String(req.params.commentId), v.id);
    if (!result.changes) throw new HttpError(404, "Comment not found.");
    res.json(detail(req, v));
  });

  app.post("/api/videos/:id/reactions", (req, res) => {
    const v = access(req);
    const b = body(req);
    if (typeof b.emoji !== "string" || !(EMOJIS as readonly string[]).includes(b.emoji)) {
      throw new HttpError(400, "Unsupported reaction.");
    }
    const time = timestamp(v, b.time);
    const emoji = b.emoji;
    transaction(db, () => {
      db.prepare("INSERT INTO reactions(id,video_id,emoji,time,created_at) VALUES (?,?,?,?,?)")
        .run(randomUUID(), v.id, emoji, time, new Date().toISOString());
    });
    res.status(201).json(detail(req, getVideo(db, v.id)!));
  });

  app.use("/api", (_req, res) => { res.status(404).json({ error: "API endpoint not found." }); });

  if (options.webDir && fs.existsSync(options.webDir)) {
    const webDir = path.resolve(options.webDir);
    app.use(express.static(webDir, { index: false, maxAge: "1h" }));
    app.get("/{*splat}", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(webDir, "index.html"));
    });
  }

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    if (files && !Array.isArray(files)) for (const list of Object.values(files)) for (const f of list) removeFile(f.path);
    if (res.headersSent) { res.end(); return; }
    if (error instanceof multer.MulterError) {
      res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
        error: error.code === "LIMIT_FILE_SIZE" ? `Upload exceeds the ${maxUploadMb} MB limit.` : error.message,
      });
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    const status = (error as { status?: number })?.status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? "Request is too large." : "Invalid request." });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Internal server error." });
  });

  return { app, db, close: () => db.close() };
}
