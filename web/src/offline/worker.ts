/// <reference lib="webworker" />

import { contentKey, offlineName, type Manifest } from "./contracts.js";
import { readInstallation } from "./storage.js";

const worker = globalThis as unknown as ServiceWorkerGlobalScope;
const scope = worker.registration.scope;

function index(manifest: Manifest) {
  return {
    routes: new Set(manifest.routes),
    files: new Map(manifest.files.map((file) => [file.url, file])),
  };
}

async function readVersion() {
  const installation = await readInstallation(true);
  return installation ? index(installation.current.manifest) : null;
}

let version: ReturnType<typeof readVersion> | undefined;

worker.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(scope) ||
      request.headers.has("X-BC5R-Download")) return;

  // 页面切换模式和更新后均重新导航。Worker 被系统回收后也从同一份元数据恢复。
  if (!version || request.mode === "navigate") version = readVersion().catch(() => null);
  event.respondWith(respond(request, version));
});

async function respond(request: Request, current: ReturnType<typeof readVersion>): Promise<Response> {
  const active = await current;
  if (!active) return fetch(request);
  const pathname = new URL(request.url).pathname;
  const relative = "/" + pathname.slice(new URL(scope).pathname.length);
  let url = relative;
  let status = 200;
  if (request.mode === "navigate") {
    const route = relative.replace(/\/+$/, "") || "/";
    if (active.routes.has(route)) {
      url = route === "/" || route === "/en" ? route : "/offline/shell.html";
    } else if (!active.files.has(relative)) {
      url = "/404.html";
      status = 404;
    }
  }
  const file = active.files.get(url);
  if (!file) return new Response("Not found", { status: 404 });
  const stored = await caches.match(contentKey(file.sha256), { cacheName: offlineName() });
  if (!stored)
    return new Response("离线资源缺失，请在设置中验证并修复。 / Verify offline files in Settings.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });

  // 改名文件共用内容，响应类型按当前 URL 恢复。HTML 保持原请求地址与导入片段。
  return new Response(stored.body, {
    status,
    headers: { "Content-Type": file.type, "Cache-Control": "no-store" },
  });
}
