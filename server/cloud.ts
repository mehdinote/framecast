import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { EMOJIS, type Chapter, type Comment, type Emoji, type Privacy, type Reaction, type VideoDetail } from "../shared/types";
import { ConflictError, type CloudStore, type StoredObject } from "./cloud-store";

const derive = promisify(scrypt);
type Body = Record<string, unknown>;

class HttpError extends Error {
  constructor(public status: number, message: string, public locked = false) { super(message); }
}

export interface CloudVideo {
  id: string;
  owner: string;
  title: string;
  description: string;
  tags: string[];
  privacy: Privacy;
  passwordHash: string | null;
  mime: string;
  file: string;
  thumbnail: string | null;
  duration: number;
  size: number;
  views: number;
  trimStart: number;
  trimEnd: number;
  chapters: Chapter[];
  comments: Comment[];
  reactions: Reaction[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  demo?: "product" | "design" | "engineering";
  deleted?: boolean;
}

interface Ticket {
  id: string;
  visitor: string;
  video: string;
  thumbnail: string | null;
  mime: string;
  expires: number;
}

export interface CloudOptions {
  store: CloudStore;
  prefix?: string;
  adminToken?: string;
  sessionSecret?: string;
  maxUploadMb?: number;
  maxStorageMb?: number;
  seed?: boolean;
  restricted?: boolean;
}

const demoSpecs = [
  {
    key: "product", size: 961358, title: "Welcome to Framecast — product walkthrough",
    description: "A quick tour of asynchronous video: record your screen, share a link, and collect feedback right on the timeline.",
    tags: ["Product", "Walkthrough"], privacy: "public", views: 128,
    chapters: ["The weekly overview", "From idea to shipped", "Keeping the team in sync"],
    comments: [
      [2.4, "Maya Chen", "This overview makes the weekly review so much easier to follow."],
      [8.1, "Omar Haddad", "Love how the next steps are all in one place."],
      [14.2, "Lina Martin", "Let's use this format for our Monday updates."],
    ],
  },
  {
    key: "design", size: 1234009, title: "Onboarding redesign — design review",
    description: "Walking through the three screens of the new onboarding flow and the decisions behind each layout.",
    tags: ["Design", "Walkthrough"], privacy: "public", views: 64,
    chapters: ["Welcome screen", "Inviting your team", "Creating a first project"],
    comments: [
      [3.2, "Lina Martin", "The warmer palette feels much more approachable."],
      [9.5, "Maya Chen", "Could we add a skip option to the invitation step?"],
    ],
  },
  {
    key: "engineering", size: 914180, title: "Release 2.4 — engineering update",
    description: "Deployment status, latency improvements, and the remaining work before the 2.4 release.",
    tags: ["Engineering"], privacy: "public", views: 91,
    chapters: ["Release overview", "Deployment health", "Next milestones"],
    comments: [
      [4.0, "Omar Haddad", "Latency looks great after the caching change."],
      [11.8, "Sam Rivera", "I'll check the staging deployment this afternoon."],
    ],
  },
] as const;

function demoVideo(id: string): CloudVideo | null {
  const i = demoSpecs.findIndex((d) => id === `demo-${d.key}`);
  if (i < 0) return null;
  const d = demoSpecs[i];
  const created = new Date(Date.UTC(2026, 11, 28, 15 - i, 0, 0)).toISOString();
  const emojis: Emoji[] = ["🔥", "👏", "🔥", "💡", "❤️", "👀", "👏"];
  return {
    id, owner: "demo", title: d.title, description: d.description, tags: [...d.tags],
    privacy: d.privacy, passwordHash: null, mime: "video/webm",
    file: `/demo/demo-${d.key}.webm`, thumbnail: `/demo/demo-${d.key}.jpg`,
    duration: 18, size: d.size, views: d.views, trimStart: 0, trimEnd: 18,
    chapters: d.chapters.map((title, j) => ({ time: j * 6, title })),
    comments: d.comments.map(([time, author, body], j) => ({ id: `${id}-comment-${j}`, author, body, time, createdAt: created })),
    reactions: emojis.map((emoji, j) => ({ id: `${id}-reaction-${j}`, emoji, time: 1.5 + j * 2.2, createdAt: created })),
    createdAt: created, updatedAt: created, revision: 1, demo: d.key,
  };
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
  if ((typeof value !== "number" && typeof value !== "string") || value === "") throw new HttpError(400, `${name} must be a number.`);
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(400, `${name} must be a finite number.`);
  return n;
}
function tagsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 12) throw new HttpError(400, "Use an array of up to 12 tags.");
  const result: string[] = [];
  for (const item of value) {
    const tag = str(item, "Tag", 32);
    if (!result.some((t) => t.toLowerCase() === tag.toLowerCase())) result.push(tag);
  }
  return result;
}
function privacyOf(value: unknown): Privacy {
  if (value !== "public" && value !== "unlisted" && value !== "password") throw new HttpError(400, "Privacy must be public, unlisted, or password.");
  return value;
}
async function hashPassword(value: unknown): Promise<string> {
  if (typeof value !== "string" || value.length < 4 || value.length > 128) throw new HttpError(400, "Passcode must contain 4–128 characters.");
  const salt = randomBytes(16).toString("hex");
  const key = await derive(value, salt, 64) as Buffer;
  return `scrypt:${salt}:${key.toString("hex")}`;
}
function equal(a: string, b: string) {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
async function verifyPassword(value: unknown, stored: string) {
  if (typeof value !== "string" || value.length > 128) return false;
  const [, salt, hash] = stored.split(":");
  const key = await derive(value, salt, 64) as Buffer;
  return equal(key.toString("hex"), hash);
}
function validId(id: string) {
  return /^[a-f0-9-]{36}$/.test(id) || /^demo-(product|design|engineering)$/.test(id);
}
function detectVideo(b: Buffer | null): string | null {
  if (!b) return null;
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (b.length >= 12 && b.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
  return null;
}
function isJpeg(b: Buffer | null) {
  return Boolean(b && b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

export function createCloudHandler(options: CloudOptions) {
  const { store } = options;
  const prefix = options.prefix || "framecast/production";
  const adminToken = options.adminToken || "";
  const restricted = Boolean(options.restricted && adminToken);
  const maxUploadMb = options.maxUploadMb || 200;
  const maxStorageMb = options.maxStorageMb || 800;
  const maxBytes = Math.floor(maxUploadMb * 1024 * 1024);
  const seed = options.seed !== false;
  const videoPath = (id: string) => `${prefix}/videos/${id}.json`;
  const personalPath = (visitor: string, id: string) => `${prefix}/personal/${visitor}/${id}.json`;
  const cache = new Map<string, { etag: string; data: CloudVideo }>();
  const attempts = new Map<string, { count: number; reset: number }>();
  let secretPromise: Promise<string> | null = null;

  function secret(): Promise<string> {
    if (options.sessionSecret) return Promise.resolve(options.sessionSecret);
    if (!secretPromise) {
      secretPromise = (async () => {
        const key = `${prefix}/settings/secret.json`;
        const existing = await store.read(key);
        if (existing) return (JSON.parse(existing.data) as { secret: string }).secret;
        const value = randomBytes(32).toString("hex");
        try {
          await store.write(key, JSON.stringify({ secret: value }), null);
          return value;
        } catch (error) {
          if (!(error instanceof ConflictError)) throw error;
          const winner = await store.read(key);
          if (!winner) throw error;
          return (JSON.parse(winner.data) as { secret: string }).secret;
        }
      })().catch((error) => { secretPromise = null; throw error; });
    }
    return secretPromise;
  }

  function limit(key: string, maximum: number, windowMs: number) {
    const now = Date.now();
    for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
    const entry = attempts.get(key) || { count: 0, reset: now + windowMs };
    if (entry.count >= maximum) throw new HttpError(429, "Too many attempts. Try again later.");
    entry.count++;
    attempts.set(key, entry);
  }

  async function readRecord(pathname: string): Promise<{ data: CloudVideo; etag: string } | null> {
    const result = await store.read(pathname);
    if (!result) return null;
    const data = JSON.parse(result.data) as CloudVideo;
    if (cache.size > 1000) cache.clear();
    cache.set(pathname, { etag: result.etag, data });
    return { data: structuredClone(data), etag: result.etag };
  }

  async function listed(objects: StoredObject[]): Promise<CloudVideo[]> {
    const rows = await mapLimit(objects, 12, async (object) => {
      const cached = cache.get(object.pathname);
      if (cached && cached.etag && cached.etag.replace(/^W\//, "") === object.etag.replace(/^W\//, "")) return structuredClone(cached.data);
      return (await readRecord(object.pathname))?.data || null;
    });
    return rows.filter((v): v is CloudVideo => Boolean(v));
  }

  return async function handle(request: Request): Promise<Response> {
    const headers = new Headers({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "SAMEORIGIN",
    });
    const json = (data: unknown, status = 200) => {
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(request.method === "HEAD" ? null : JSON.stringify(data), { status, headers });
    };
    const redirect = (location: string) => {
      headers.set("Location", location);
      return new Response(null, { status: 307, headers });
    };

    try {
      const url = new URL(request.url);
      const rewritten = url.searchParams.get("__framecast_path");
      let pathname = url.pathname;
      if (rewritten !== null) pathname = "/api/" + rewritten.replace(/^\/+/, "");
      pathname = pathname.replace(/\/+$/, "") || "/";
      const method = request.method.toUpperCase();

      if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
        const origin = request.headers.get("origin");
        if (origin) {
          let same = false;
          try { same = new URL(origin).host === (request.headers.get("host") || url.host); } catch { /* Invalid origin. */ }
          if (!same) throw new HttpError(403, "Cross-origin requests are not allowed.");
        }
      }
      if (pathname === "/api/health" && (method === "GET" || method === "HEAD")) {
        return json({ ok: true, ffmpeg: false, storage: "vercel-blob" });
      }

      const key = await secret();
      const sign = (value: string) => createHmac("sha256", key).update(value).digest("base64url");
      const cookies = new Map<string, string>();
      for (const part of (request.headers.get("cookie") || "").split(";")) {
        const i = part.indexOf("=");
        if (i > 0) cookies.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
      }
      const secure = url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
      function setCookie(name: string, value: string, maxAge: number) {
        headers.append("Set-Cookie", `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`);
      }
      function issue(name: string, scope: string, seconds = 43200) {
        const expires = String(Date.now() + seconds * 1000);
        setCookie(name, `${expires}.${sign(`${scope}|${expires}`)}`, seconds);
      }
      function valid(name: string, scope: string) {
        const [expires, signature] = (cookies.get(name) || "").split(".");
        if (!expires || !signature || !Number.isFinite(Number(expires)) || Number(expires) < Date.now()) return false;
        return equal(signature, sign(`${scope}|${expires}`));
      }

      const visitorCookie = (cookies.get("fc_visitor") || "").split(".");
      let visitor = "";
      if (visitorCookie.length === 2 && /^[a-f0-9-]{36}$/.test(visitorCookie[0]) &&
          equal(visitorCookie[1], sign("visitor:" + visitorCookie[0]))) {
        visitor = visitorCookie[0];
      } else {
        visitor = randomUUID();
        setCookie("fc_visitor", `${visitor}.${sign("visitor:" + visitor)}`, 365 * 24 * 60 * 60);
      }

      const viewer = url.searchParams.get("viewer") === "1";
      const adminScope = "admin:" + createHash("sha256").update(adminToken).digest("hex");
      const admin = !viewer && Boolean(adminToken) && valid("fc_owner", adminScope);
      const canCreate = !restricted || admin;
      const ip = (request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "local").split(",")[0].trim();

      async function body(): Promise<Body> {
        const text = await request.text();
        if (text.length > 256 * 1024) throw new HttpError(413, "Request is too large.");
        if (!text) return {};
        let parsed: unknown;
        try { parsed = JSON.parse(text); } catch { throw new HttpError(400, "Invalid request."); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Invalid request.");
        return parsed as Body;
      }

      const manages = (v: CloudVideo) => !viewer && (admin || v.owner === visitor || Boolean(v.demo && !restricted));
      const unlockScope = (v: CloudVideo) => `video:${v.id}:${v.passwordHash || ""}`;
      const unlocked = (v: CloudVideo) => v.privacy !== "password" ||
        (!viewer && (admin || v.owner === visitor)) || valid(`fc_v_${v.id}`, unlockScope(v));

      function detail(v: CloudVideo): VideoDetail {
        const reactionCounts: Record<string, number> = Object.fromEntries(EMOJIS.map((e) => [e, 0]));
        for (const r of v.reactions) reactionCounts[r.emoji] = (reactionCounts[r.emoji] || 0) + 1;
        return {
          id: v.id, title: v.title, description: v.description, tags: v.tags, privacy: v.privacy,
          mime: v.mime, duration: v.duration, size: v.size, views: v.views,
          trimStart: v.trimStart, trimEnd: v.trimEnd, trimmed: false,
          chapters: v.chapters,
          comments: [...v.comments].sort((a, b) => a.time - b.time || a.createdAt.localeCompare(b.createdAt)),
          reactions: [...v.reactions].sort((a, b) => a.time - b.time),
          reactionCounts, createdAt: v.createdAt, updatedAt: v.updatedAt, revision: v.revision,
          hasThumbnail: Boolean(v.thumbnail), commentCount: v.comments.length, reactionCount: v.reactions.length,
          canManage: manages(v),
        };
      }

      interface Loaded { video: CloudVideo; path: string; etag: string | null; personal: boolean; }
      async function load(id: string, shared = false): Promise<Loaded> {
        if (!validId(id)) throw new HttpError(404, "Video not found.");
        const initial = seed ? demoVideo(id) : null;
        if (initial) {
          const [common, personal] = await Promise.all([
            readRecord(videoPath(id)),
            shared || admin ? Promise.resolve(null) : readRecord(personalPath(visitor, id)),
          ]);
          const base = common?.data || initial;
          if (base.deleted) throw new HttpError(404, "Video not found.");
          if (personal) {
            if (personal.data.deleted) throw new HttpError(404, "Video not found.");
            return { video: personal.data, path: personalPath(visitor, id), etag: personal.etag, personal: true };
          }
          return { video: base, path: videoPath(id), etag: common?.etag || null, personal: false };
        }
        const record = await readRecord(videoPath(id));
        if (!record || record.data.deleted) throw new HttpError(404, "Video not found.");
        return { video: record.data, path: videoPath(id), etag: record.etag, personal: false };
      }

      async function access(id: string) {
        const loaded = await load(id);
        if (!unlocked(loaded.video)) throw new HttpError(401, "This video requires a passcode.", true);
        return loaded;
      }

      async function mutate(id: string, change: (v: CloudVideo) => void | Promise<void>, kind: "manage" | "feedback" | "view" = "manage") {
        for (let attempt = 0; attempt < 6; attempt++) {
          const loaded = await load(id, kind === "view");
          const v = loaded.video;
          if (kind === "manage" && !manages(v)) throw new HttpError(403, "Only the person who published this video can change it.");
          if (kind !== "manage" && !unlocked(v)) throw new HttpError(401, "This video requires a passcode.", true);
          let target = loaded.path;
          let etag = loaded.etag;
          if (v.demo && !admin && kind === "manage" && !loaded.personal) {
            target = personalPath(visitor, id);
            etag = null;
          }
          await change(v);
          if (kind !== "view") v.updatedAt = new Date().toISOString();
          try {
            const saved = await store.write(target, JSON.stringify(v), etag);
            if (cache.size > 1000) cache.clear();
            cache.set(target, { etag: saved, data: structuredClone(v) });
            return v;
          } catch (error) {
            if (!(error instanceof ConflictError)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1) + Math.random() * 50));
          }
        }
        throw new HttpError(409, "This video changed at the same time. Try again.");
      }

      function encodeTicket(ticket: Ticket) {
        const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
        return `${payload}.${sign("upload:" + payload)}`;
      }
      function decodeTicket(value: unknown): Ticket {
        if (typeof value !== "string" || value.length > 4096) throw new HttpError(400, "Invalid upload ticket.");
        const [payload, signature] = value.split(".");
        if (!payload || !signature || !equal(signature, sign("upload:" + payload))) throw new HttpError(403, "Invalid upload ticket.");
        const ticket = JSON.parse(Buffer.from(payload, "base64url").toString()) as Ticket;
        if (ticket.visitor !== visitor || ticket.expires < Date.now()) throw new HttpError(403, "Upload ticket expired. Try uploading again.");
        return ticket;
      }

      if (pathname === "/api/session") {
        if (method === "GET") return json({
          owner: canCreate, authRequired: Boolean(adminToken), ffmpeg: false, maxUploadMb,
          hosted: true, admin,
        });
        if (method === "POST") {
          limit(`${ip}:admin`, 10, 15 * 60 * 1000);
          const b = await body();
          if (!adminToken || typeof b.token !== "string" || !equal(b.token, adminToken)) throw new HttpError(401, "Incorrect owner token.");
          issue("fc_owner", adminScope);
          return json({ ok: true });
        }
        if (method === "DELETE") {
          setCookie("fc_owner", "", 0);
          return new Response(null, { status: 204, headers });
        }
      }

      if (pathname === "/api/videos" && method === "GET") {
        const [objects, personalObjects] = await Promise.all([
          store.list(`${prefix}/videos/`),
          admin ? Promise.resolve([]) : store.list(`${prefix}/personal/${visitor}/`),
        ]);
        const [stored, personal] = await Promise.all([listed(objects), listed(personalObjects)]);
        const all = new Map<string, CloudVideo>();
        if (seed) for (const d of demoSpecs) all.set(`demo-${d.key}`, demoVideo(`demo-${d.key}`)!);
        for (const v of stored) all.set(v.id, v);
        for (const v of personal) {
          const base = all.get(v.id);
          if (base && !base.deleted) all.set(v.id, v);
        }
        const q = (url.searchParams.get("q") || "").trim().toLowerCase();
        const tag = (url.searchParams.get("tag") || "").toLowerCase();
        const privacy = url.searchParams.get("privacy") || "";
        const visible = [...all.values()].filter((v) => !v.deleted &&
          (v.privacy === "public" || admin || v.owner === visitor || (v.demo && personal.some((p) => p.id === v.id))));
        const sort = url.searchParams.get("sort");
        visible.sort((a, b) => sort === "views" ? b.views - a.views || b.createdAt.localeCompare(a.createdAt)
          : sort === "oldest" ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt));
        const rows = visible.map((v) => {
          const { comments: _c, reactions: _r, reactionCounts: _rc, ...video } = detail(v);
          return video;
        });
        const tags = [...new Set(rows.flatMap((v) => v.tags))].sort((a, b) => a.localeCompare(b));
        const videos = rows.filter((v) =>
          (!q || [v.title, v.description, ...v.tags].some((s) => s.toLowerCase().includes(q))) &&
          (!tag || v.tags.some((t) => t.toLowerCase() === tag)) &&
          (!privacy || v.privacy === privacy));
        return json({
          videos, tags,
          stats: {
            total: rows.length,
            views: rows.reduce((s, v) => s + v.views, 0),
            duration: rows.reduce((s, v) => s + v.trimEnd - v.trimStart, 0),
            size: rows.reduce((s, v) => s + v.size, 0),
            comments: rows.reduce((s, v) => s + v.commentCount, 0),
          },
        });
      }

      if (pathname === "/api/uploads" && method === "POST") {
        if (!canCreate) throw new HttpError(401, "Sign in as the workspace owner to continue.");
        const b = await body();
        const mime = b.type;
        if (mime !== "video/webm" && mime !== "video/mp4") throw new HttpError(415, "Only WebM and MP4 videos are supported.");
        const size = num(b.size, "Size");
        if (size <= 0) throw new HttpError(400, "This video file is empty.");
        if (size > maxBytes) throw new HttpError(413, `Upload exceeds the ${maxUploadMb} MB limit.`);
        const thumbSize = b.thumbnailSize == null ? 0 : num(b.thumbnailSize, "Thumbnail size");
        if (thumbSize < 0 || thumbSize > 5 * 1024 * 1024) throw new HttpError(400, "Thumbnail must be a JPEG image smaller than 5 MB.");
        limit(`${ip}:upload`, 30, 60 * 60 * 1000);

        const media = await store.list(`${prefix}/media/`);
        let used = media.reduce((s, m) => s + m.size, 0);
        const stale = media.filter((m) => m.uploadedAt && Date.now() - new Date(m.uploadedAt).getTime() > 24 * 60 * 60 * 1000);
        if (stale.length && used + size + thumbSize > maxStorageMb * 1024 * 1024 * 0.8) {
          const records = await listed(await store.list(`${prefix}/videos/`));
          const referenced = new Set(records.flatMap((v) => [v.file, v.thumbnail]).filter(Boolean));
          const abandoned = stale.filter((m) => !referenced.has(m.pathname)).slice(0, 100);
          if (abandoned.length) {
            await store.remove(abandoned.map((m) => m.pathname));
            used -= abandoned.reduce((s, m) => s + m.size, 0);
          }
        }
        if (used + size + thumbSize > maxStorageMb * 1024 * 1024) {
          throw new HttpError(507, "Hosted storage is full. Delete a recording or use a self-hosted Framecast server.");
        }
        const id = randomUUID();
        const ticket: Ticket = {
          id, visitor,
          video: `${prefix}/media/${id}.${mime === "video/mp4" ? "mp4" : "webm"}`,
          thumbnail: thumbSize > 0 ? `${prefix}/media/${id}-thumb.jpg` : null,
          mime, expires: Date.now() + 2 * 60 * 60 * 1000,
        };
        return json({ id, video: ticket.video, thumbnail: ticket.thumbnail, ticket: encodeTicket(ticket) }, 201);
      }

      if (pathname === "/api/blob-upload" && method === "POST") {
        if (!canCreate) throw new HttpError(401, "Sign in as the workspace owner to continue.");
        const b = await body();
        if (b.type !== "blob.generate-presigned-url") throw new HttpError(400, "Unsupported upload request.");
        const payload = b.payload as Body | undefined;
        if (!payload) throw new HttpError(400, "Invalid upload request.");
        const ticket = decodeTicket(payload.clientPayload);
        if (await store.read(videoPath(ticket.id))) throw new HttpError(409, "This video has already been published.");
        if (payload.pathname === ticket.video) {
          return json(await store.authorizeUpload(request, b, ticket.video, ticket.mime, maxBytes));
        }
        if (ticket.thumbnail && payload.pathname === ticket.thumbnail) {
          return json(await store.authorizeUpload(request, b, ticket.thumbnail, "image/jpeg", 5 * 1024 * 1024));
        }
        throw new HttpError(403, "This upload path is not allowed.");
      }

      if (pathname === "/api/uploads" && method === "DELETE") {
        const b = await body();
        const ticket = decodeTicket(b.ticket);
        if (await store.read(videoPath(ticket.id))) throw new HttpError(409, "This video has already been published.");
        await store.remove([ticket.video, ...(ticket.thumbnail ? [ticket.thumbnail] : [])]);
        return new Response(null, { status: 204, headers });
      }

      if (pathname === "/api/videos" && method === "POST") {
        if (!canCreate) throw new HttpError(401, "Sign in as the workspace owner to continue.");
        const b = await body();
        const ticket = decodeTicket(b.ticket);
        const title = str(b.title ?? "Untitled recording", "Title", 160);
        const description = str(b.description ?? "", "Description", 4000, true);
        const tags = b.tags === undefined ? [] : tagsOf(b.tags);
        const privacy = privacyOf(b.privacy ?? "public");
        const duration = num(b.duration, "Duration");
        if (duration <= 0 || duration > 86400) throw new HttpError(400, "Could not determine the video duration. Provide a valid duration in seconds.");
        const passwordHash = privacy === "password" ? await hashPassword(b.password) : null;

        const [info, bytes] = await Promise.all([store.info(ticket.video), store.prefixBytes(ticket.video)]);
        if (!info) throw new HttpError(400, "The uploaded video was not found. Try uploading again.");
        if (info.size <= 0) throw new HttpError(400, "This video file is empty.");
        if (info.size > maxBytes) throw new HttpError(413, `Upload exceeds the ${maxUploadMb} MB limit.`);
        if (detectVideo(bytes) !== ticket.mime) throw new HttpError(415, "Only WebM and MP4 videos are supported.");
        if (ticket.thumbnail) {
          const [thumb, thumbBytes] = await Promise.all([store.info(ticket.thumbnail), store.prefixBytes(ticket.thumbnail)]);
          if (!thumb || thumb.size > 5 * 1024 * 1024 || !isJpeg(thumbBytes)) throw new HttpError(400, "Thumbnail must be a JPEG image smaller than 5 MB.");
        }
        const now = new Date().toISOString();
        const video: CloudVideo = {
          id: ticket.id, owner: visitor, title, description, tags, privacy, passwordHash,
          mime: ticket.mime, file: ticket.video, thumbnail: ticket.thumbnail,
          duration, size: info.size, views: 0, trimStart: 0, trimEnd: duration,
          chapters: [], comments: [], reactions: [], createdAt: now, updatedAt: now, revision: 1,
        };
        try {
          await store.write(videoPath(video.id), JSON.stringify(video), null);
        } catch (error) {
          if (error instanceof ConflictError) throw new HttpError(409, "This video has already been published.");
          throw error;
        }
        return json(detail(video), 201);
      }

      const match = /^\/api\/videos\/([^/]+)(?:\/(.*))?$/.exec(pathname);
      if (!match) throw new HttpError(404, "API endpoint not found.");
      const id = match[1];
      const action = match[2] || "";
      const read = method === "GET" || method === "HEAD";

      if (!action && read) return json(detail((await access(id)).video));

      if (action === "unlock" && method === "POST") {
        const { video: v } = await load(id);
        if (v.privacy !== "password" || !v.passwordHash) return json({ ok: true });
        limit(`${ip}:${id}`, 10, 15 * 60 * 1000);
        const b = await body();
        if (!(await verifyPassword(b.password, v.passwordHash))) throw new HttpError(401, "Incorrect passcode.");
        issue(`fc_v_${v.id}`, unlockScope(v));
        return json({ ok: true });
      }

      if ((action === "stream" || action === "thumbnail") && read) {
        const { video: v } = await access(id);
        const download = action === "stream" && url.searchParams.get("download") === "1";
        const file = action === "stream" ? v.file : v.thumbnail;
        if (!file) throw new HttpError(404, "Thumbnail not found.");
        if (v.demo) return redirect(file);
        return redirect(await store.mediaUrl(file, download));
      }

      if (!action && method === "PATCH") {
        const { video: current } = await load(id);
        if (!manages(current)) throw new HttpError(403, "Only the person who published this video can change it.");
        const b = await body();
        const changes: Partial<CloudVideo> = {};
        if (b.title !== undefined) changes.title = str(b.title, "Title", 160);
        if (b.description !== undefined) changes.description = str(b.description, "Description", 4000, true);
        if (b.tags !== undefined) changes.tags = tagsOf(b.tags);
        let newHash: string | null = null;
        if (b.privacy !== undefined) privacyOf(b.privacy);
        if (b.password !== undefined && b.password !== "") newHash = await hashPassword(b.password);
        const v = await mutate(id, (v) => {
          Object.assign(v, changes);
          if (b.privacy !== undefined || b.password !== undefined) {
            const privacy = b.privacy === undefined ? v.privacy : privacyOf(b.privacy);
            if (privacy === "password") {
              const hash = newHash || (v.privacy === "password" ? v.passwordHash : null);
              if (!hash) throw new HttpError(400, "Set a passcode for this video.");
              v.passwordHash = hash;
            } else v.passwordHash = null;
            v.privacy = privacy;
          }
        });
        return json(detail(v));
      }

      if (!action && method === "DELETE") {
        const loaded = await load(id);
        if (!manages(loaded.video)) throw new HttpError(403, "Only the person who published this video can delete it.");
        if (loaded.video.demo) {
          await mutate(id, (v) => { v.deleted = true; });
        } else {
          await store.remove([loaded.path]);
          cache.delete(loaded.path);
          await store.remove([loaded.video.file, ...(loaded.video.thumbnail ? [loaded.video.thumbnail] : [])]);
        }
        return new Response(null, { status: 204, headers });
      }

      if (action === "view" && method === "POST") {
        const { video } = await access(id);
        if (video.demo) {
          const shared = await mutate(id, (v) => { v.views++; }, "view");
          return json({ views: shared.views });
        }
        const v = await mutate(id, (v) => { v.views++; }, "view");
        return json({ views: v.views });
      }

      if (action === "trim" && method === "POST") {
        const b = await body();
        const start = num(b.start, "Start");
        const end = num(b.end, "End");
        const mode = b.mode ?? "playback";
        if (mode !== "playback" && mode !== "ffmpeg") throw new HttpError(400, "Trim mode must be playback or ffmpeg.");
        const v = await mutate(id, (v) => {
          if (start < 0 || end > v.duration + 0.01 || end - start < 0.1) {
            throw new HttpError(400, "Choose a trim range within the video, at least 0.1 seconds long.");
          }
          v.trimStart = start;
          v.trimEnd = Math.min(end, v.duration);
        });
        return json({ video: detail(v), mode: "playback", fallback: mode === "ffmpeg" });
      }

      if (action === "restore" && method === "POST") {
        const v = await mutate(id, (v) => { v.trimStart = 0; v.trimEnd = v.duration; v.revision++; });
        return json(detail(v));
      }

      if (action === "chapters" && method === "PUT") {
        const b = await body();
        if (!Array.isArray(b.chapters) || b.chapters.length > 100) throw new HttpError(400, "Use an array of up to 100 chapters.");
        const input = b.chapters;
        const v = await mutate(id, (v) => {
          const chapters = input.map((item) => {
            if (!item || typeof item !== "object") throw new HttpError(400, "Invalid chapter.");
            const c = item as Body;
            const time = num(c.time, "Chapter time");
            if (time < 0 || time > v.duration) throw new HttpError(400, "Chapter time is outside the video.");
            return { time, title: str(c.title, "Chapter title", 120) };
          }).sort((a, b) => a.time - b.time);
          for (let i = 1; i < chapters.length; i++) {
            if (Math.abs(chapters[i].time - chapters[i - 1].time) < 0.01) throw new HttpError(400, "Two chapters cannot start at the same time.");
          }
          v.chapters = chapters;
        });
        return json(detail(v));
      }

      if (action === "comments" && method === "POST") {
        const b = await body();
        const author = str(b.author ?? "Guest", "Name", 60);
        const text = str(b.body, "Comment", 2000);
        const time = num(b.time, "Timestamp");
        limit(`${ip}:feedback`, 120, 15 * 60 * 1000);
        const commentId = randomUUID();
        const v = await mutate(id, (v) => {
          if (time < 0 || time > v.duration + 0.05) throw new HttpError(400, "Timestamp is outside the video.");
          if (v.comments.length >= 500) throw new HttpError(409, "This video has reached its comment limit.");
          v.comments.push({ id: commentId, author, body: text, time: Math.min(time, v.duration), createdAt: new Date().toISOString() });
        }, "feedback");
        return json(detail(v), 201);
      }

      if (action.startsWith("comments/") && method === "DELETE") {
        const commentId = action.slice("comments/".length);
        const v = await mutate(id, (v) => {
          const index = v.comments.findIndex((c) => c.id === commentId);
          if (index < 0) throw new HttpError(404, "Comment not found.");
          v.comments.splice(index, 1);
        });
        return json(detail(v));
      }

      if (action === "reactions" && method === "POST") {
        const b = await body();
        if (typeof b.emoji !== "string" || !(EMOJIS as readonly string[]).includes(b.emoji)) throw new HttpError(400, "Unsupported reaction.");
        const emoji = b.emoji as Emoji;
        const time = num(b.time, "Timestamp");
        limit(`${ip}:feedback`, 120, 15 * 60 * 1000);
        const reactionId = randomUUID();
        const v = await mutate(id, (v) => {
          if (time < 0 || time > v.duration + 0.05) throw new HttpError(400, "Timestamp is outside the video.");
          if (v.reactions.length >= 2000) throw new HttpError(409, "This video has reached its reaction limit.");
          v.reactions.push({ id: reactionId, emoji, time: Math.min(time, v.duration), createdAt: new Date().toISOString() });
        }, "feedback");
        return json(detail(v), 201);
      }

      throw new HttpError(404, "API endpoint not found.");
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message, ...(error.locked ? { locked: true } : {}) }, error.status);
      console.error(error);
      return json({ error: "Internal server error." }, 500);
    }
  };
}
