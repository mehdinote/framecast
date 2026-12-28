import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { UploadCloud, Trash2 } from "lucide-react";
import { errorMessage, uploadClip, type ClipInfo } from "./lib";
import { formatBytes, formatTime, type Privacy } from "../shared/types";

export function Publish({ clip, initialTitle, onDiscard }: { clip: ClipInfo; initialTitle: string; onDiscard: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [privacy, setPrivacy] = useState<Privacy>("unlisted");
  const [password, setPassword] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const active = useRef(false);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  return <section className="publish panel">
    <div className="section-heading"><div><div className="eyebrow">READY TO SHARE</div><h2>Review your video</h2></div><span className="muted mono">{formatTime(clip.duration)} · {formatBytes(clip.blob.size)}</span></div>
    <div className="publish-grid">
      <video className="review-video" src={clip.url} controls playsInline />
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        if (active.current) return;
        active.current = true;
        setUploading(true); setError(""); setProgress(0);
        try {
          const video = await uploadClip(clip, {
            title, description, privacy, password,
            tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
          }, setProgress);
          navigate(`/v/${video.id}`);
        } catch (err) {
          setError(errorMessage(err));
          setUploading(false);
          active.current = false;
        }
      }}>
        <fieldset disabled={uploading} className="stack plain-fieldset">
          <label className="field">Title<input required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="field">Description<textarea rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Add some context for your viewers…" /></label>
          <label className="field">Tags<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Product, Design, Update" /><small>Separate tags with commas.</small></label>
          <label className="field">Visibility<select value={privacy} onChange={(e) => setPrivacy(e.target.value as Privacy)}>
            <option value="public">Public — listed in the library</option>
            <option value="unlisted">Unlisted — anyone with the link</option>
            <option value="password">Passcode — protected with a passcode</option>
          </select></label>
          {privacy === "password" && <label className="field">Passcode<input type="password" required minLength={4} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>}
        </fieldset>
        {error && <div className="alert" role="alert">{error}</div>}
        {uploading && <div className="upload-progress" role="status">
          <div><span>{progress < 100 ? "Uploading video…" : "Processing video…"}</span><span>{progress}%</span></div>
          <div className="progress-track"><div style={{ width: `${progress}%` }} /></div>
        </div>}
        <div className="row">
          <button className="btn primary grow" disabled={uploading || !title.trim()}><UploadCloud size={17} />{uploading ? "Uploading…" : "Publish & get link"}</button>
          <button type="button" className="btn" disabled={uploading} onClick={onDiscard}><Trash2 size={16} /> Discard</button>
        </div>
      </form>
    </div>
  </section>;
}
