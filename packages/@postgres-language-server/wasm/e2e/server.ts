/**
 * Simple HTTP server for E2E tests.
 * Serves the test HTML page and WASM files.
 */

import { dirname, join } from "node:path";

import { file, fileURLToPath, serve } from "bun";

const ROOT = dirname(fileURLToPath(import.meta.resolve("#pkg")));

const server = serve({
  port: 3000,
  fetch(req) {
    const url = new URL(req.url);
    const pathname = url.pathname === "/" ? "/e2e/index.html" : url.pathname;

    const known = ["/wasm/", "/dist/", "/e2e/"].some((prefix) => pathname.startsWith(prefix));
    const filePath = known ? join(ROOT, pathname) : join(ROOT, "e2e", pathname);

    console.log(`GET ${pathname}`);
    return new Response(file(filePath), {
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      },
    });
  },
  error(error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      return new Response("Not Found", { status: 404 });
    }
    return new Response("Internal Server Error", { status: 500 });
  },
});

console.log(`E2E test server running at ${server.url}`);
