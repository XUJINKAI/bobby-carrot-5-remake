import { computed, onBeforeUnmount, ref, watch } from "vue";
import { getWebLocale, webT, type WebTranslationKey } from "../../i18n/webI18n.js";
import { checkForUpdate, refreshStatus } from "../../offline/checks.js";
import { OfflineError, offlineName } from "../../offline/contracts.js";
import { fileBytes, type Progress } from "../../offline/content.js";
import { manage, supported, updateFiles, type Operation } from "../../offline/manager.js";
import { installation, isOffline } from "../../offline/status.js";

type Action = Operation | "check";
const success = {
  clear: "offline.cleared",
  repair: "offline.verified",
  download: "offline.downloaded",
  update: "offline.current",
  check: "offline.current",
} as const;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + "\u00a0B";
  const mib = bytes >= 1024 * 1024;
  const value = bytes / (mib ? 1024 * 1024 : 1024);
  return value.toLocaleString(getWebLocale(), { maximumFractionDigits: 2 }) +
    (mib ? "\u00a0MiB" : "\u00a0KiB");
}

export function useOfflineSettings() {
  const available = supported();
  const ready = ref(false);
  const connected = ref(navigator.onLine);
  const partial = ref(false);
  const pending = ref<Action | null>(null);
  const busy = ref<Action | null>(null);
  const retry = ref<Action | null>(null);
  const progress = ref<Progress | null>(null);
  const message = ref<WebTranslationKey | null>(null);
  const difference = ref<{ count: number; size: string } | null>(null);
  const postponed = ref(false);
  let controller: AbortController | null = null;
  const connectionChanged = () => {
    connected.value = navigator.onLine;
  };
  window.addEventListener("online", connectionChanged);
  window.addEventListener("offline", connectionChanged);
  onBeforeUnmount(() => {
    controller?.abort();
    window.removeEventListener("online", connectionChanged);
    window.removeEventListener("offline", connectionChanged);
  });

  async function readPartial(): Promise<void> {
    partial.value = false;
    if (installation.value || !await caches.has(offlineName())) return;
    const cache = await caches.open(offlineName());
    partial.value = (await cache.keys()).length > 0;
  }

  async function initialize(): Promise<void> {
    try {
      await refreshStatus();
      await readPartial();
      ready.value = true;
    } catch {
      message.value = "offline.storage";
    }
  }
  if (available) void initialize();

  watch(installation, async (value) => {
    difference.value = null;
    postponed.value = false;
    if (!value?.update) return;
    try {
      const files = await updateFiles(value);
      if (value === installation.value)
        difference.value = { count: files.length, size: formatSize(fileBytes(files)) };
    } catch {
      message.value = "offline.storage";
    }
  }, { immediate: true });

  const confirmation = computed(() => {
    if (pending.value === "clear") {
      return [webT("offline.clearConfirm"), isOffline.value && webT("offline.clearReload")]
        .filter(Boolean).join(" ");
    }
    if (pending.value === "update") return webT("offline.reloadUpdate");
    if (pending.value === "offline" && !installation.value)
      return webT("offline.installFirst") + " " + webT("offline.reload");
    return webT("offline.reload");
  });

  const feedback = computed(() => {
    const current = progress.value;
    if (current) {
      const key = current.phase === "verify" ? "offline.verifyProgress" : "offline.downloadProgress";
      return webT(key, {
        done: current.completed,
        total: current.total,
        size: formatSize(current.bytes),
        totalSize: formatSize(current.totalBytes),
      });
    }
    if (busy.value) return webT(busy.value === "check" ? "offline.checking" : "offline.working");
    return message.value ? webT(message.value) : "";
  });

  function request(action: Action): void {
    if (busy.value) return;
    if (action === "offline" || action === "online" || action === "clear" ||
        (action === "update" && isOffline.value)) {
      pending.value = action;
      return;
    }
    void execute(action);
  }

  async function execute(action: Action): Promise<void> {
    pending.value = null;
    busy.value = action;
    message.value = null;
    retry.value = null;
    controller = new AbortController();
    const { signal } = controller;
    try {
      if (action === "check") await checkForUpdate(false);
      else await manage(action, signal, (value) => {
        progress.value = value;
      });
      if (action !== "online" && action !== "offline" &&
          (action !== "check" || !installation.value?.update))
        message.value = success[action];
    } catch (error) {
      if (signal.aborted) message.value = "offline.cancelled";
      else {
        retry.value = action;
        if (error instanceof OfflineError) message.value = `offline.${error.problem}`;
        else if (error instanceof DOMException && error.name === "QuotaExceededError")
          message.value = "offline.quota";
        else message.value = "offline.storage";
      }
      await refreshStatus().catch(() => {});
    } finally {
      controller = null;
      busy.value = null;
      progress.value = null;
      await readPartial().catch(() => {});
    }
  }

  function dismiss(): void {
    pending.value = null;
  }

  return {
    available,
    ready,
    connected,
    partial,
    pending,
    busy,
    retry,
    progress,
    feedback,
    difference,
    postponed,
    confirmation,
    request,
    dismiss,
    confirm: () => pending.value && execute(pending.value),
    cancel: () => controller?.abort(),
  };
}
