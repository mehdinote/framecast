import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Circle, Mic, MicOff, Monitor, MonitorUp, Pause, Play, Square, UploadCloud, Video, X, Move, Volume2 } from "lucide-react";
import { formatTime } from "../shared/types";
import { errorMessage, inspectClip, validateClip, type ClipInfo } from "./lib";
import { Login, useSession, useToast } from "./ui";
import { Publish } from "./Publish";

type Mode = "both" | "screen" | "camera";
type Phase = "idle" | "preparing" | "ready" | "countdown" | "recording" | "paused" | "finishing";

interface Capture {
  streams: MediaStream[];
  screen: HTMLVideoElement | null;
  camera: HTMLVideoElement | null;
  mic: MediaStream | null;
  audio: AudioContext | null;
  destination: MediaStreamAudioDestinationNode | null;
  output: MediaStream | null;
}

const WIDTH = 1280;
const HEIGHT = 720;
const RADIUS = 104;

function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

async function videoElement(stream: MediaStream) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  return video;
}

function drawCover(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, x: number, y: number, w: number, h: number, mirror = false) {
  if (!video.videoWidth || !video.videoHeight) return;
  const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
  const sw = w / scale, sh = h / scale;
  ctx.save();
  if (mirror) {
    ctx.translate(x + w, y);
    ctx.scale(-1, 1);
    ctx.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
  } else {
    ctx.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, x, y, w, h);
  }
  ctx.restore();
}

