import { createCloudHandler } from "../server/cloud.js";
import { createBlobStore } from "../server/cloud-store.js";

let handler: ReturnType<typeof createCloudHandler> | undefined;

function positive(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (!process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN) {
      return Response.json({ error: "Video storage is not connected to this deployment." }, {
        status: 503, headers: { "Cache-Control": "no-store" },
      });
    }
    if (!handler) {
      const environment = process.env.VERCEL_ENV === "production" ? "production" : "preview";
      handler = createCloudHandler({
        store: createBlobStore(),
        prefix: `framecast/${environment}`,
        adminToken: process.env.ADMIN_TOKEN,
        sessionSecret: process.env.SESSION_SECRET,
        maxUploadMb: positive(process.env.MAX_UPLOAD_MB, 200),
        maxStorageMb: positive(process.env.MAX_STORAGE_MB, 800),
        seed: process.env.SEED_DEMO !== "false",
        restricted: process.env.FRAMECAST_RESTRICTED === "true",
      });
    }
    return handler(request);
  },
};
