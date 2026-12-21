import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { shouldCheck } from "../../../web/src/offline/checks.ts";
import { fillCache } from "../../../web/src/offline/content.ts";
import { contentKey } from "../../../web/src/offline/contracts.ts";
import {
  digest,
  missingFiles,
  readRelease,
} from "../../../web/src/offline/manifest.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function simulateOrigin() {
  vi.stubGlobal("location", new URL("https://example.org/game/sw.js"));
}

async function entry(url, value) {
  const data = new TextEncoder().encode(value);
  return {
    url,
    bytes: data.byteLength,
    type: "application/json",
    sha256: await digest(data.buffer),
  };
}

test("按实际存在的内容去重，改名可复用，缺失的相同内容只下载一次", async () => {
  const old = await entry("/old", "one");
  const renamed = { ...old, url: "/renamed" };
  const fresh = await entry("/new", "two");
  const copy = { ...fresh, url: "/copy" };
  const manifest = { files: [renamed, fresh, copy] };
  assert.deepEqual(missingFiles(manifest, new Set([old.sha256])), [fresh]);
  assert.deepEqual(missingFiles(manifest, new Set()), [renamed, fresh]);
  assert.deepEqual(missingFiles(manifest, new Set([old.sha256, fresh.sha256])), []);
});

test("离线模式按上次成功检查时间节流，在线模式只接受手动检查", () => {
  const state = { checkedAt: 100, offline: true };
  const due = state.checkedAt + 6 * 3600_000;
  assert.equal(shouldCheck(state, due - 1), false);
  assert.equal(shouldCheck(state, due), true);
  assert.equal(shouldCheck({ ...state, offline: false }, due), false);
  assert.equal(shouldCheck(state, 0), true);
});

test("版本未变只取描述，部署切换时拒绝不匹配的清单", async () => {
  simulateOrigin();
  const manifestHash = "0".repeat(64);
  const version = "123456789abc";
  const known = { manifestHash, manifest: { version } };
  const calls = [];
  vi.stubGlobal("fetch", async (url, options) => {
    calls.push(url.pathname);
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers["X-BC5R-Download"], "1");
    return Response.json({ version, manifestHash });
  });
  assert.equal(await readRelease([known]), known);
  assert.deepEqual(calls, ["/game/offline/version.json"]);
  await assert.rejects(readRelease([]), { problem: "integrity" });
  assert.equal(calls.at(-1), "/game/offline/manifest.json");
});

function memoryCache() {
  const contents = new Map();
  return {
    contents,
    keys: async () => [...contents.keys()].map((url) => ({ url })),
    match: async (url) => contents.get(url)?.clone(),
    put: async (url, response) => contents.set(url, response),
  };
}

test("取消后留下已校验文件，重试复用这些文件并核对下载字节数", async () => {
  simulateOrigin();
  const cache = memoryCache();
  const files = await Promise.all(Array.from({ length: 10 }, (_, i) => entry("/" + i, String(i))));
  const controller = new AbortController();
  const calls = [];
  vi.stubGlobal("fetch", async (url) => {
    const name = url.pathname.split("/").at(-1);
    calls.push(name);
    return new Response(name);
  });
  await assert.rejects(fillCache(cache, { files }, false, controller.signal, (step) => {
    if (step.completed === 1) controller.abort();
  }), { name: "AbortError" });
  const verified = cache.contents.size;
  assert.ok(verified >= 1 && verified < files.length);
  calls.length = 0;
  const steps = [];
  await fillCache(cache, { files }, false, new AbortController().signal, (step) => steps.push(step));
  assert.equal(cache.contents.size, files.length);
  assert.equal(calls.length, files.length - verified);
  assert.equal(steps.at(-1).bytes, files.length - verified);
  assert.equal(steps.at(-1).completed, calls.length);
});

test("预检空间不足、实际写入超额和下载校验失败都保留旧内容", async () => {
  simulateOrigin();
  const cache = memoryCache();
  const old = await entry("/first", "A");
  const fresh = await entry("/new", "B");
  await cache.put(contentKey(old.sha256), new Response("A"));
  const run = () => fillCache(cache, { files: [old, fresh] }, false, new AbortController().signal, () => {});
  vi.stubGlobal("navigator", { storage: { estimate: async () => ({ usage: 9, quota: 9 }) } });
  await assert.rejects(run(), { problem: "quota" });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("fetch", async () => new Response("C"));
  await assert.rejects(run(), { problem: "integrity" });
  vi.stubGlobal("fetch", async () => new Response("B"));
  cache.put = async () => {
    throw new DOMException("已超出配额", "QuotaExceededError");
  };
  await assert.rejects(run(), { name: "QuotaExceededError" });
  assert.deepEqual([...cache.contents.keys()], [contentKey(old.sha256)]);
});

test("验证本地清单时，仅修复损坏内容；服务器缺少旧文件时保留当前版本", async () => {
  simulateOrigin();
  const cache = memoryCache();
  const first = await entry("/first", "A");
  const second = await entry("/second", "B");
  await cache.put(contentKey(first.sha256), new Response("A"));
  await cache.put(contentKey(second.sha256), new Response("X"));
  const repair = () => fillCache(cache, { files: [first, second] }, true, new AbortController().signal, () => {});
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  await assert.rejects(repair(), { problem: "obsolete" });
  vi.stubGlobal("fetch", async (url) => {
    assert.equal(url.pathname, "/game/second");
    return new Response("B");
  });
  await repair();
  assert.equal(await cache.contents.get(contentKey(second.sha256)).text(), "B");
});
