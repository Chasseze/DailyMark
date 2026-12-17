import { defineConfig, normalizePath } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Pinned, and strict so a clash fails loudly instead of silently moving to
    // another port. OAuth redirect allowlists are per-origin, so a port that
    // drifts between restarts breaks Google sign-in every time.
    // (5173 is held by unrelated stale node processes on this machine.)
    // Keep Vite's default exclusions and protect local Supabase admin
    // credentials, browser traces and generated test artifacts.
    fs: {
      deny: [
        ".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc", ".yarnrc.yml", "**/.git/**",
        // GitHub checks out the whole repository under /home/runner/work.
        // Only the project's own work directory contains local credentials.
        `${normalizePath(process.cwd())}/work/**`,
        "**/work/local-status.json", "**/test-results/**", "**/playwright-report/**",
      ],
    },
    // Forward only the local Supabase API. Keep preview cookies out of it.
    proxy: {
      "^/(auth|rest|storage|realtime|functions)/v1(/|$)": {
        target: "http://127.0.0.1:54321",
        changeOrigin: true,
        ws: true,
        configure(proxy) {
          proxy.on("proxyReq", (req) => req.removeHeader("cookie"));
          proxy.on("proxyReqWs", (req) => req.removeHeader("cookie"));
        },
      },
    },
    port: 5174,
    strictPort: true,
  },
  // The auth SDK is required on every route. Let the browser reuse it
  // across UI releases, keeping Markdown and its plugins route-local.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "supabase", test: /node_modules\/@supabase\// }],
        },
      },
    },
  },
});
