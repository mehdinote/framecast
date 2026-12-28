import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const hosted = mode === "vercel";
  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(hosted ? [{
        name: "framecast-demo-assets",
        closeBundle() {
          const destination = path.resolve("dist/web/demo");
          fs.mkdirSync(destination, { recursive: true });
          for (const name of fs.readdirSync("assets")) {
            if (/^demo-(product|design|engineering)\.(webm|jpg)$/.test(name)) {
              fs.copyFileSync(path.join("assets", name), path.join(destination, name));
            }
          }
        },
      }] : []),
    ],
    ...(hosted ? { define: { "import.meta.env.VITE_STORAGE_MODE": JSON.stringify("vercel") } } : {}),
    build: { outDir: "dist/web", emptyOutDir: true },
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: { "/api": { target: `http://127.0.0.1:${process.env.PORT || 4310}`, changeOrigin: false } },
    },
  };
});
