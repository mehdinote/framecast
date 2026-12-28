import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft, Check, Download, Eye, Link2, LockKeyhole, Maximize, MessageSquare,
  Pause, Pencil, Play, Plus, RotateCcw, Scissors, Send, Settings2, Share2,
  Trash2, Volume2, VolumeX, ListVideo, Globe, X,
} from "lucide-react";
import { EMOJIS, formatBytes, formatTime, type Chapter, type Privacy, type VideoDetail } from "../shared/types";
import { api, ApiError, dateLabel, errorMessage, mediaUrl, send } from "./lib";
import { initials, Modal, PrivacyBadge, useCopy, useSession, useToast } from "./ui";

type Tab = "comments" | "chapters" | "trim";

export default function Watch() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const viewer = search.get("viewer") === "1";
  const { session } = useSession();
  return <WatchContent key={`${id}:${viewer}:${session.owner}`} id={id} viewer={viewer} />;
}

function WatchContent({ id, viewer }: { id: string; viewer: boolean }) {
  const toast = useToast();
  const copy = useCopy();
  const navigate = useNavigate();
  const { session } = useSession();
  const [search] = useSearchParams();
  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState("");
  const [passcode, setPasscode] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [tab, setTab] = useState<Tab>("comments");
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [buffered, setBuffered] = useState(0);
  const [modal, setModal] = useState<"share" | "edit" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");
  const [author, setAuthor] = useState(() => localStorage.getItem("framecast-name") || "");
  const [pinned, setPinned] = useState<number | null>(null);
  const [floating, setFloating] = useState<{ id: number; emoji: string }[]>([]);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [editingChapters, setEditingChapters] = useState(false);
  const [privacy, setPrivacy] = useState<Privacy>("public");
  const [newPassword, setNewPassword] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editTags, setEditTags] = useState("");
  const [formError, setFormError] = useState("");

  const player = useRef<HTMLVideoElement>(null);
  const playerWrap = useRef<HTMLDivElement>(null);
  const videoRef = useRef<VideoDetail | null>(null);
  videoRef.current = video;
  const viewed = useRef(false);
  const floatId = useRef(0);
  const previewTrim = useRef(false);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const endpoint = useCallback((suffix = "") => `/api/videos/${id}${suffix}${viewer ? "?viewer=1" : ""}`, [id, viewer]);

  useEffect(() => {
    let cancelled = false;
    api<VideoDetail>(endpoint()).then((v) => {
      if (cancelled) return;
      setVideo(v); setLocked(false); setError("");
      setTrimStart(v.trimStart); setTrimEnd(v.trimEnd);
    }).catch((e) => {
      if (cancelled) return;
      if (e instanceof ApiError && e.locked) setLocked(true);
      else setError(errorMessage(e));
    });
    return () => { cancelled = true; };
  }, [endpoint]);

  const loadedId = video?.id;
  useEffect(() => {
    if (!loadedId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api<VideoDetail>(endpoint()).then((v) => {
        setVideo((previous) => previous && previous.revision === v.revision ? v : previous);
      }).catch((e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
          setVideo(null);
          if (e.locked) setLocked(true);
          else setError(e.message);
        }
      });
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadedId, endpoint]);

  const bounds = useCallback(() => {
    const v = videoRef.current;
    if (!v) return { start: 0, end: 0 };
    if (tabRef.current === "trim" && v.canManage) {
      return previewTrim.current ? { start: trimBounds.current.start, end: trimBounds.current.end } : { start: 0, end: v.duration };
    }
    return { start: v.trimStart, end: v.trimEnd };
  }, []);
  const trimBounds = useRef({ start: 0, end: 0 });
  trimBounds.current = { start: trimStart, end: trimEnd };

  const seek = useCallback((value: number, play = false) => {
    const p = player.current;
    const v = videoRef.current;
    if (!p || !v) return;
    const editing = tabRef.current === "trim" && v.canManage;
    const min = editing ? 0 : v.trimStart;
    const max = editing ? v.duration : v.trimEnd;
    const next = Math.max(min, Math.min(max, value));
    p.currentTime = next;
    setTime(next);
    if (play) void p.play().catch(() => {});
  }, []);

  const togglePlay = useCallback(() => {
    const p = player.current;
    if (!p) return;
    if (p.paused) {
      const b = bounds();
      if (p.currentTime < b.start || p.currentTime >= b.end - 0.04) p.currentTime = b.start;
      void p.play().catch((e) => toast(errorMessage(e), true));
    } else p.pause();
  }, [bounds, toast]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const check = () => {
      const p = player.current;
      if (p) {
        const b = bounds();
        if (p.currentTime >= b.end) {
          p.pause();
          p.currentTime = b.end;
          previewTrim.current = false;
        }
        setTime(p.currentTime);
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [playing, bounds]);

  useEffect(() => {
    if (player.current) player.current.playbackRate = speed;
  }, [speed, video?.revision]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (modal || ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName) || target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      const p = player.current;
      if (!p) return;
      if (e.code === "Space") { e.preventDefault(); togglePlay(); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault(); seek(p.currentTime + (e.key === "ArrowLeft" ? -5 : 5));
      } else if (e.key.toLowerCase() === "m") {
        p.muted = !p.muted;
      } else if (e.key.toLowerCase() === "f") {
        void fullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modal, seek, togglePlay]);

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await playerWrap.current?.requestFullscreen();
    } catch (e) { toast(errorMessage(e), true); }
  }

  async function mutate(suffix: string, method: string, data?: unknown, message?: string) {
    const result = await send<VideoDetail>(endpoint(suffix), method, data);
    setVideo(result);
    if (message) toast(message);
    return result;
  }

  function openModal(kind: "share" | "edit" | "delete") {
    if (!video) return;
    setFormError("");
    setPrivacy(video.privacy); setNewPassword("");
    setEditTitle(video.title); setEditDescription(video.description); setEditTags(video.tags.join(", "));
    setModal(kind);
  }

  async function applyTrim(mode: "playback" | "ffmpeg") {
    if (!video) return;
    setBusy(true);
    player.current?.pause();
    try {
      const result = await send<{ video: VideoDetail; mode: string; fallback: boolean }>(endpoint("/trim"), "POST", { start: trimStart, end: trimEnd, mode });
      setVideo(result.video);
      setTrimStart(result.video.trimStart); setTrimEnd(result.video.trimEnd);
      setTab("comments");
      previewTrim.current = false;
      if (result.video.revision === video.revision && player.current) player.current.currentTime = result.video.trimStart;
      toast(result.fallback ? "FFmpeg is unavailable. Saved playback trim instead." : result.mode === "ffmpeg" ? "Trimmed video exported" : "Playback trim saved");
    } catch (e) { toast(errorMessage(e), true); }
    finally { setBusy(false); }
  }

  async function restore() {
    setBusy(true);
    player.current?.pause();
    try {
      const v = await mutate("/restore", "POST", undefined, "Original video restored");
      setTrimStart(0); setTrimEnd(v.duration); setTab("comments");
      if (player.current) player.current.currentTime = 0;
    } catch (e) { toast(errorMessage(e), true); }
    finally { setBusy(false); }
  }

  async function react(emoji: string) {
    if (!video) return;
    try {
      await mutate("/reactions", "POST", { emoji, time: player.current?.currentTime ?? 0 });
      const n = ++floatId.current;
      setFloating((f) => [...f, { id: n, emoji }]);
      window.setTimeout(() => setFloating((f) => f.filter((item) => item.id !== n)), 1500);
    } catch (e) { toast(errorMessage(e), true); }
  }

  if (locked) return <div className="page narrow">
    <div className="panel unlock">
      <div className="stage-icon"><LockKeyhole size={28} /></div>
      <h1>This video is protected</h1>
      <p className="muted">Enter the passcode shared by the video owner to start watching.</p>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault(); setUnlocking(true); setError("");
        try {
          await send(endpoint("/unlock"), "POST", { password: passcode });
          const v = await api<VideoDetail>(endpoint());
          setVideo(v); setTrimStart(v.trimStart); setTrimEnd(v.trimEnd);
          setLocked(false); setPasscode("");
        } catch (err) { setError(errorMessage(err)); }
        finally { setUnlocking(false); }
      }}>
        <label className="field">Passcode<input type="password" autoComplete="off" required value={passcode} onChange={(e) => setPasscode(e.target.value)} autoFocus /></label>
        {error && <div className="alert" role="alert">{error}</div>}
        <button className="btn primary" disabled={unlocking}>{unlocking ? "Checking…" : "Unlock video"}</button>
      </form>
      <Link to="/" className="back-link"><ArrowLeft size={15} /> Back to library</Link>
    </div>
  </div>;

  if (!video) return <div className="page">{error
    ? <div className="empty panel"><h1>Video unavailable</h1><p>{error}</p><Link className="btn" to="/">Back to library</Link></div>
    : <div className="skeleton watch-skeleton" />}</div>;

  const manage = video.canManage;
  const editingTrim = tab === "trim" && manage;
  const timelineStart = editingTrim ? 0 : video.trimStart;
  const timelineEnd = editingTrim ? video.duration : video.trimEnd;
  const percent = (t: number) => Math.max(0, Math.min(100, (t - timelineStart) / Math.max(0.001, timelineEnd - timelineStart) * 100));
  const activeChapter = [...video.chapters].reverse().find((c) => c.time <= time + 0.05);

  function changeTab(next: Tab) {
    setTab(next);
    previewTrim.current = false;
    if (next === "trim" && video) {
      setTrimStart(video.trimStart); setTrimEnd(video.trimEnd);
    } else if (video && player.current) {
      const p = player.current;
      if (p.currentTime < video.trimStart || p.currentTime > video.trimEnd) {
        p.currentTime = video.trimStart; setTime(video.trimStart);
      }
    }
  }

  return <div className="page watch-page">
    <div className="watch-top">
      <Link to="/" className="back-link"><ArrowLeft size={16} /> Back to library</Link>
      <div className="row">
        {viewer && <Link className="btn small" to={`/v/${id}`}>Exit viewer preview</Link>}
        <PrivacyBadge privacy={video.privacy} />
      </div>
    </div>

    <div className="watch-layout">
      <div className="watch-main">
        <div className="player" ref={playerWrap}>
          <div className="video-surface">
            <video key={video.revision} ref={player} src={mediaUrl(video, "stream", viewer)}
              poster={video.hasThumbnail ? mediaUrl(video, "thumbnail", viewer) : undefined}
              playsInline preload="metadata"
              onClick={togglePlay}
              onLoadedMetadata={(e) => {
                const p = e.currentTarget;
                const requested = Number(search.get("t"));
                const initial = search.has("t") && Number.isFinite(requested) ? Math.max(video.trimStart, Math.min(video.trimEnd, requested)) : video.trimStart;
                p.currentTime = initial;
                p.playbackRate = speed;
                p.muted = muted;
                p.volume = volume;
                setTime(initial);
              }}
              onPlay={(e) => {
                const p = e.currentTarget;
                const b = bounds();
                if (p.currentTime < b.start || p.currentTime >= b.end - 0.02) p.currentTime = b.start;
                setPlaying(true);
                if (!viewed.current) {
                  viewed.current = true;
                  send<{ views: number }>(endpoint("/view"), "POST").then(({ views }) => {
                    setVideo((v) => v ? { ...v, views } : v);
                  }).catch(() => { viewed.current = false; });
                }
              }}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(e) => {
                const p = e.currentTarget;
                const b = bounds();
                if (!p.paused && p.currentTime >= b.end) { p.pause(); p.currentTime = b.end; }
                setTime(p.currentTime);
              }}
              onVolumeChange={(e) => { setMuted(e.currentTarget.muted); setVolume(e.currentTarget.volume); }}
              onProgress={(e) => {
                const p = e.currentTarget;
                for (let i = 0; i < p.buffered.length; i++) {
                  if (p.buffered.start(i) <= p.currentTime && p.buffered.end(i) >= p.currentTime) setBuffered(p.buffered.end(i));
                }
              }}
              onError={() => toast("The video could not be played. Try downloading the file.", true)}
            />
            {!playing && <button className="big-play" onClick={togglePlay} aria-label="Play video"><Play size={28} fill="currentColor" /></button>}
            <div className="floating-reactions" aria-hidden="true">{floating.map((f) => <span key={f.id}>{f.emoji}</span>)}</div>
          </div>
          <div className="player-controls">
            <div className="timeline">
              <div className="timeline-track">
                <div className="timeline-buffer" style={{ width: `${percent(buffered)}%` }} />
                <div className="timeline-progress" style={{ width: `${percent(time)}%` }} />
              </div>
              <input type="range" aria-label="Seek video" min={timelineStart} max={timelineEnd} step={0.01} value={Math.max(timelineStart, Math.min(timelineEnd, time))} onChange={(e) => seek(Number(e.target.value))} />
              {video.chapters.filter((c) => c.time > timelineStart && c.time < timelineEnd).map((c) =>
                <span key={c.time} className="chapter-marker" style={{ left: `${percent(c.time)}%` }} title={c.title} />)}
            </div>
            <div className="reaction-markers" aria-label="Timeline reactions">
              {video.reactions.filter((r) => r.time >= timelineStart && r.time <= timelineEnd).slice(-30).map((r) =>
                <button key={r.id} style={{ left: `${percent(r.time)}%` }} title={`${r.emoji} at ${formatTime(r.time)}`} aria-label={`${r.emoji} reaction at ${formatTime(r.time)}`} onClick={() => seek(r.time)}>{r.emoji}</button>)}
            </div>
            <div className="control-row">
              <div className="row">
                <button className="icon-btn" onClick={togglePlay} aria-label={playing ? "Pause video" : "Play video"}>{playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}</button>
                <button className="icon-btn" onClick={() => { if (player.current) player.current.muted = !player.current.muted; }} aria-label={muted ? "Unmute" : "Mute"}>{muted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}</button>
                <input className="volume" aria-label="Volume" type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(e) => {
                  if (player.current) { player.current.volume = Number(e.target.value); player.current.muted = false; }
                }} />
                <span className="mono player-time">{formatTime(time)} <span>/ {formatTime(timelineEnd)}</span></span>
              </div>
              <div className="row">
                <select className="speed" aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                  {[0.75, 1, 1.25, 1.5, 2].map((s) => <option key={s} value={s}>{s}x</option>)}
                </select>
                <button className="icon-btn" onClick={() => void fullscreen()} aria-label="Toggle fullscreen"><Maximize size={18} /></button>
              </div>
            </div>
          </div>
        </div>

        <div className="watch-details">
          <div className="watch-title-row">
            <h1>{video.title}</h1>
            {manage && <button className="icon-btn" onClick={() => openModal("edit")} aria-label="Edit video details"><Pencil size={17} /></button>}
          </div>
          <div className="watch-meta">
            <span><Eye size={15} />{video.views} {video.views === 1 ? "view" : "views"}</span>
            <span>{new Date(video.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>
            <span>{formatTime(video.trimEnd - video.trimStart)}</span>
            <span>{video.mime === "video/webm" ? "WebM" : "MP4"} · {formatBytes(video.size)}</span>
          </div>
          <div className="watch-actions">
            <div className="reactions" aria-label="Add a reaction">
              {EMOJIS.map((emoji) => <button key={emoji} className="reaction" onClick={() => void react(emoji)} aria-label={`React with ${emoji}`}>
                <span>{emoji}</span><span className="reaction-count">{video.reactionCounts[emoji] || 0}</span>
              </button>)}
            </div>
          </div>
          <div className="share-actions">
            <button className="btn primary" onClick={() => void copy(video.id)}><Link2 size={16} /> Copy share link</button>
            <a className="btn" href={mediaUrl(video, "stream", viewer, true)} download><Download size={16} /> Download</a>
            {manage && <>
              <button className="btn" onClick={() => openModal("share")}><Share2 size={16} /> Sharing</button>
              <button className="btn ghost danger-text push-right" onClick={() => openModal("delete")} aria-label="Delete video"><Trash2 size={16} /></button>
            </>}
          </div>
          <div className="description-panel">
            <div className="author-row"><span className="avatar">F</span><div><strong>{manage ? "Personal studio" : "Framecast video"}</strong><small>{video.trimmed || video.trimStart > 0 || video.trimEnd < video.duration ? "Edited recording" : "Original recording"}</small></div></div>
            {video.description ? <p>{video.description}</p> : <p className="muted">No description added.</p>}
            {video.tags.length > 0 && <div className="card-tags">{video.tags.map((t) => <span className="tag" key={t}>#{t}</span>)}</div>}
          </div>
        </div>
      </div>

      <aside className="watch-side panel">
        <div className="side-tabs" role="tablist" aria-label="Video details">
          <button role="tab" aria-selected={tab === "comments"} className={tab === "comments" ? "selected" : ""} onClick={() => changeTab("comments")}><MessageSquare size={15} /> Comments <span>{video.comments.length}</span></button>
          <button role="tab" aria-selected={tab === "chapters"} className={tab === "chapters" ? "selected" : ""} onClick={() => changeTab("chapters")}><ListVideo size={15} /> Chapters</button>
          {manage && <button role="tab" aria-selected={tab === "trim"} className={tab === "trim" ? "selected" : ""} onClick={() => changeTab("trim")}><Scissors size={15} /> Trim</button>}
        </div>

        {tab === "comments" && <div className="side-content">
          <div className="side-intro"><h3>Conversation</h3><p>Feedback pinned to the moment it matters.</p></div>
          <div className="comments">
            {video.comments.length === 0 && <div className="side-empty"><MessageSquare size={25} /><p>No comments yet. Start the conversation.</p></div>}
            {video.comments.map((c, i) => <article className="comment" key={c.id}>
              <span className={`avatar color-${i % 4}`}>{initials(c.author)}</span>
              <div className="comment-content">
                <div className="comment-head"><strong>{c.author}</strong><time title={new Date(c.createdAt).toLocaleString()}>{dateLabel(c.createdAt)}</time>
                  {manage && <button className="comment-delete" aria-label="Delete comment" onClick={async () => {
                    try { await mutate(`/comments/${c.id}`, "DELETE", undefined, "Comment deleted"); }
                    catch (e) { toast(errorMessage(e), true); }
                  }}><X size={13} /></button>}
                </div>
                <button className="timestamp" disabled={c.time < video.trimStart || c.time > video.trimEnd} onClick={() => seek(c.time)}><Play size={10} fill="currentColor" />{formatTime(c.time)}</button>
                <p>{c.body}</p>
              </div>
            </article>)}
          </div>
          <form className="comment-form" onSubmit={async (e) => {
            e.preventDefault();
            if (!comment.trim() || busy) return;
            setBusy(true);
            try {
              const name = author.trim() || "Guest";
              await mutate("/comments", "POST", { author: name, body: comment, time: pinned ?? player.current?.currentTime ?? 0 });
              localStorage.setItem("framecast-name", name);
              setComment(""); setPinned(null);
            } catch (err) { toast(errorMessage(err), true); }
            finally { setBusy(false); }
          }}>
            <div className="comment-form-top">
              <input aria-label="Your name" placeholder="Your name" maxLength={60} value={author} onChange={(e) => setAuthor(e.target.value)} />
              <button type="button" className="timestamp" title="Pin comment to current playback time" onClick={() => setPinned(player.current?.currentTime ?? 0)}>{formatTime(pinned ?? time)}</button>
            </div>
            <textarea aria-label="Add a comment" placeholder="Leave a comment at this moment…" rows={3} maxLength={2000} required value={comment}
              onChange={(e) => {
                if (!comment && e.target.value) setPinned(player.current?.currentTime ?? 0);
                if (!e.target.value) setPinned(null);
                setComment(e.target.value);
              }} />
            <div className="row end"><button className="btn primary small" disabled={busy || !comment.trim()}><Send size={14} /> Post comment</button></div>
          </form>
        </div>}

        {tab === "chapters" && <div className="side-content">
          <div className="side-intro row between"><div><h3>Chapters</h3><p>Jump straight to the part you need.</p></div>
            {manage && !editingChapters && <button className="btn small" onClick={() => { setChapters(video.chapters.map((c) => ({ ...c }))); setEditingChapters(true); }}><Settings2 size={14} /> Edit</button>}
          </div>
          {!editingChapters ? <div className="chapters">
            {video.chapters.length === 0 && <div className="side-empty"><ListVideo size={25} /><p>No chapters yet.</p></div>}
            {video.chapters.map((c, i) => <button key={`${c.time}-${i}`} className={`chapter ${activeChapter?.time === c.time ? "active" : ""}`}
              disabled={c.time < video.trimStart || c.time > video.trimEnd} onClick={() => seek(c.time, true)}>
              <span className="chapter-number">{String(i + 1).padStart(2, "0")}</span><span className="grow"><strong>{c.title}</strong><small>{formatTime(c.time)}</small></span><Play size={14} />
            </button>)}
          </div> : <div className="chapter-editor stack">
            {chapters.map((c, i) => <div className="chapter-edit" key={i}>
              <label className="field">Seconds<input type="number" min={0} max={video.duration} step={0.1} value={c.time} onChange={(e) => setChapters((list) => list.map((item, j) => j === i ? { ...item, time: Number(e.target.value) } : item))} /></label>
              <label className="field grow">Title<input maxLength={120} value={c.title} onChange={(e) => setChapters((list) => list.map((item, j) => j === i ? { ...item, title: e.target.value } : item))} /></label>
              <button className="icon-btn" aria-label={`Remove chapter ${i + 1}`} onClick={() => setChapters((list) => list.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
            </div>)}
            <button className="btn" onClick={() => setChapters((list) => [...list, { time: Math.round((player.current?.currentTime ?? 0) * 10) / 10, title: "New chapter" }])}><Plus size={15} /> Add at current time</button>
            <div className="row end"><button className="btn" disabled={busy} onClick={() => setEditingChapters(false)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={async () => {
                setBusy(true);
                try { await mutate("/chapters", "PUT", { chapters }, "Chapters saved"); setEditingChapters(false); }
                catch (e) { toast(errorMessage(e), true); }
                finally { setBusy(false); }
              }}><Check size={15} /> Save</button></div>
          </div>}
        </div>}

        {tab === "trim" && manage && <div className="side-content trim-panel stack">
          <div><h3>Trim your video</h3><p className="muted small-text">Choose where your video starts and ends. The original is always kept, so you can restore it later.</p></div>
          <div className="trim-visual">
            {video.hasThumbnail && <img src={mediaUrl(video, "thumbnail")} alt="" />}
            <div className="trim-shade left" style={{ width: `${trimStart / video.duration * 100}%` }} />
            <div className="trim-shade right" style={{ width: `${(1 - trimEnd / video.duration) * 100}%` }} />
            <div className="trim-selection" style={{ left: `${trimStart / video.duration * 100}%`, width: `${Math.max(0, trimEnd - trimStart) / video.duration * 100}%` }} />
          </div>
          <div className="trim-summary"><span>Selected duration</span><strong className="mono">{Math.max(0, trimEnd - trimStart).toFixed(1)}s</strong></div>
          <label className="field"><span className="row between">Start <span className="mono">{trimStart.toFixed(1)}s</span></span>
            <input aria-label="Trim start" type="range" min={0} max={video.duration} step={0.1} value={trimStart} disabled={busy}
              onChange={(e) => { const n = Math.min(Number(e.target.value), Math.max(0, trimEnd - 0.1)); setTrimStart(n); seek(n); }} />
          </label>
          <button className="btn small align-start" disabled={busy} onClick={() => setTrimStart(Math.min(player.current?.currentTime ?? 0, Math.max(0, trimEnd - 0.1)))}>Set start to current time</button>
          <label className="field"><span className="row between">End <span className="mono">{trimEnd.toFixed(1)}s</span></span>
            <input aria-label="Trim end" type="range" min={0} max={video.duration} step={0.1} value={trimEnd} disabled={busy}
              onChange={(e) => { const n = Math.max(Number(e.target.value), Math.min(video.duration, trimStart + 0.1)); setTrimEnd(n); seek(n); }} />
          </label>
          <button className="btn small align-start" disabled={busy} onClick={() => setTrimEnd(Math.max(player.current?.currentTime ?? 0, Math.min(video.duration, trimStart + 0.1)))}>Set end to current time</button>
          <button className="btn" disabled={busy || trimEnd - trimStart < 0.1} onClick={() => {
            previewTrim.current = true;
            if (player.current) {
              player.current.currentTime = trimStart;
              void player.current.play().catch((e) => toast(errorMessage(e), true));
            }
          }}><Play size={15} /> Preview selection</button>
          <div className="divider" />
          <button className="btn primary" disabled={busy || trimEnd - trimStart < 0.1} onClick={() => void applyTrim("playback")}><Scissors size={16} /> Save playback trim</button>
          <p className="hint">Changes playback boundaries instantly without re-encoding.</p>
          <button className="btn" disabled={busy || !session.ffmpeg || trimEnd - trimStart < 0.1} onClick={() => void applyTrim("ffmpeg")}><Download size={16} />{busy ? "Processing…" : "Export trimmed video"}</button>
          <p className="hint">{session.ffmpeg ? "Creates a shorter file for downloads and playback using FFmpeg." : session.hosted ? "Playback trimming is available on this hosted site. Export shorter files with a self-hosted server." : "FFmpeg is not installed. Playback trimming is still available."}</p>
          <div className="divider" />
          <button className="btn ghost" disabled={busy || (!video.trimmed && video.trimStart === 0 && video.trimEnd === video.duration)} onClick={() => void restore()}><RotateCcw size={15} /> Restore original</button>
        </div>}
      </aside>
    </div>

    {modal === "edit" && <Modal title="Edit video details" onClose={() => { if (!busy) setModal(null); }}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setFormError("");
        try {
          await mutate("", "PATCH", { title: editTitle, description: editDescription, tags: editTags.split(",").map((t) => t.trim()).filter(Boolean) }, "Video updated");
          setModal(null);
        } catch (err) { setFormError(errorMessage(err)); }
        finally { setBusy(false); }
      }}>
        <label className="field">Title<input required maxLength={160} value={editTitle} onChange={(e) => setEditTitle(e.target.value)} /></label>
        <label className="field">Description<textarea rows={4} maxLength={4000} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} /></label>
        <label className="field">Tags<input value={editTags} onChange={(e) => setEditTags(e.target.value)} /><small>Separate tags with commas.</small></label>
        {formError && <div className="alert">{formError}</div>}
        <div className="row end"><button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save changes</button></div>
      </form>
    </Modal>}

    {modal === "share" && <Modal title="Sharing & privacy" onClose={() => { if (!busy) setModal(null); }}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setFormError("");
        try {
          await mutate("", "PATCH", { privacy, ...(privacy === "password" && newPassword ? { password: newPassword } : {}) }, "Sharing settings saved");
          setModal(null);
        } catch (err) { setFormError(errorMessage(err)); }
        finally { setBusy(false); }
      }}>
        {([
          ["public", "Public", "Visible in the library and accessible to anyone.", Globe],
          ["unlisted", "Unlisted", "Hidden from the public library. Anyone with the link can watch.", Link2],
          ["password", "Passcode protected", "Viewers must enter a passcode to watch or download.", LockKeyhole],
        ] as const).map(([value, label, description, Icon]) => <label key={value} className={`privacy-option ${privacy === value ? "selected" : ""}`}>
          <input type="radio" name="privacy" value={value} checked={privacy === value} onChange={() => setPrivacy(value)} />
          <Icon size={18} /><span><strong>{label}</strong><small>{description}</small></span>
        </label>)}
        {privacy === "password" && <label className="field">Passcode<input type="password" minLength={4} maxLength={128} required={video.privacy !== "password"} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder={video.privacy === "password" ? "Leave blank to keep current passcode" : "At least 4 characters"} autoComplete="new-password" /></label>}
        {session.hosted ? <p className="hint">Your editing access is saved in this browser. Anyone with the link can watch according to the video's visibility setting.</p> : !session.authRequired && <p className="hint">This workspace is in local mode. Set ADMIN_TOKEN on your server to separate owner controls from viewer access.</p>}
        {formError && <div className="alert">{formError}</div>}
        <div className="row between">
          <Link className="btn ghost" to={`/v/${id}?viewer=1`} onClick={() => setModal(null)}><Eye size={15} /> Preview as viewer</Link>
          <button className="btn primary" disabled={busy}>Save sharing</button>
        </div>
      </form>
    </Modal>}

    {modal === "delete" && <Modal title="Delete video?" onClose={() => { if (!busy) setModal(null); }}>
      <p className="muted">This permanently deletes “{video.title}”, its comments, and its reactions.</p>
      <div className="row end modal-actions"><button className="btn" onClick={() => setModal(null)} disabled={busy}>Cancel</button>
        <button className="btn danger" disabled={busy} onClick={async () => {
          setBusy(true);
          try { await send(endpoint(), "DELETE"); toast("Video deleted"); navigate("/"); }
          catch (e) { toast(errorMessage(e), true); setBusy(false); }
        }}>Delete video</button></div>
    </Modal>}
  </div>;
}
