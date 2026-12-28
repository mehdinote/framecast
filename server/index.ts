import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { createApp } from "./app";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.existsSync(path.resolve(here, "../../package.json")) && path.basename(path.dirname(here)) === "dist"
  ? path.resolve(here, "../..")
  : path.resolve(here, "..");

const port = Number(process.env.PORT || 4310);
const host = process.env.HOST || "127.0.0.1";
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 500);
if (!Number.isFinite(maxUploadMb) || maxUploadMb <= 0) throw new Error("MAX_UPLOAD_MB must be a positive number.");

const instance = createApp({
  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, "data")),
  assetsDir: path.join(root, "assets"),
  webDir: path.join(root, "dist", "web"),
  seed: process.env.SEED_DEMO !== "false",
  adminToken: process.env.ADMIN_TOKEN,
  ffmpeg: process.env.DISABLE_FFMPEG === "true" ? false : undefined,
  maxUploadMb,
});

const server = instance.app.listen(port, host, () => {
  console.log(`Framecast listening on http://${host}:${port}`);
});

function shutdown() {
  server.close(() => {
    instance.db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