export default function Record() {
  const { session } = useSession();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("both");
  const [phase, setPhaseState] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const [micOn, setMicOn] = useState(true);
  const micRef = useRef(true);
  const [systemAudio, setSystemAudio] = useState(true);
  const [countdown, setCountdown] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [clip, setClip] = useState<ClipInfo | null>(null);
  const [clipTitle, setClipTitle] = useState("");
  const [draggingFile, setDraggingFile] = useState(false);
  const [inspecting, setInspecting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const captureRef = useRef<Capture | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | null>(null);
  const countdownRef = useRef<number | null>(null);
  const clock = useRef({ accumulated: 0, started: 0 });
  const bubble = useRef({ x: 1136, y: 576 });
  const draggingBubble = useRef(false);
  const generation = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const modeRef = useRef<Mode>(mode);
  modeRef.current = mode;

  const setPhase = useCallback((next: Phase) => { phaseRef.current = next; setPhaseState(next); }, []);

  const release = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    if (countdownRef.current !== null) window.clearInterval(countdownRef.current);
    timerRef.current = null;
    countdownRef.current = null;
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      capture.streams.forEach(stopStream);
      stopStream(capture.output);
      if (capture.audio && capture.audio.state !== "closed") void capture.audio.close();
      for (const video of [capture.screen, capture.camera]) {
        if (video) { video.pause(); video.srcObject = null; }
      }
    }
  }, []);

  useEffect(() => () => {
    generation.current++;
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== "inactive") recorder.stop();
      recorderRef.current = null;
    }
    release();
  }, [release]);

  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  const durationNow = () => {
    const c = clock.current;
    return (c.accumulated + (phaseRef.current === "recording" ? performance.now() - c.started : 0)) / 1000;
  };

  function draw() {
    const canvas = canvasRef.current;
    const capture = captureRef.current;
    if (!canvas || !capture) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#101116";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    if (capture.screen) {
      const v = capture.screen;
      if (v.videoWidth && v.videoHeight) {
        const scale = Math.min(WIDTH / v.videoWidth, HEIGHT / v.videoHeight);
        const w = v.videoWidth * scale, h = v.videoHeight * scale;
        ctx.drawImage(v, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
      }
    } else if (capture.camera) {
      drawCover(ctx, capture.camera, 0, 0, WIDTH, HEIGHT, true);
    }
    if (capture.screen && capture.camera) {
      const { x, y } = bubble.current;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,.45)";
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;
      ctx.beginPath(); ctx.arc(x, y, RADIUS + 4, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff"; ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.beginPath(); ctx.arc(x, y, RADIUS, 0, Math.PI * 2); ctx.clip();
      drawCover(ctx, capture.camera, x - RADIUS, y - RADIUS, RADIUS * 2, RADIUS * 2, true);
      ctx.restore();
    }
  }

  function connectAudio(capture: Capture, stream: MediaStream) {
    if (!stream.getAudioTracks().length) return;
    if (!capture.audio) {
      capture.audio = new AudioContext();
      capture.destination = capture.audio.createMediaStreamDestination();
    }
    capture.audio.createMediaStreamSource(stream).connect(capture.destination!);
    void capture.audio.resume();
  }

  async function prepare() {
    setError("");
    if (!navigator.mediaDevices || typeof MediaRecorder === "undefined") {
      setError("Recording requires a supported browser and a secure connection (HTTPS or localhost).");
      return;
    }
    const token = ++generation.current;
    setPhase("preparing");
    const capture: Capture = { streams: [], screen: null, camera: null, mic: null, audio: null, destination: null, output: null };
    captureRef.current = capture;
    try {
      if (mode !== "camera") {
        if (!navigator.mediaDevices.getDisplayMedia) throw new Error("Screen sharing is not supported in this browser.");
        const screen = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30 }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: systemAudio,
        });
        capture.streams.push(screen);
        if (token !== generation.current) { stopStream(screen); return; }
        capture.screen = await videoElement(screen);
        connectAudio(capture, new MediaStream(screen.getAudioTracks()));
      }
      if (mode !== "screen") {
        const camera = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: "user" },
          audio: false,
        });
        capture.streams.push(camera);
        if (token !== generation.current) { stopStream(camera); return; }
        capture.camera = await videoElement(camera);
      }
      if (micRef.current) {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        capture.streams.push(mic);
        if (token !== generation.current) { stopStream(mic); return; }
        capture.mic = mic;
        mic.getAudioTracks().forEach((t) => { t.enabled = micRef.current; });
        connectAudio(capture, mic);
      }
      if (token !== generation.current) return;
      setPhase("ready");
      draw();
      timerRef.current = window.setInterval(() => {
        draw();
        if (phaseRef.current === "recording" || phaseRef.current === "paused") setElapsed(durationNow());
      }, 1000 / 30);

      const primary = capture.streams[0]?.getVideoTracks()[0];
      primary?.addEventListener("ended", () => {
        if (captureRef.current !== capture) return;
        if (phaseRef.current === "recording" || phaseRef.current === "paused") stopRecording();
        else {
          cancel();
          toast("Screen or camera sharing ended.");
        }
      });
    } catch (err) {
      capture.streams.forEach(stopStream);
      if (token !== generation.current) return;
      release();
      setPhase("idle");
      const name = err instanceof DOMException ? err.name : "";
      setError(name === "NotAllowedError"
        ? "Permission was denied. Allow access to your screen, camera, or microphone and try again."
        : name === "NotFoundError"
          ? "No camera or microphone was found. Connect a device, turn off the microphone, or choose another recording mode."
          : errorMessage(err));
    }
  }

  function cancel() {
    generation.current++;
    release();
    setPhase("idle");
    setElapsed(0);
    const ctx = canvasRef.current?.getContext("2d");
    ctx?.clearRect(0, 0, WIDTH, HEIGHT);
  }

  async function toggleMic() {
    const next = !micRef.current;
    const capture = captureRef.current;
    try {
      if (next && capture && !capture.mic) {
        if (phaseRef.current !== "ready") {
          toast("Enable the microphone before starting the countdown.", true);
          return;
        }
        setPhase("preparing");
        try {
          const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
          if (captureRef.current !== capture) { stopStream(mic); return; }
          capture.streams.push(mic);
          capture.mic = mic;
          connectAudio(capture, mic);
          setPhase("ready");
        } catch (e) {
          if (captureRef.current === capture) setPhase("ready");
          throw e;
        }
      }
      capture?.mic?.getAudioTracks().forEach((track) => { track.enabled = next; });
      micRef.current = next;
      setMicOn(next);
    } catch (e) { setError(errorMessage(e)); }
  }

  function beginRecording() {
    const capture = captureRef.current;
    const canvas = canvasRef.current;
    if (!capture || !canvas) return;
    try {
      draw();
      const output = canvas.captureStream(30);
      capture.destination?.stream.getAudioTracks().forEach((track) => output.addTrack(track));
      capture.output = output;
      const mimeType = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(output, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 3_500_000,
      });
      const chunks: Blob[] = [];
      recorderRef.current = recorder;
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onerror = () => {
        setError("Recording was interrupted by the browser.");
        if (recorder.state !== "inactive") stopRecording();
      };
      let finalDuration = 0;
      recorder.onstop = async () => {
        recorderRef.current = null;
        release();
        try {
          const blob = new Blob(chunks, { type: (recorder.mimeType || "video/webm").split(";")[0] });
          if (!blob.size) throw new Error("The recording is empty. Try recording for a little longer.");
          const info = await inspectClip(blob, Math.max(0.1, finalDuration));
          setClipTitle(`Recording — ${new Date().toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`);
          setClip(info);
        } catch (e) { setError(errorMessage(e)); }
        finally { setPhase("idle"); }
      };
      recorder.start(500);
      clock.current = { accumulated: 0, started: performance.now() };
      setElapsed(0);
      setPhase("recording");
      stopRef.current = () => {
        if (recorder.state === "inactive") return;
        finalDuration = durationNow();
        setElapsed(finalDuration);
        setPhase("finishing");
        recorder.stop();
      };
    } catch (e) {
      setError(errorMessage(e));
      cancel();
    }
  }

  const stopRef = useRef<() => void>(() => {});
  function stopRecording() { stopRef.current(); }

  function startCountdown() {
    setError("");
    setCountdown(3);
    setPhase("countdown");
    let remaining = 3;
    countdownRef.current = window.setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        if (countdownRef.current !== null) window.clearInterval(countdownRef.current);
        countdownRef.current = null;
        beginRecording();
      } else setCountdown(remaining);
    }, 1000);
  }

  function cancelCountdown() {
    if (countdownRef.current !== null) window.clearInterval(countdownRef.current);
    countdownRef.current = null;
    setPhase("ready");
  }

  function pauseResume() {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === "recording") {
      clock.current.accumulated += performance.now() - clock.current.started;
      recorder.pause();
      setPhase("paused");
    } else if (recorder.state === "paused") {
      clock.current.started = performance.now();
      recorder.resume();
      setPhase("recording");
    }
    setElapsed(durationNow());
  }

  async function takeFile(file: File | undefined) {
    if (!file) return;
    setError("");
    try {
      validateClip(file);
      if (file.size > session.maxUploadMb * 1024 * 1024) throw new Error(`Upload exceeds the ${session.maxUploadMb} MB limit.`);
      setInspecting(true);
      const info = await inspectClip(file);
      setClipTitle(file.name.replace(/\.(webm|mp4)$/i, "").slice(0, 160) || "Untitled video");
      setClip(info);
    } catch (e) { setError(errorMessage(e)); }
    finally {
      setInspecting(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / rect.width * WIDTH, y: (e.clientY - rect.top) / rect.height * HEIGHT };
  }
  function moveBubble(x: number, y: number) {
    bubble.current = {
      x: Math.max(RADIUS + 6, Math.min(WIDTH - RADIUS - 6, x)),
      y: Math.max(RADIUS + 6, Math.min(HEIGHT - RADIUS - 6, y)),
    };
    draw();
  }

  if (!session.owner) return <div className="page narrow"><div className="panel pad"><h1>Recording studio</h1><Login /></div></div>;

  const active = phase !== "idle";
  const recording = phase === "recording" || phase === "paused";

  return <div className="page record-page">
    <div className="page-heading">
      <div><div className="eyebrow">RECORDING STUDIO</div><h1>{clip ? "One last look." : "Show it. Don't just say it."}</h1>
        <p className="muted">{clip ? "Add the details, publish, and share your video in seconds." : "Capture your screen, your camera, or both. Everything is recorded in your browser."}</p></div>
      <span className="quality-badge"><span /> 720p · 30 FPS · WebM</span>
    </div>

    {error && <div className="alert" role="alert">{error}<button className="icon-btn" aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}

    {clip ? <Publish clip={clip} initialTitle={clipTitle} onDiscard={() => { setClip(null); setElapsed(0); }} /> : <>
      <div className="studio-layout">
        <section className="studio-main">
          <div className="mode-tabs" role="group" aria-label="Recording mode">
            {([
              ["both", "Screen + camera", MonitorUp],
              ["screen", "Screen only", Monitor],
              ["camera", "Camera only", Camera],
            ] as const).map(([value, label, Icon]) => <button key={value} className={mode === value ? "selected" : ""} disabled={active || inspecting} onClick={() => setMode(value)} aria-pressed={mode === value}><Icon size={17} />{label}</button>)}
          </div>
          <div className={`record-stage ${recording ? "is-recording" : ""}`}>
            <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} className={phase === "idle" || phase === "preparing" || phase === "finishing" ? "hidden-canvas" : ""}
              tabIndex={mode === "both" && active ? 0 : -1}
              aria-label="Recording preview. Use arrow keys to move the camera bubble."
              onPointerDown={(e) => {
                if (modeRef.current !== "both") return;
                const p = point(e);
                if (Math.hypot(p.x - bubble.current.x, p.y - bubble.current.y) <= RADIUS) {
                  draggingBubble.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                }
              }}
              onPointerMove={(e) => { if (draggingBubble.current) { const p = point(e); moveBubble(p.x, p.y); } }}
              onPointerUp={() => { draggingBubble.current = false; }}
              onPointerCancel={() => { draggingBubble.current = false; }}
              onKeyDown={(e) => {
                const delta: Record<string, [number, number]> = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
                if (delta[e.key] && mode === "both") {
                  e.preventDefault();
                  moveBubble(bubble.current.x + delta[e.key][0], bubble.current.y + delta[e.key][1]);
                }
              }} />
            {(phase === "idle" || phase === "preparing" || phase === "finishing") && <div className="stage-empty">
              <div className="stage-icon">{mode === "camera" ? <Camera size={34} /> : <MonitorUp size={34} />}</div>
              <h2>{phase === "preparing" ? "Waiting for device access…" : phase === "finishing" ? "Preparing your recording…" : "Your studio is ready"}</h2>
              <p>{mode === "both" ? "Share a screen and add your camera as a movable bubble." : mode === "screen" ? "Choose an entire screen, a window, or a single browser tab." : "Record a personal message directly from your camera."}</p>
              <button className="btn primary" disabled={phase !== "idle" || inspecting} onClick={() => void prepare()}><Video size={17} /> Enable preview</button>
            </div>}
            {phase === "countdown" && <div className="countdown"><span key={countdown}>{countdown}</span><small>Recording starts in a moment</small></div>}
            {recording && <div className={`recording-indicator ${phase === "paused" ? "paused" : ""}`}><i />{phase === "paused" ? "PAUSED" : "REC"}<span>{formatTime(elapsed)}</span></div>}
          </div>
          <div className="record-controls panel">
            <div className="row">
              <button className={`btn ${micOn ? "" : "muted-control"}`} onClick={() => void toggleMic()} disabled={phase === "preparing" || phase === "finishing" || phase === "countdown"} aria-pressed={micOn}>
                {micOn ? <Mic size={17} /> : <MicOff size={17} />}{micOn ? "Mic on" : "Mic off"}
              </button>
              <span className="record-timer mono"><span className={phase === "recording" ? "live-dot" : ""} />{formatTime(elapsed)}</span>
            </div>
            <div className="row">
              {phase === "ready" && <>
                <button className="btn ghost" onClick={cancel}>Close preview</button>
                <button className="btn record-btn" onClick={startCountdown}><Circle size={14} fill="currentColor" /> Start recording</button>
              </>}
              {phase === "countdown" && <button className="btn" onClick={cancelCountdown}>Cancel countdown</button>}
              {recording && <>
                <button className="btn" onClick={pauseResume}>{phase === "paused" ? <Play size={16} /> : <Pause size={16} />}{phase === "paused" ? "Resume" : "Pause"}</button>
                <button className="btn record-btn" onClick={stopRecording}><Square size={14} fill="currentColor" /> Stop & review</button>
              </>}
              {phase === "idle" && <span className="muted small-text">Enable preview to begin</span>}
            </div>
          </div>
        </section>

        <aside className="studio-side">
          <section className="panel pad">
            <h3>Capture settings</h3>
            <label className="setting-row"><span><Volume2 size={17} /><span><strong>System audio</strong><small>Include sound from your screen or tab</small></span></span>
              <input type="checkbox" checked={systemAudio} disabled={active || mode === "camera"} onChange={(e) => setSystemAudio(e.target.checked)} /></label>
            <div className="tip"><Move size={17} /><p>Drag the circular camera bubble anywhere in the preview. You can also focus the preview and move it with the arrow keys.</p></div>
            <div className="studio-facts"><div><span>Resolution</span><strong>1280 × 720</strong></div><div><span>Frame rate</span><strong>30 fps</strong></div><div><span>Countdown</span><strong>3 seconds</strong></div></div>
          </section>
          <section className={`panel dropzone ${draggingFile ? "dragging" : ""}`}
            onDragOver={(e) => { e.preventDefault(); if (!active) setDraggingFile(true); }}
            onDragLeave={() => setDraggingFile(false)}
            onDrop={(e) => { e.preventDefault(); setDraggingFile(false); if (!active && !inspecting) void takeFile(e.dataTransfer.files[0]); }}>
            <div className="upload-icon"><UploadCloud size={25} /></div>
            <h3>{inspecting ? "Reading video…" : "Already have a video?"}</h3>
            <p>Drop a video here to upload it to your library.</p>
            <input ref={fileInput} type="file" accept=".webm,.mp4,video/webm,video/mp4" hidden onChange={(e) => void takeFile(e.target.files?.[0])} />
            <button className="btn" disabled={active || inspecting} onClick={() => fileInput.current?.click()}>Browse files</button>
            <small>WebM or MP4 · up to {session.maxUploadMb} MB</small>
          </section>
        </aside>
      </div>
    </>}
  </div>;
}
