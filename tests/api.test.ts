import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp, type AppOptions } from "../server/app";
import { parseRange, probeDuration, run } from "../server/media";

const webm = fs.readFileSync(path.resolve("assets/demo-product.webm"));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-test-"));
const instances: ReturnType<typeof createApp>[] = [];
let sequence = 0;

function setup(options: Partial<AppOptions> = {}) {
  const dir = path.join(root, String(++sequence));
  const instance = createApp({ dataDir: dir, seed: false, adminToken: "test-owner-token", ...options });
  instances.push(instance);
  return { ...instance, dir };
}

async function ownerAgent(app: ReturnType<typeof createApp>["app"]) {
  const agent = request.agent(app);
  await agent.post("/api/session").send({ token: "test-owner-token" }).expect(200);
  return agent;
}

type Agent = ReturnType<typeof request.agent>;

function upload(agent: Agent, fields: Record<string, string> = {}) {
  const req = agent.post("/api/videos");
  for (const [key, value] of Object.entries({ title: "Test recording", duration: "18", ...fields })) {
    req.field(key, value);
  }
  return req.attach("video", webm, { filename: "clip.webm", contentType: "video/webm" });
}

function binary(res: any, callback: (error: Error | null, body?: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
  res.on("error", callback);
}

let main: ReturnType<typeof setup>;
let owner: Agent;
let id: string;

beforeAll(async () => {
  main = setup();
  owner = await ownerAgent(main.app);
  const response = await upload(owner, { tags: JSON.stringify(["Product", "Demo"]) }).expect(201);
  id = response.body.id;
});

afterAll(() => {
  for (const instance of instances) {
    try { instance.close(); } catch { /* Already closed by a persistence test. */ }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("uploads and streaming", () => {
  it("stores an uploaded video and its thumbnail", async () => {
    const res = await owner.get(`/api/videos/${id}`).expect(200);
    expect(res.body.title).toBe("Test recording");
    expect(res.body.duration).toBeCloseTo(18, 0);
    expect(res.body.mime).toBe("video/webm");
    expect(res.body.hasThumbnail).toBe(true);
    await request(main.app).get(`/api/videos/${id}/thumbnail`).expect(200);
  });

  it("rejects missing, disguised, and invalid uploads", async () => {
    await owner.post("/api/videos").expect(400);
    await owner.post("/api/videos").field("duration", "2")
      .attach("video", Buffer.from("not a video"), { filename: "fake.webm", contentType: "video/webm" }).expect(415);
    await upload(owner, { privacy: "password" }).expect(400);
    await upload(owner, { tags: "invalid" }).expect(400);
    const leftovers = fs.readdirSync(path.join(main.dir, "media")).filter((f) => f.startsWith("upload-"));
    expect(leftovers).toEqual([]);
  });

  it("accepts MP4 uploads", async () => {
    const file = path.join(root, "sample.mp4");
    await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
    const res = await owner.post("/api/videos").field("title", "MP4 clip")
      .attach("video", file).expect(201);
    expect(res.body.mime).toBe("video/mp4");
    await owner.delete(`/api/videos/${res.body.id}`).expect(204);
  });

  it("enforces upload size limits", async () => {
    const small = setup({ maxUploadMb: 0.001 });
    const agent = await ownerAgent(small.app);
    await upload(agent).expect(413);
  });

  it("serves complete videos and byte ranges", async () => {
    const full = await request(main.app).get(`/api/videos/${id}/stream`).buffer(true).parse(binary).expect(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    const content = full.body as Buffer;
    const partial = await request(main.app).get(`/api/videos/${id}/stream`).set("Range", "bytes=10-99").buffer(true).parse(binary).expect(206);
    expect(partial.headers["content-range"]).toBe(`bytes 10-99/${content.length}`);
    expect(partial.body).toEqual(content.subarray(10, 100));
    const suffix = await request(main.app).get(`/api/videos/${id}/stream`).set("Range", "bytes=-20").buffer(true).parse(binary).expect(206);
    expect(suffix.body).toEqual(content.subarray(content.length - 20));
    const open = await request(main.app).get(`/api/videos/${id}/stream`).set("Range", `bytes=${content.length - 5}-`).buffer(true).parse(binary).expect(206);
    expect(open.body).toEqual(content.subarray(content.length - 5));
  });

  it("returns 416 for unsatisfiable ranges and supports HEAD", async () => {
    const res = await request(main.app).get(`/api/videos/${id}/stream`).set("Range", "bytes=999999999-").expect(416);
    expect(res.headers["content-range"]).toMatch(/^bytes \*\/\d+$/);
    const head = await request(main.app).head(`/api/videos/${id}/stream`).expect(200);
    expect(Number(head.headers["content-length"])).toBeGreaterThan(0);
    expect(parseRange("bytes=8-2", 100)).toBeNull();
    expect(parseRange("bytes=-0", 100)).toBeNull();
    expect(parseRange("bytes=0-500", 100)).toEqual({ start: 0, end: 99 });
  });

  it("downloads videos as attachments and counts views", async () => {
    const res = await request(main.app).get(`/api/videos/${id}/stream?download=1`).expect(200);
    expect(res.headers["content-disposition"]).toContain("attachment;");
    const first = await request(main.app).post(`/api/videos/${id}/view`).expect(200);
    const second = await request(main.app).post(`/api/videos/${id}/view`).expect(200);
    expect(second.body.views).toBe(first.body.views + 1);
  });
});

describe("privacy", () => {
  it("requires owner authentication for management", async () => {
    await request(main.app).patch(`/api/videos/${id}`).send({ title: "Changed" }).expect(401);
    await request(main.app).delete(`/api/videos/${id}`).expect(401);
    await request(main.app).post("/api/videos").expect(401);
    await request(main.app).post("/api/session").send({ token: "wrong" }).expect(401);
    const agent = await ownerAgent(main.app);
    await agent.delete("/api/session").expect(200);
    expect((await agent.get("/api/session")).body.owner).toBe(false);
  });

  it("hides unlisted videos from the public library", async () => {
    await owner.patch(`/api/videos/${id}`).send({ privacy: "unlisted" }).expect(200);
    const list = await request(main.app).get("/api/videos").expect(200);
    expect(list.body.videos.some((v: { id: string }) => v.id === id)).toBe(false);
    await request(main.app).get(`/api/videos/${id}`).expect(200);
    await owner.patch(`/api/videos/${id}`).send({ privacy: "public" }).expect(200);
  });

  it("protects metadata, media, and interactions with a hashed passcode", async () => {
    const created = await upload(owner, { title: "Protected", privacy: "password", password: "open-sesame" }).expect(201);
    const pid = created.body.id;
    const viewer = request.agent(main.app);
    const locked = await viewer.get(`/api/videos/${pid}`).expect(401);
    expect(locked.body.locked).toBe(true);
    for (const kind of ["stream", "thumbnail"]) await viewer.get(`/api/videos/${pid}/${kind}`).expect(401);
    await viewer.post(`/api/videos/${pid}/comments`).send({ body: "Hello", time: 1 }).expect(401);
    await viewer.post(`/api/videos/${pid}/reactions`).send({ emoji: "🔥", time: 1 }).expect(401);
    await viewer.post(`/api/videos/${pid}/unlock`).send({ password: "wrong" }).expect(401);
    const row = main.db.prepare("SELECT password_hash FROM videos WHERE id=?").get(pid) as { password_hash: string };
    expect(row.password_hash).toMatch(/^scrypt:/);
    expect(row.password_hash).not.toContain("open-sesame");
    await viewer.post(`/api/videos/${pid}/unlock`).send({ password: "open-sesame" }).expect(200);
    const unlocked = await viewer.get(`/api/videos/${pid}`).expect(200);
    expect(unlocked.body.password_hash).toBeUndefined();
    await viewer.get(`/api/videos/${pid}/stream`).set("Range", "bytes=0-9").expect(206);
    await owner.patch(`/api/videos/${pid}`).send({ password: "new-passcode" }).expect(200);
    await viewer.get(`/api/videos/${pid}`).expect(401);
    await owner.get(`/api/videos/${pid}?viewer=1`).expect(401);
    await owner.delete(`/api/videos/${pid}`).expect(204);
  });

  it("limits repeated incorrect passcode attempts", async () => {
    const created = await upload(owner, { privacy: "password", password: "1234" }).expect(201);
    for (let i = 0; i < 10; i++) {
      await request(main.app).post(`/api/videos/${created.body.id}/unlock`).send({ password: "bad" }).expect(401);
    }
    await request(main.app).post(`/api/videos/${created.body.id}/unlock`).send({ password: "1234" }).expect(429);
    await owner.delete(`/api/videos/${created.body.id}`).expect(204);
  });

  it("rejects cross-origin mutations", async () => {
    await owner.patch(`/api/videos/${id}`).set("Origin", "https://other.example").send({ title: "No" }).expect(403);
  });
});

describe("timeline and feedback", () => {
  it("adds, sorts, validates, and deletes timestamped comments", async () => {
    await request(main.app).post(`/api/videos/${id}/comments`).send({ author: "Alex", body: "Later comment", time: 12 }).expect(201);
    const res = await request(main.app).post(`/api/videos/${id}/comments`).send({ author: "Sam", body: "Earlier comment", time: 3 }).expect(201);
    expect(res.body.comments.map((c: { body: string }) => c.body)).toEqual(["Earlier comment", "Later comment"]);
    await request(main.app).post(`/api/videos/${id}/comments`).send({ body: "", time: 1 }).expect(400);
    await request(main.app).post(`/api/videos/${id}/comments`).send({ body: "Outside", time: 99 }).expect(400);
    const cid = res.body.comments[0].id;
    await request(main.app).delete(`/api/videos/${id}/comments/${cid}`).expect(401);
    await owner.delete(`/api/videos/${id}/comments/${cid}`).expect(200);
  });

  it("records emoji reactions and returns counts", async () => {
    for (const emoji of ["🔥", "👏", "🔥", "👀", "❤️", "💡"]) {
      await request(main.app).post(`/api/videos/${id}/reactions`).send({ emoji, time: 4 }).expect(201);
    }
    const res = await request(main.app).get(`/api/videos/${id}`).expect(200);
    expect(res.body.reactionCounts).toEqual({ "🔥": 2, "👏": 1, "👀": 1, "❤️": 1, "💡": 1 });
    await request(main.app).post(`/api/videos/${id}/reactions`).send({ emoji: "invalid", time: 4 }).expect(400);
  });

  it("saves chapters in chronological order", async () => {
    const res = await owner.put(`/api/videos/${id}/chapters`).send({ chapters: [{ time: 10, title: "Second" }, { time: 0, title: "First" }] }).expect(200);
    expect(res.body.chapters.map((c: { title: string }) => c.title)).toEqual(["First", "Second"]);
    await owner.put(`/api/videos/${id}/chapters`).send({ chapters: [{ time: 1, title: "A" }, { time: 1, title: "B" }] }).expect(400);
    await request(main.app).put(`/api/videos/${id}/chapters`).send({ chapters: [] }).expect(401);
  });

  it("saves non-destructive trim bounds and falls back without FFmpeg", async () => {
    const local = setup({ ffmpeg: false, adminToken: "" });
    const agent = request.agent(local.app);
    const created = await upload(agent, { duration: "18" }).expect(201);
    const vid = created.body.id;
    const res = await agent.post(`/api/videos/${vid}/trim`).send({ start: 2, end: 8, mode: "ffmpeg" }).expect(200);
    expect(res.body.mode).toBe("playback");
    expect(res.body.fallback).toBe(true);
    expect(res.body.video.trimStart).toBe(2);
    expect(res.body.video.trimEnd).toBe(8);
    expect(res.body.video.trimmed).toBe(false);
    await agent.post(`/api/videos/${vid}/trim`).send({ start: 8, end: 2 }).expect(400);
    await agent.post(`/api/videos/${vid}/trim`).send({ start: -1, end: 2 }).expect(400);
    const restored = await agent.post(`/api/videos/${vid}/restore`).expect(200);
    expect(restored.body.trimStart).toBe(0);
    expect(restored.body.trimEnd).toBe(18);
  });

  it("exports a trimmed video with FFmpeg and restores the original", async () => {
    const res = await owner.post(`/api/videos/${id}/trim`).send({ start: 2, end: 11, mode: "ffmpeg" }).expect(200);
    expect(res.body.mode).toBe("ffmpeg");
    expect(res.body.video.trimmed).toBe(true);
    expect(res.body.video.duration).toBeCloseTo(9, 2);
    expect(res.body.video.chapters).toEqual([{ time: 8, title: "Second" }]);
    expect(res.body.video.reactions[0].time).toBe(2);
    const row = main.db.prepare("SELECT file FROM videos WHERE id=?").get(id) as { file: string };
    expect(await probeDuration(path.join(main.dir, "media", row.file))).toBeCloseTo(9, 0);

    const second = await owner.post(`/api/videos/${id}/trim`).send({ start: 1, end: 5, mode: "ffmpeg" }).expect(200);
    expect(second.body.video.duration).toBeCloseTo(4, 2);
    const restored = await owner.post(`/api/videos/${id}/restore`).expect(200);
    expect(restored.body.duration).toBeCloseTo(18, 0);
    expect(restored.body.trimmed).toBe(false);
    expect(restored.body.chapters).toHaveLength(2);
    expect(restored.body.comments[0].time).toBe(12);
  }, 60000);
});

describe("library management", () => {
  it("searches, filters, sorts, renames, and deletes videos", async () => {
    const created = await upload(owner, { title: "Quarterly planning", description: "Budget review", tags: JSON.stringify(["Finance"]) }).expect(201);
    const vid = created.body.id;
    const search = await owner.get("/api/videos").query({ q: "budget" }).expect(200);
    expect(search.body.videos.map((v: { id: string }) => v.id)).toEqual([vid]);
    const filtered = await owner.get("/api/videos").query({ tag: "finance" }).expect(200);
    expect(filtered.body.videos).toHaveLength(1);
    const sorted = await owner.get("/api/videos").query({ sort: "views" }).expect(200);
    expect(sorted.body.videos[0].id).toBe(id);
    await owner.patch(`/api/videos/${vid}`).send({ title: "Renamed plan" }).expect(200);
    expect((await owner.get(`/api/videos/${vid}`)).body.title).toBe("Renamed plan");
    await owner.patch(`/api/videos/${vid}`).send({ title: " " }).expect(400);
    await owner.delete(`/api/videos/${vid}`).expect(204);
    await owner.get(`/api/videos/${vid}`).expect(404);
    expect(fs.readdirSync(path.join(main.dir, "media")).some((f) => f.startsWith(vid))).toBe(false);
  });

  it("seeds a playable demo library only once and persists changes", async () => {
    const dir = path.join(root, "seeded");
    const first = createApp({ dataDir: dir, seed: true, ffmpeg: false });
    const list = await request(first.app).get("/api/videos").expect(200);
    expect(list.body.videos).toHaveLength(3);
    const video = await request(first.app).get(`/api/videos/${list.body.videos[0].id}`).expect(200);
    expect(video.body.chapters.length).toBeGreaterThan(0);
    expect(video.body.comments.length).toBeGreaterThan(0);
    expect(video.body.reactions.length).toBeGreaterThan(0);
    for (const v of list.body.videos) await request(first.app).delete(`/api/videos/${v.id}`).expect(204);
    first.close();
    const second = createApp({ dataDir: dir, seed: true, ffmpeg: false });
    instances.push(second);
    expect((await request(second.app).get("/api/videos")).body.videos).toHaveLength(0);
  });
});
