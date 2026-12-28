import { uploadPresigned } from "@vercel/blob/client";
import type { Video } from "../shared/types";
import { api, send, type ClipInfo, type UploadMeta } from "./lib";

export async function uploadCloudClip(clip: ClipInfo, meta: UploadMeta, progress: (n: number) => void): Promise<Video> {
  const mp4 = clip.blob.type.includes("mp4") || (clip.blob instanceof File && /\.mp4$/i.test(clip.blob.name));
  const type = mp4 ? "video/mp4" : "video/webm";
  await api("/api/session");
  const prepared = await send<{ id: string; video: string; thumbnail: string | null; ticket: string }>(
    "/api/uploads", "POST", { type, size: clip.blob.size, thumbnailSize: clip.thumbnail?.size || 0 },
  );
  try {
    const video = clip.blob.type === type ? clip.blob : new Blob([clip.blob], { type });
    await uploadPresigned(prepared.video, video, {
      access: "private",
      handleUploadUrl: "/api/blob-upload",
      clientPayload: prepared.ticket,
      contentType: type,
      multipart: video.size > 8 * 1024 * 1024,
      onUploadProgress: ({ percentage }) => progress(Math.min(95, Math.round(percentage * 0.95))),
    });
    if (clip.thumbnail && prepared.thumbnail) {
      await uploadPresigned(prepared.thumbnail, clip.thumbnail, {
        access: "private",
        handleUploadUrl: "/api/blob-upload",
        clientPayload: prepared.ticket,
        contentType: "image/jpeg",
      });
    }
    const published = await send<Video>("/api/videos", "POST", {
      ticket: prepared.ticket,
      title: meta.title,
      description: meta.description,
      tags: meta.tags,
      privacy: meta.privacy,
      ...(meta.privacy === "password" ? { password: meta.password } : {}),
      duration: clip.duration,
    });
    progress(100);
    return published;
  } catch (error) {
    try { await send("/api/uploads", "DELETE", { ticket: prepared.ticket }); } catch { /* Preserve the original upload error. */ }
    throw error;
  }
}
