import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import type { Session } from "../shared/types";
import { api, errorMessage } from "./lib";
import { SessionContext, Shell, ToastProvider } from "./ui";
import Library from "./Library";
import Record from "./Record";
import Watch from "./Watch";
import "./styles.css";

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      setSession(await api<Session>("/api/session"));
      setError("");
    } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  if (!session) return <div className="boot">{error ? <><p>{error}</p><button className="btn" onClick={() => void refresh()}>Retry</button></> : <span>framecast.</span>}</div>;
  return <SessionContext.Provider value={{ session, refresh }}>
    <ToastProvider>
      <Shell>
        <Routes>
          <Route path="/" element={<Library />} />
          <Route path="/record" element={<Record />} />
          <Route path="/v/:id" element={<Watch />} />
          <Route path="*" element={<div className="page"><div className="empty panel"><h1>Page not found</h1><Link className="btn" to="/">Back to library</Link></div></div>} />
        </Routes>
      </Shell>
    </ToastProvider>
  </SessionContext.Provider>;
}

createRoot(document.getElementById("root")!).render(<BrowserRouter><App /></BrowserRouter>);
