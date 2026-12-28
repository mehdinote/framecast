import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Clock3, Eye, Film, LayoutGrid, Link2, List, MessageSquare, MoreHorizontal, Pencil, Play, Search, Trash2, UploadCloud, Video, HardDrive } from "lucide-react";
import { formatBytes, formatTime, type Video as VideoType } from "../shared/types";
import { api, dateLabel, errorMessage, inspectClip, mediaUrl, send, validateClip, type ClipInfo } from "./lib";
import { Modal, PrivacyBadge, useCopy, useSession, useToast } from "./ui";
import { Publish } from "./Publish";

interface LibraryData {
  videos: VideoType[];
  tags: string[];
  stats: { total: number; views: number; duration: number; size: number; comments: number };
}

export default function Library() {
  const { session } = useSession();
  const toast = useToast();
  const copy = useCopy();
  const navigate = useNavigate();
  const [data, setData] = useState<LibraryData | null>(null);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [sort, setSort] = useState("newest");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState<string | null>(null);
  const [rename, setRename] = useState<VideoType | null>(null);
  const [remove, setRemove] = useState<VideoType | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [clip, setClip] = useState<ClipInfo | null>(null);
  const [clipTitle, setClipTitle] = useState("");
  const [dragging, setDragging] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (tag) params.set("tag", tag);
      if (privacy) params.set("privacy", privacy);
      params.set("sort", sort);
      api<LibraryData>(`/api/videos?${params}`).then((result) => {
        if (!cancelled) { setData(result); setError(""); }
      }).catch((e) => { if (!cancelled) setError(errorMessage(e)); });
    }, query ? 150 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, tag, privacy, sort, reload, session.owner]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) && !target.isContentEditable) {
        e.preventDefault(); search.current?.focus();
      }
      if (e.key === "Escape") setMenu(null);
    };
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".card-menu-wrap")) setMenu(null);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("click", close);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("click", close); };
  }, []);

  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  async function takeFile(file?: File) {
    if (!file) return;
    try {
      validateClip(file);
      if (file.size > session.maxUploadMb * 1024 * 1024) throw new Error(`Upload exceeds the ${session.maxUploadMb} MB limit.`);
      setClip(await inspectClip(file));
      setClipTitle(file.name.replace(/\.(webm|mp4)$/i, "").slice(0, 160) || "Untitled video");
    } catch (e) { toast(errorMessage(e), true); }
    finally { if (input.current) input.current.value = ""; }
  }

  const stats = data?.stats;
  return <div className="page"
    onDragOver={(e) => { if (session.owner && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
    onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
    onDrop={(e) => { e.preventDefault(); setDragging(false); if (session.owner) void takeFile(e.dataTransfer.files[0]); }}>
    <div className="page-heading">
      <div><div className="eyebrow">YOUR VIDEO WORKSPACE</div><h1>Video library</h1><p className="muted">Record once. Share a link. Keep the conversation going.</p></div>
      {session.owner && <button className="btn" onClick={() => input.current?.click()}><UploadCloud size={17} /> Upload video</button>}
      <input ref={input} type="file" hidden accept=".webm,.mp4,video/webm,video/mp4" onChange={(e) => void takeFile(e.target.files?.[0])} />
    </div>

    {session.owner && <section className="hero">
      <div className="hero-copy">
        <span className="hero-kicker"><span /> LESS MEETINGS. MORE MOMENTUM.</span>
        <h2>A few minutes of video.<br /><span>A whole lot more clarity.</span></h2>
        <p>Turn your next update into a screen recording your team can watch on their own time.</p>
        <Link to="/record" className="btn light">Start recording <ArrowUpRight size={16} /></Link>
      </div>
      <div className="hero-art" aria-hidden="true">
        <div className="art-window">
          <div className="art-bar"><i /><i /><i /><span>framecast studio</span></div>
          <div className="art-content">
            <div className="art-lines"><i /><i /><i /></div>
            <div className="art-play"><Play size={25} fill="currentColor" /></div>
            <div className="art-wave">{Array.from({ length: 35 }, (_, i) => <i key={i} style={{ height: `${8 + Math.abs(Math.sin(i * 1.7) * 25)}px` }} />)}</div>
            <div className="art-person"><div /></div>
          </div>
        </div>
        <div className="art-chip"><span>✦</span> Share the full picture</div>
      </div>
    </section>}

    <section className="stats" aria-label="Library statistics">
      <div><span className="stat-icon"><Film size={18} /></span><div><small>Total videos</small><strong>{stats?.total ?? "—"}</strong></div></div>
      <div><span className="stat-icon"><Eye size={18} /></span><div><small>Total views</small><strong>{stats?.views ?? "—"}</strong></div></div>
      <div><span className="stat-icon"><MessageSquare size={18} /></span><div><small>Comments</small><strong>{stats?.comments ?? "—"}</strong></div></div>
      <div><span className="stat-icon"><HardDrive size={18} /></span><div><small>Video storage</small><strong>{stats ? formatBytes(stats.size) : "—"}</strong></div></div>
    </section>

    <section className="library-section">
      <div className="library-toolbar">
        <div className="search"><Search size={17} /><input ref={search} aria-label="Search videos" placeholder="Search videos, descriptions, or tags…" value={query} onChange={(e) => setQuery(e.target.value)} /><kbd>/</kbd></div>
        <div className="row toolbar-actions">
          {session.owner && <select aria-label="Filter by visibility" value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
            <option value="">All visibility</option><option value="public">Public</option><option value="unlisted">Unlisted</option><option value="password">Passcode</option>
          </select>}
          <select aria-label="Sort videos" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="views">Most viewed</option>
          </select>
          <div className="segmented">
            <button className={layout === "grid" ? "selected" : ""} onClick={() => setLayout("grid")} aria-label="Grid view" aria-pressed={layout === "grid"}><LayoutGrid size={16} /></button>
            <button className={layout === "list" ? "selected" : ""} onClick={() => setLayout("list")} aria-label="List view" aria-pressed={layout === "list"}><List size={16} /></button>
          </div>
        </div>
      </div>
      <div className="filter-row">
        <div className="tags">
          <button className={`filter ${!tag ? "selected" : ""}`} onClick={() => setTag("")}>All videos <span>{stats?.total ?? 0}</span></button>
          {data?.tags.map((t) => <button key={t} className={`filter ${tag === t ? "selected" : ""}`} onClick={() => setTag(tag === t ? "" : t)}><span className="hash">#</span>{t}</button>)}
        </div>
        <span className="muted small-text">{data?.videos.length ?? 0} {data?.videos.length === 1 ? "video" : "videos"}</span>
      </div>

      {error && <div className="alert" role="alert">{error}<button className="btn small" onClick={() => setReload((n) => n + 1)}>Retry</button></div>}
      {!data && !error && <div className="video-grid">{[1, 2, 3].map((n) => <div className="skeleton" key={n} />)}</div>}
      {data && data.videos.length === 0 && <div className="empty panel"><Video size={32} /><h2>{query || tag || privacy ? "No matching videos" : "Your library is ready for its first video"}</h2><p>{query || tag || privacy ? "Try a different search or clear your filters." : "Record your screen or upload an existing video to get started."}</p>
        {query || tag || privacy ? <button className="btn" onClick={() => { setQuery(""); setTag(""); setPrivacy(""); }}>Clear filters</button> : session.owner && <Link className="btn primary" to="/record">Create a recording</Link>}
      </div>}

      <div className={layout === "grid" ? "video-grid" : "video-list"}>
        {data?.videos.map((v) => <article className="video-card" key={v.id}>
          <div className="thumbnail">
            <Link to={`/v/${v.id}`} aria-label={`Watch ${v.title}`}>
              {v.hasThumbnail ? <img src={mediaUrl(v, "thumbnail")} alt="" loading="lazy" /> : <div className="thumbnail-fallback"><Film size={32} /></div>}
              <span className="thumb-play"><Play size={21} fill="currentColor" /></span>
            </Link>
            <span className="duration"><Clock3 size={11} />{formatTime(v.trimEnd - v.trimStart)}</span>
            <span className="thumb-privacy"><PrivacyBadge privacy={v.privacy} /></span>
          </div>
          <div className="card-body">
            <div className="card-title-row">
              <Link to={`/v/${v.id}`} className="card-title" title={v.title}>{v.title}</Link>
              {session.owner && v.canManage !== false && <div className="card-menu-wrap">
                <button className="icon-btn" aria-label={`Manage ${v.title}`} aria-expanded={menu === v.id} onClick={() => setMenu(menu === v.id ? null : v.id)}><MoreHorizontal size={19} /></button>
                {menu === v.id && <div className="dropdown">
                  <button onClick={() => { setRename(v); setTitle(v.title); setMenu(null); }}><Pencil size={15} /> Rename</button>
                  <button onClick={() => { navigate(`/v/${v.id}`); setMenu(null); }}><Play size={15} /> Open video</button>
                  <button className="danger-text" onClick={() => { setRemove(v); setMenu(null); }}><Trash2 size={15} /> Delete</button>
                </div>}
              </div>}
            </div>
            <div className="card-meta"><span><Eye size={14} />{v.views} {v.views === 1 ? "view" : "views"}</span><i />{<time dateTime={v.createdAt} title={new Date(v.createdAt).toLocaleString()}>{dateLabel(v.createdAt)}</time>}<i /><span><MessageSquare size={13} />{v.commentCount}</span></div>
            <div className="card-footer">
              <div className="card-tags">{v.tags.length ? v.tags.slice(0, 2).map((t) => <button key={t} onClick={() => setTag(t)}>{t}</button>) : <span className="muted small-text">No tags</span>}</div>
              <button className="copy-quick" onClick={() => void copy(v.id)} aria-label={`Copy link to ${v.title}`}><Link2 size={14} /> Copy link</button>
            </div>
          </div>
        </article>)}
      </div>
      {session.owner && <div className="library-drop-hint"><UploadCloud size={16} /><span>Have a video on your computer?</span><button onClick={() => input.current?.click()}>Upload a file</button><span>or drag and drop it anywhere here.</span></div>}
    </section>

    {dragging && <div className="drag-overlay"><UploadCloud size={40} /><strong>Drop your video to upload</strong><span>WebM and MP4</span></div>}

    {rename && <Modal title="Rename video" onClose={() => { if (!busy) setRename(null); }}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try {
          await send(`/api/videos/${rename.id}`, "PATCH", { title });
          setRename(null); setReload((n) => n + 1); toast("Video renamed");
        } catch (err) { toast(errorMessage(err), true); }
        finally { setBusy(false); }
      }}>
        <label className="field">Title<input required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="row end"><button type="button" className="btn" onClick={() => setRename(null)} disabled={busy}>Cancel</button><button className="btn primary" disabled={busy || !title.trim()}>Save changes</button></div>
      </form>
    </Modal>}

    {remove && <Modal title="Delete video?" onClose={() => { if (!busy) setRemove(null); }}>
      <p className="muted">“{remove.title}” and all of its comments and reactions will be permanently deleted. Its share link will stop working.</p>
      <div className="row end modal-actions"><button className="btn" disabled={busy} onClick={() => setRemove(null)}>Cancel</button>
        <button className="btn danger" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            await send(`/api/videos/${remove.id}`, "DELETE");
            setRemove(null); setReload((n) => n + 1); toast("Video deleted");
          } catch (e) { toast(errorMessage(e), true); }
          finally { setBusy(false); }
        }}>Delete video</button></div>
    </Modal>}

    {clip && <Modal title="Upload video" wide onClose={() => setClip(null)}><Publish clip={clip} initialTitle={clipTitle} onDiscard={() => setClip(null)} /></Modal>}
  </div>;
}
