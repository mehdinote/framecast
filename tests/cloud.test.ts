import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createCloudHandler } from "../server/cloud";
import { ConflictError, type CloudStore } from "../server/cloud-store";

function memoryStore() {
  const objects = new Map<string, { data: Buffer; etag: string; contentType: string }>();
  let version = 0;
  function put(pathname: string, data: Buffer, contentType = "application/json") {
    const etag = String(++version);
    objects.set(pathname, { data, etag, contentType });
    return etag;
  }
  const store: CloudStore = {
    async read(p) {
      const o = objects.get(p);
      return o ? { data: o.data.toString(), etag: o.etag } : null;
    },
    async write(p, data, etag) {
      const current = objects.get(p);
      if (etag === null ? current : !current || current.etag !== etag) throw new ConflictError();
      return put(p, Buffer.from(data));
    },
    async list(prefix) {
      return [...objects].filter(([p]) => p.startsWith(prefix))
        .map(([pathname, o]) => ({ pathname, etag: o.etag, size: o.data.length }));
    },
    async info(p) {
      const o = objects.get(p);
      return o ? { pathname: p, etag: o.etag, size: o.data.length, contentType: o.contentType } : null;
    },
    async prefixBytes(p) { return objects.get(p)?.data.subarray(0, 16) || null; },
    async remove(paths) { for (const p of paths) objects.delete(p); },
    async mediaUrl(p, download) { return `https://storage.example/${p}${download ? "?download=1" : ""}`; },
    async authorizeUpload(_request, _body, pathname) { return { pathname }; },
  };
  return { store, objects, put };
}

function setup(adminToken?: string) {
  const memory = memoryStore();
  const handler = createCloudHandler({ store: memory.store, adminToken });
  function client() {
    const cookies = new Map<string, string>();
    return async (route: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) => {
      const headers: Record<string, string> = { ...extra };
      if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await handler(new Request("https://framecast.example" + route, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }));
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const i = pair.indexOf("=");
        cookies.set(pair.slice(0, i), pair.slice(i + 1));
      }
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : null, headers: response.headers };
    };
  }
  async function publish(call: ReturnType<typeof client>, fields: Record<string, unknown> = {}) {
    await call("/api/session");
    const video = fs.readFileSync(path.resolve("assets/demo-product.webm"));
    const thumb = fs.readFileSync(path.resolve("assets/demo-product.jpg"));
    const prepared = await call("/api/uploads", "POST", { type: "video/webm", size: video.length, thumbnailSize: thumb.length });
    expect(prepared.status).toBe(201);
    const p = prepared.data;
    const authorized = await call("/api/blob-upload", "POST", {
      type: "blob.generate-presigned-url",
      payload: { pathname: p.video, clientPayload: p.ticket, multipart: false },
    });
    expect(authorized.status).toBe(200);
    memory.put(p.video, video, "video/webm");
    memory.put(p.thumbnail, thumb, "image/jpeg");
    const result = await call("/api/videos", "POST", {
      ticket: p.ticket, title: "Shared recording", description: "", tags: ["Test"],
      privacy: "unlisted", duration: 18, ...fields,
    });
    expect(result.status).toBe(201);
    return { video: result.data, prepared: p };
  }
  return { ...memory, client, publish, handler };
}

