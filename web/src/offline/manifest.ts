import {
  OfflineError,
  offlineRoot,
  type Manifest,
  type OfflineFile,
  type Release,
} from "./contracts.js";

export async function digest(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function fetchBytes(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  try {
    const response = await fetch(new URL(url.slice(1), offlineRoot()), {
      cache: "no-store",
      redirect: "error",
      headers: { "X-BC5R-Download": "1" },
      signal: signal ?? null,
    });
    if (response.status === 404) throw new OfflineError("obsolete");
    if (!response.ok) throw new OfflineError("network");
    return await response.arrayBuffer();
  } catch (error) {
    if (signal?.aborted && signal.reason?.name !== "TimeoutError") signal.throwIfAborted();
    if (error instanceof OfflineError) throw error;
    throw new OfflineError("network");
  }
}

function decode(buffer: ArrayBuffer) {
  try {
    return JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    throw new OfflineError("integrity");
  }
}

function validPath(value: string): boolean {
  return typeof value === "string" &&
    /^\/(?!\/)[^?#\\]*$/.test(value) &&
    new URL(value, "https://example.org").pathname === value;
}

function validFile(file: OfflineFile): boolean {
  return Boolean(file) && validPath(file.url) &&
    Number.isSafeInteger(file.bytes) && file.bytes >= 0 &&
    typeof file.type === "string" && /^[\x20-\x7e]+$/.test(file.type) &&
    /^[a-f0-9]{64}$/.test(file.sha256);
}

export async function readRelease(
  known: Release[],
  signal?: AbortSignal,
): Promise<Release> {
  const descriptor = decode(await fetchBytes("/offline/version.json", signal));
  if (!/^[a-f0-9]{64}$/.test(descriptor?.manifestHash))
    throw new OfflineError("integrity");
  const { manifestHash, version } = descriptor;
  const existing = known.find((release) => release.manifestHash === manifestHash);
  if (existing && existing.manifest.version === version) return existing;
  const bytes = await fetchBytes("/offline/manifest.json", signal);
  if (await digest(bytes) !== manifestHash) throw new OfflineError("integrity");
  const manifest: Manifest = decode(bytes);
  if (!manifest || manifest.version !== version || !/^[a-f0-9]{12}$/.test(version) ||
      !Array.isArray(manifest.routes) || !manifest.routes.every(validPath) ||
      !Array.isArray(manifest.files) || !manifest.files.every(validFile) ||
      manifest.bytes !== manifest.files.reduce((total, file) => total + file.bytes, 0))
    throw new OfflineError("integrity");
  const urls = new Set(manifest.files.map((file) => file.url));
  if (urls.size !== manifest.files.length ||
      !["/", "/en", "/offline/shell.html", "/404.html"].every((url) => urls.has(url)))
    throw new OfflineError("integrity");
  return { manifest, manifestHash };
}

export function missingFiles(manifest: Manifest, present: ReadonlySet<string>): OfflineFile[] {
  const missing = new Map<string, OfflineFile>();
  for (const file of manifest.files) {
    if (!present.has(file.sha256) && !missing.has(file.sha256))
      missing.set(file.sha256, file);
  }
  return [...missing.values()];
}
