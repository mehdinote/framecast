export type Privacy = "public" | "unlisted" | "password";
export const EMOJIS = ["🔥", "👏", "👀", "❤️", "💡"] as const;
export type Emoji = (typeof EMOJIS)[number];

export interface Chapter { time: number; title: string }
export interface Comment { id: string; author: string; body: string; time: number; createdAt: string }
export interface Reaction { id: string; emoji: Emoji; time: number; createdAt: string }

export interface Video {
  canManage?: boolean;
  id: string;
  title: string;
  description: string;
  tags: string[];
  privacy: Privacy;
  mime: string;
  duration: number;
  size: number;
  views: number;
  trimStart: number;
  trimEnd: number;
  trimmed: boolean;
  chapters: Chapter[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  hasThumbnail: boolean;
  commentCount: number;
  reactionCount: number;
}

export interface VideoDetail extends Video {
  comments: Comment[];
  reactions: Reaction[];
  reactionCounts: Record<string, number>;
  canManage: boolean;
}

export interface Session {
  hosted?: boolean;
  admin?: boolean;
  owner: boolean;
  authRequired: boolean;
  ffmpeg: boolean;
  maxUploadMb: number;
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