describe("Vercel Blob API", () => {
  it("lists demo videos and serves rewritten routes", async () => {
    const s = setup();
    const c = s.client();
    const list = await c("/api/handler?__framecast_path=videos");
    expect(list.status).toBe(200);
    expect(list.data.videos).toHaveLength(3);
    const stream = await c("/api/videos/demo-product/stream");
    expect(stream.status).toBe(307);
    expect(stream.headers.get("location")).toBe("/demo/demo-product.webm");
  });

  it("shares published videos across visitors and protects owner controls", async () => {
    const s = setup();
    const owner = s.client();
    const visitor = s.client();
    const { video, prepared } = await s.publish(owner);
    const route = `/api/videos/${video.id}`;
    const seen = await visitor(route);
    expect(seen.status).toBe(200);
    expect(seen.data.canManage).toBe(false);
    expect(JSON.stringify(seen.data)).not.toContain("passwordHash");
    expect((await visitor("/api/videos")).data.videos.some((v: { id: string }) => v.id === video.id)).toBe(false);
    expect((await owner("/api/videos")).data.videos.some((v: { id: string }) => v.id === video.id)).toBe(true);
    expect((await visitor(route + "/stream")).status).toBe(307);
    expect((await visitor(route, "PATCH", { title: "Changed" })).status).toBe(403);
    expect((await visitor(route, "DELETE")).status).toBe(403);
    expect((await visitor("/api/blob-upload", "POST", {
      type: "blob.generate-presigned-url",
      payload: { pathname: prepared.video, clientPayload: prepared.ticket },
    })).status).toBe(403);

    expect((await owner(route, "PATCH", { title: "Updated", privacy: "public" })).data.title).toBe("Updated");
    expect((await owner(route + "/trim", "POST", { start: 2, end: 10 })).data.video.trimStart).toBe(2);
    expect((await owner(route + "/chapters", "PUT", { chapters: [{ time: 3, title: "Middle" }] })).data.chapters).toHaveLength(1);
    await Promise.all([
      visitor(route + "/comments", "POST", { author: "Visitor", body: "First", time: 4 }),
      visitor(route + "/comments", "POST", { author: "Visitor", body: "Second", time: 5 }),
      visitor(route + "/reactions", "POST", { emoji: "🔥", time: 4 }),
    ]);
    const final = await owner(route);
    expect(final.data.comments).toHaveLength(2);
    expect(final.data.reactions).toHaveLength(1);
    expect((await visitor(route + "/view", "POST")).data.views).toBe(1);
    expect((await owner(route + "/restore", "POST")).data.trimStart).toBe(0);
    expect((await owner(route, "DELETE")).status).toBe(204);
    expect((await visitor(route)).status).toBe(404);
    expect(s.objects.has(prepared.video)).toBe(false);
  });

  it("protects passcode videos and their media", async () => {
    const s = setup();
    const owner = s.client();
    const visitor = s.client();
    const { video } = await s.publish(owner, { privacy: "password", password: "secret-pass" });
    const route = `/api/videos/${video.id}`;
    const locked = await visitor(route);
    expect(locked.status).toBe(401);
    expect(locked.data.locked).toBe(true);
    expect((await visitor(route + "/stream")).status).toBe(401);
    expect((await visitor(route + "/thumbnail")).status).toBe(401);
    expect((await visitor(route + "/unlock", "POST", { password: "wrong" })).status).toBe(401);
    expect((await visitor(route + "/unlock", "POST", { password: "secret-pass" })).status).toBe(200);
    expect((await visitor(route + "/stream")).status).toBe(307);
    expect((await owner(route + "?viewer=1")).status).toBe(401);
  });

  it("keeps each visitor's demo edits separate", async () => {
    const s = setup();
    const a = s.client();
    const b = s.client();
    expect((await a("/api/videos/demo-product/trim", "POST", { start: 3, end: 8 })).status).toBe(200);
    expect((await a("/api/videos/demo-product")).data.trimStart).toBe(3);
    expect((await b("/api/videos/demo-product")).data.trimStart).toBe(0);
    expect((await a("/api/videos/demo-product", "DELETE")).status).toBe(204);
    expect((await a("/api/videos")).data.videos).toHaveLength(2);
    expect((await b("/api/videos")).data.videos).toHaveLength(3);
  });

  it("rejects cross-origin writes, oversized uploads, and unauthorized upload paths", async () => {
    const s = setup("admin-secret");
    const c = s.client();
    expect((await c("/api/uploads", "POST", {}, { origin: "https://other.example" })).status).toBe(403);
    expect((await c("/api/uploads", "POST", { type: "video/webm", size: 201 * 1024 * 1024 })).status).toBe(413);
    const p = (await c("/api/uploads", "POST", { type: "video/webm", size: 100 })).data;
    expect((await c("/api/blob-upload", "POST", {
      type: "blob.generate-presigned-url",
      payload: { pathname: "framecast/production/settings/secret.json", clientPayload: p.ticket },
    })).status).toBe(403);
    const { video } = await s.publish(c);
    const admin = s.client();
    expect((await admin("/api/session", "POST", { token: "admin-secret" })).status).toBe(200);
    expect((await admin(`/api/videos/${video.id}`, "PATCH", { title: "Moderated" })).status).toBe(200);
  });
});
