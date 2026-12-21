import {
  contentKey,
  OfflineError,
  type Manifest,
  type OfflineFile,
} from "./contracts.js";
import { digest, fetchBytes, missingFiles } from "./manifest.js";

export interface Progress {
  phase: "verify" | "download";
  completed: number;
  total: number;
  bytes: number;
  totalBytes: number;
}

type Report = (progress: Progress) => void;

export async function cachedHashes(cache: Cache): Promise<Set<string>> {
  const keys = await cache.keys();
  return new Set(keys.map(({ url }) => url.slice(url.lastIndexOf("/") + 1)));
}

export function fileBytes(files: OfflineFile[]): number {
  return files.reduce((total, file) => total + file.bytes, 0);
}

async function runBatch(
  phase: Progress["phase"],
  files: OfflineFile[],
  processFile: (file: OfflineFile, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
  report: Report,
): Promise<void> {
  const progress = {
    phase,
    total: files.length,
    completed: 0,
    bytes: 0,
    totalBytes: fileBytes(files),
  };
  report({ ...progress });
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", stop);
  const queue = files.values();
  const run = async () => {
    for (const file of queue) {
      controller.signal.throwIfAborted();
      await processFile(file, controller.signal);
      progress.completed++;
      progress.bytes += file.bytes;
      report({ ...progress });
    }
  };
  const workers = Array.from({ length: Math.min(8, files.length) }, run);
  try {
    await Promise.all(workers);
    signal.throwIfAborted();
  } finally {
    // 出错后必须等同批的写入结束，再允许重试或清缓存。
    stop();
    await Promise.allSettled(workers);
    signal.removeEventListener("abort", stop);
  }
}

export async function fillCache(
  cache: Cache,
  target: Manifest,
  repair: boolean,
  signal: AbortSignal,
  report: Report,
): Promise<void> {
  const valid = await cachedHashes(cache);
  if (repair) {
    await runBatch("verify", missingFiles(target, new Set()), async (file) => {
      const response = await cache.match(contentKey(file.sha256));
      if (!response || await digest(await response.arrayBuffer()) !== file.sha256)
        valid.delete(file.sha256);
    }, signal, report);
  }

  const files = missingFiles(target, valid);
  if (!files.length) return;
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota !== undefined &&
      estimate.quota - (estimate.usage ?? 0) < fileBytes(files))
    throw new OfflineError("quota");

  await runBatch("download", files, async (file, batch) => {
    const buffer = await fetchBytes(file.url, batch);
    if (buffer.byteLength !== file.bytes || await digest(buffer) !== file.sha256)
      throw new OfflineError(repair ? "obsolete" : "integrity");
    batch.throwIfAborted();
    await cache.put(contentKey(file.sha256), new Response(buffer));
  }, signal, report);

  if (missingFiles(target, await cachedHashes(cache)).length)
    throw new OfflineError("storage");
}

export async function removeUnused(cache: Cache, target: Manifest): Promise<void> {
  const keep = new Set(target.files.map((file) => contentKey(file.sha256)));
  for (const key of await cache.keys()) {
    if (!keep.has(key.url)) await cache.delete(key);
  }
}
