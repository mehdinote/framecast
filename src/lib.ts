import type { Video } from "../shared/types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public locked = false) { super(message); }
}

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    let locked = false;
    try {
      const data = await response.json();
      message = data.error || message;
      locked = Boolean(data.locked);
    } catch { /* Keep the HTTP status message. */ }
    throw new ApiError(response.status, message, locked);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export function send<T>(url: string, method: string, data?: unknown): Promise<T> {
  return api<T>(url, { method, body: data === undefined ? undefined : JSON.stringify(data) });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("Could not copy the link.");
}

export function shareUrl(id: string) {
  return `${window.location.origin}/v/${id}`;
}

export function mediaUrl(video: Pick<Video, "id" | "revision">, kind: "stream" | "thumbnail", viewer = false, download = false) {
  const params = new URLSearchParams({ r: String(video.revision) });
  if (viewer) params.set("viewer", "1");
  if (download) params.set("download", "1");
  return `/api/videos/${video.id}/${kind}?${params}`;
}

export function dateLabel(iso: string) {
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "Just now";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`;
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export interface ClipInfo {
  blob: Blob;
  duration: number;
  thumbnail: Blob | null;
  url: string;
}

export function validateClip(file: File) {
  if (!/\.(webm|mp4)$/i.test(file.name) && !["video/webm", "video/mp4"].includes(file.type.split(";")[0])) {
    throw new Error("Choose a .webm or .mp4 video.");
  }
  if (file.size === 0) throw new Error("This video file is empty.");
}

export async function inspectClip(blob: Blob, knownDuration?: number): Promise<ClipInfo> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("The browser could not read this video.")), 15000);
      video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
      video.onerror = () => { clearTimeout(timer); reject(new Error("The browser could not decode this video.")); };
      video.src = url;
    });
    if (!Number.isFinite(video.duration) && !knownDuration) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); video.removeEventListener("durationchange", changed); resolve(); };
        const changed = () => { if (Number.isFinite(video.duration)) done(); };
        const timer = window.setTimeout(done, 5000);
        video.addEventListener("durationchange", changed);
        video.currentTime = 1e7;
      });
    }
    const duration = knownDuration || video.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Could not determine the video duration.");
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = window.setTimeout(done, 3000);
      video.onseeked = done;
      video.currentTime = Math.min(0.5, duration / 3);
    });
    let thumbnail: Blob | null = null;
    if (video.videoWidth && video.videoHeight) {
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = Math.round(960 * video.videoHeight / video.videoWidth);
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      thumbnail = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    }
    return { blob, duration, thumbnail, url };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

export interface UploadMeta {
  title: string;
  description: string;
  tags: string[];
  privacy: string;
  password: string;
}

export function uploadClip(clip: ClipInfo, meta: UploadMeta, progress: (n: number) => void): Promise<Video> {
  if (import.meta.env.VITE_STORAGE_MODE === "vercel") {
    return import("./cloud-upload").then((module) => module.uploadCloudClip(clip, meta, progress));
  }
  return new Promise((resolve, reject) => {
    const form = new FormData();
    const mp4 = clip.blob.type.includes("mp4") || (clip.blob instanceof File && /\.mp4$/i.test(clip.blob.name));
    form.append("title", meta.title);
    form.append("description", meta.description);
    form.append("tags", JSON.stringify(meta.tags));
    form.append("privacy", meta.privacy);
    if (meta.privacy === "password") form.append("password", meta.password);
    form.append("duration", String(clip.duration));
    form.append("video", clip.blob, mp4 ? "video.mp4" : "video.webm");
    if (clip.thumbnail) form.append("thumbnail", clip.thumbnail, "thumbnail.jpg");
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/videos");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100));
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as Video);
        else reject(new Error(data.error || "Upload failed."));
      } catch {
        reject(new Error(`Upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload interrupted. Check your connection and try again."));
    xhr.send(form);
  });
}
