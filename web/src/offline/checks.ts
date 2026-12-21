import { OfflineError, offlineName, type Installation } from "./contracts.js";
import { readRelease } from "./manifest.js";
import { installation, publish } from "./status.js";
import { readInstallation, writeInstallation } from "./storage.js";

const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

export function shouldCheck(state: Installation, now: number): boolean {
  return state.offline &&
    (now < state.checkedAt || now - state.checkedAt >= CHECK_INTERVAL);
}

export async function refreshStatus(): Promise<Installation | null> {
  const value = await readInstallation();
  installation.value = value;
  return value;
}

export async function exclusive<T>(run: () => Promise<T>): Promise<T> {
  // 前台操作可等待另一个标签页的短事务，但不能被长时间下载一直阻塞。
  const signal = AbortSignal.timeout(3000);
  try {
    return await navigator.locks.request(offlineName(), { signal }, run);
  } catch (error) {
    if (error === signal.reason) throw new OfflineError("busy");
    throw error;
  }
}

export async function checkForUpdate(automatic: boolean): Promise<void> {
  const state = await refreshStatus();
  if (!state || (automatic && !shouldCheck(state, Date.now()))) return;
  const known = [state.current];
  if (state.update) known.push(state.update);
  const latest = await readRelease(known, AbortSignal.timeout(15000));
  await exclusive(async () => {
    // 请求期间可能已经安装、清除或切换模式，迟到的结果不能覆盖新状态。
    const active = await readInstallation();
    if (!active || active.installedAt !== state.installedAt ||
        active.checkedAt !== state.checkedAt || active.offline !== state.offline) return;
    const value = {
      ...state,
      checkedAt: Date.now(),
      update: latest.manifestHash === state.current.manifestHash ? null : latest,
    };
    await writeInstallation(value);
    publish(value, false);
  });
}
