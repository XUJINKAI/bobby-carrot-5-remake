import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { root } from "../../../tools/lib/fs.mjs";
import { serveDistRequest } from "../../../tools/lib/static-server.mjs";

const dist = path.join(root, "dist");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// 用内存覆盖第二次发布，保留本次正式构建的所有入口与关卡，避免手改 dist。
export async function startOfflineServer() {
  const manifest = JSON.parse(fs.readFileSync(path.join(dist, "offline/manifest.json")));
  const state = {
    connected: true,
    requests: [],
    downloads: [],
    overrides: new Map(),
  };
  const server = http.createServer((request, response) => {
    const url = request.url;
    state.requests.push(url);
    if (!state.connected) {
      response.destroy();
      return;
    }
    if (request.headers["x-bc5r-download"] &&
        !["/offline/version.json", "/offline/manifest.json"].includes(url))
      state.downloads.push(url);

    if (state.overrides.has(url)) {
      response.writeHead(200, { "cache-control": "no-store" });
      response.end(state.overrides.get(url));
      return;
    }
    serveDistRequest(dist, request, response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    state,
    manifest,
    publish() {
      const next = structuredClone(manifest);
      const first = next.files.find((file) => file.url.endsWith(".ogg"));
      next.files.push({ ...first, url: "/assets/renamed.ogg" });
      const url = "/assets/new.json";
      const bytes = Buffer.from('{"release":2}');
      next.files.push({ url, bytes: bytes.length, sha256: digest(bytes), type: "application/json" });
      next.bytes += first.bytes + bytes.length;
      next.version = digest(JSON.stringify(next)).slice(0, 12);
      const body = JSON.stringify(next);
      state.overrides.set(url, bytes);
      state.overrides.set("/offline/manifest.json", body);
      state.overrides.set("/offline/version.json", JSON.stringify({
        version: next.version,
        manifestHash: digest(body),
      }));
      return next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
