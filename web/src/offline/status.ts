import { computed, shallowRef } from "vue";
import { offlineName, type Installation } from "./contracts.js";

export const installation = shallowRef<Installation | null>(null);
export const isOffline = computed(() => installation.value?.offline ?? false);
export const hasUpdate = computed(() => Boolean(installation.value?.update));

let channel: BroadcastChannel | undefined;

export function publish(value: Installation | null, reload: boolean): void {
  installation.value = value;
  channel?.postMessage(reload ? "reload" : "refresh");
  if (reload) location.reload();
}

// 默认在线只接收其他标签页的通知。检查器与下载器各自按需加载。
export function watchOfflineStatus(): () => void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator))
    return () => {};

  const refresh = () => {
    void import("./checks.js").then(({ refreshStatus }) => refreshStatus()).catch(() => {});
  };
  const check = () => {
    if (!navigator.serviceWorker.controller || document.hidden) return;
    void import("./checks.js").then(({ checkForUpdate }) => checkForUpdate(true)).catch(() => {});
  };
  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel(offlineName());
    channel.onmessage = ({ data }) => {
      if (data === "reload") location.reload();
      else refresh();
    };
  }
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", check);
  check();
  return () => {
    channel?.close();
    channel = undefined;
    window.removeEventListener("online", check);
    document.removeEventListener("visibilitychange", check);
  };
}
