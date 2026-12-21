import { exclusive, refreshStatus } from "./checks.js";
import {
  OfflineError,
  offlineName,
  offlineRoot,
  type Installation,
} from "./contracts.js";
import { cachedHashes, fillCache, removeUnused, type Progress } from "./content.js";
import { missingFiles, readRelease } from "./manifest.js";
import { publish } from "./status.js";
import { writeInstallation } from "./storage.js";

export type Operation = "download" | "offline" | "online" | "update" | "repair" | "clear";

export function supported(): boolean {
  return import.meta.env.PROD && window.isSecureContext &&
    Boolean(navigator.serviceWorker && navigator.locks && window.indexedDB &&
      window.caches && crypto.subtle && window.BroadcastChannel);
}

async function ensureWorker(): Promise<void> {
  const scope = offlineRoot();
  const url = new URL("sw.js", scope);
  const active = await navigator.serviceWorker.getRegistration(scope);
  if (active?.active?.scriptURL === url.href && active.scope === scope.href) return;
  try {
    await navigator.serviceWorker.register(url, { scope: scope.href, updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  } catch (error) {
    if (error instanceof TypeError) throw new OfflineError("network");
    throw error;
  }
}

export async function updateFiles(state: Installation) {
  if (!state.update) return [];
  const cache = await caches.open(offlineName());
  return missingFiles(state.update.manifest, await cachedHashes(cache));
}

export async function manage(
  operation: Operation,
  signal: AbortSignal,
  report: (progress: Progress) => void,
): Promise<void> {
  await exclusive(async () => {
    const state = await refreshStatus();
    const offline = state?.offline ?? false;
    if (operation === "clear") {
      await writeInstallation(null);
      try {
        await caches.delete(offlineName());
      } finally {
        publish(null, offline);
      }
      return;
    }
    if (operation === "online") {
      if (state?.offline) {
        const next = { ...state, offline: false };
        await writeInstallation(next);
        publish(next, true);
      }
      return;
    }
    const cache = await caches.open(offlineName());
    if (state && operation === "offline") {
      if (missingFiles(state.current.manifest, await cachedHashes(cache)).length)
        throw new OfflineError("integrity");
      await ensureWorker();
      signal.throwIfAborted();
      const next = { ...state, offline: true };
      await writeInstallation(next);
      publish(next, true);
      return;
    }

    const repair = operation === "repair";
    const updating = operation === "update";
    if ((repair && !state) || (updating && !state?.update) || (operation === "download" && state))
      throw new OfflineError("busy");

    const target = repair && state ? state.current :
      await readRelease(state?.update ? [state.update] : [], signal);
    if (updating && state?.update?.manifestHash !== target.manifestHash)
      throw new OfflineError("obsolete");

    await fillCache(cache, target.manifest, repair, signal, report);
    signal.throwIfAborted();

    // 保存资源后即可断网切换。仅维护本地版本时 Worker 继续放行线上请求。
    await ensureWorker();
    signal.throwIfAborted();
    const timestamp = Date.now();
    const next: Installation = {
      current: target,
      offline: offline || operation === "offline",
      installedAt: timestamp,
      checkedAt: repair && state ? state.checkedAt : timestamp,
      update: repair && state ? state.update : null,
    };
    await writeInstallation(next);
    // 提交之前保留完整旧版，提交之后的清理可在下次成功更新时重试。
    await removeUnused(cache, target.manifest).catch(() => {});
    publish(next, next.offline && !repair);
  });
}
