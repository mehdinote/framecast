import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function hasCommand(command: string): boolean {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return !result.error && result.status === 0;
}

export function run(command: string, args: string[], timeoutMs = 10 * 60 * 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-4000); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited with code ${code}: ${stderr}`));
    });
  });
}

export async function probeDuration(file: string): Promise<number | null> {
  try {
    const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file], 15000);
    const n = Number(out.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function detectVideo(file: string): "video/webm" | "video/mp4" | null {
  const fd = fs.openSync(file, "r");
  try {
    const b = Buffer.alloc(16);
    const n = fs.readSync(fd, b, 0, 16, 0);
    if (n >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
    if (n >= 12 && b.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function detectImage(file: string): string | null {
  const b = fs.readFileSync(file);
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function cutVideo(input: string, output: string, start: number, end: number, mime: string) {
  const codecs = mime === "video/webm"
    ? ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "2M", "-c:a", "libopus"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:a", "aac", "-movflags", "+faststart"];
  await run("ffmpeg", [
    "-y", "-v", "error", "-ss", start.toFixed(3), "-i", input,
    "-t", (end - start).toFixed(3), "-map", "0:v:0", "-map", "0:a:0?",
    ...codecs, output,
  ]);
}

export type ByteRange = { start: number; end: number };

export function parseRange(header: string, size: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0) return null;
  const [, a, b] = match;
  if (!a && !b) return null;
  if (!a) {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  const end = b ? Number(b) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

export function removeFile(file: string | null | undefined) {
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch { /* A later cleanup can remove an unavailable file. */ }
}
