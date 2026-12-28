import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Check, Globe, HardDrive, Layers, Link2, LockKeyhole, LogOut, Plus, Video, X, ShieldCheck, CircleHelp } from "lucide-react";
import type { Privacy, Session } from "../shared/types";
import { copyText, errorMessage, send, shareUrl } from "./lib";

export const SessionContext = createContext<{ session: Session; refresh: () => Promise<void> }>({
  session: { owner: false, authRequired: false, ffmpeg: false, maxUploadMb: 500 },
  refresh: async () => {},
});
export const useSession = () => useContext(SessionContext);

const ToastContext = createContext<(message: string, error?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; message: string; error?: boolean }[]>([]);
  const counter = useRef(0);
  const notify = useCallback((message: string, error = false) => {
    const id = ++counter.current;
    setToasts((t) => [...t, { id, message, error }]);
    window.setTimeout(() => setToasts((t) => t.filter((item) => item.id !== id)), 3500);
  }, []);
  return <ToastContext.Provider value={notify}>
    {children}
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.error ? "error" : ""}`}>
        {t.error ? <X size={16} /> : <Check size={16} />}{t.message}
      </div>)}
    </div>
  </ToastContext.Provider>;
}

export function useCopy() {
  const toast = useToast();
  return async (id: string) => {
    try {
      await copyText(shareUrl(id));
      toast("Share link copied to clipboard");
    } catch (e) { toast(errorMessage(e), true); }
  };
}

export function Logo() {
  return <Link to="/" className="logo" aria-label="Framecast library">
    <span className="logo-mark"><span /><span /><span /></span>
    <span>framecast<span className="logo-dot">.</span></span>
  </Link>;
}

export function PrivacyBadge({ privacy }: { privacy: Privacy }) {
  const Icon = privacy === "public" ? Globe : privacy === "unlisted" ? Link2 : LockKeyhole;
  return <span className={`privacy privacy-${privacy}`}><Icon size={12} />
    {privacy === "public" ? "Public" : privacy === "unlisted" ? "Unlisted" : "Passcode"}
  </span>;
}

export function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("input, textarea, select, button");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab" && ref.current) {
        const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]')];
        if (!items.length) return;
        if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
      <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close dialog"><X size={18} /></button></div>
      {children}
    </div>
  </div>;
}

export function Login({ onClose }: { onClose?: () => void }) {
  const { refresh } = useSession();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="stack" onSubmit={async (e) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      await send("/api/session", "POST", { token });
      await refresh();
      onClose?.();
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }}>
    <p className="muted">Enter your workspace owner token to record, upload, and manage videos.</p>
    <label className="field">Owner token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="current-password" /></label>
    {error && <div className="alert">{error}</div>}
    <button className="btn primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
  </form>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { session, refresh } = useSession();
  const location = useLocation();
  const [login, setLogin] = useState(false);
  const [help, setHelp] = useState(false);
  const toast = useToast();
  return <div className="app-shell">
    <aside className="sidebar">
      <Logo />
      <div className="workspace"><span className="workspace-avatar">F</span><div><strong>Personal studio</strong><small>{session.hosted ? "Hosted workspace" : "Self-hosted workspace"}</small></div></div>
      <div className="nav-label">WORKSPACE</div>
      <nav>
        <NavLink to="/" end className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}><Layers size={17} /> Video library</NavLink>
        {session.owner && <NavLink to="/record" className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}><Video size={17} /> Recording studio</NavLink>}
      </nav>
      <div className="sidebar-bottom">
        <div className="storage-card"><HardDrive size={17} /><strong>Your videos stay yours</strong><p>{session.hosted ? "Recordings are stored in the cloud. Only you can edit the videos you publish." : "Recordings are stored on your own Framecast server."}</p></div>
        <button className="nav-item" onClick={() => setHelp(true)}><CircleHelp size={17} /> Keyboard shortcuts</button>
        {session.authRequired && ((session.hosted ? session.admin : session.owner)
          ? <button className="nav-item" onClick={async () => {
              try { await send("/api/session", "DELETE"); await refresh(); }
              catch (e) { toast(errorMessage(e), true); }
            }}><LogOut size={17} /> Sign out</button>
          : <button className="nav-item" onClick={() => setLogin(true)}><LockKeyhole size={17} /> Owner sign in</button>)}
        <div className="profile"><span className="avatar">F</span><div><strong>{session.hosted && !session.admin ? (session.owner ? "Guest creator" : "Viewer") : session.owner ? "Workspace owner" : "Viewer"}</strong><small><ShieldCheck size={11} /> {session.hosted ? "Browser-based ownership" : session.authRequired ? "Protected workspace" : "Local workspace"}</small></div></div>
      </div>
    </aside>
    <div className="main-shell">
      <header className="topbar">
        <div className="breadcrumb"><span>Studio</span><span className="slash">/</span><strong>{location.pathname === "/" ? "Library" : location.pathname === "/record" ? "New recording" : location.pathname.startsWith("/v/") ? "Watch video" : "Not found"}</strong></div>
        <div className="topbar-right">
          <span className="server-status"><i /> {session.hosted ? "Cloud hosted" : "Self-hosted"}</span>
          {session.owner && location.pathname !== "/record" && <Link to="/record" className="btn primary small"><Plus size={16} /> New recording</Link>}
        </div>
      </header>
      <main>{children}</main>
    </div>
    {login && <Modal title="Owner sign in" onClose={() => setLogin(false)}><Login onClose={() => setLogin(false)} /></Modal>}
    {help && <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
      <div className="shortcut-list">
        <div><span>Play or pause</span><kbd>Space</kbd></div>
        <div><span>Seek backward / forward 5 seconds</span><kbd>←</kbd><kbd>→</kbd></div>
        <div><span>Mute or unmute</span><kbd>M</kbd></div>
        <div><span>Toggle fullscreen</span><kbd>F</kbd></div>
        <div><span>Search your library</span><kbd>/</kbd></div>
      </div>
    </Modal>}
  </div>;
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]).join("").toUpperCase() || "G";
}
