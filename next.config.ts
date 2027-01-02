import { readdirSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

/** The migrations this build needs, for the "database not updated" warning (lib/migrations.ts). Read at build time: the folder is not in the standalone output. */
const migrations = readdirSync(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

const nextConfig: NextConfig = {
  // Hostinger's Node.js Web Apps build with Next's standalone output and start
  // the bundled server themselves, so this is required rather than an
  // optimisation. It also shrinks the deploy: the server no longer needs the
  // full node_modules tree (945 MB in this project), only the traced subset.
  //
  // Two things it changes that are easy to miss: `public/` and `.next/static`
  // are NOT copied into `.next/standalone` by the build and must be placed
  // beside the generated server, and the entry point becomes `server.js`
  // rather than `next start`.
  output: "standalone",

  env: { APP_MIGRATIONS: migrations.join(",") },

  // Lets a phone on the same Wi-Fi open the dev server, so mobile-only faults
  // (the Android Chrome upload crash) can be tried on a real device without a
  // deploy. Dev-only; set DEV_LAN_ORIGIN to this machine's LAN IP when needed.
  allowedDevOrigins: process.env.DEV_LAN_ORIGIN ? [process.env.DEV_LAN_ORIGIN] : [],

  experimental: {
    serverActions: {
      bodySizeLimit: "20mb",
    },
  },
  async headers() {
    return [
      // ─── HTML pages: never cache across deployments ──────────────────────────
      // This prevents the ChunkLoadError where the browser holds old HTML
      // referencing JS chunks that no longer exist after a new deployment.
      {
        source: "/((?!_next/static|_next/image|favicon.ico).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Pragma",
            value: "no-cache",
          },
          {
            key: "Expires",
            value: "0",
          },
        ],
      },
      // ─── Static JS/CSS chunks: long-term cache, production only ─────────────
      // A production build fingerprints these by content hash, so they can be
      // cached forever: the HTML (above) always comes fresh and points at the
      // new names. `next dev` does NOT hash them — app/admin/layout.js keeps
      // its name across edits — so a year-long immutable cache there made the
      // browser run yesterday's client code against today's server: a
      // hydration mismatch, and a sidebar that "did not change" after a fix.
      // Next warns about exactly this in the dev log.
      ...(process.env.NODE_ENV === "production"
        ? [
            {
              source: "/_next/static/(.*)",
              headers: [
                {
                  key: "Cache-Control",
                  value: "public, max-age=31536000, immutable",
                },
              ],
            },
          ]
        : []),
    ];
  },
};

export default nextConfig;
