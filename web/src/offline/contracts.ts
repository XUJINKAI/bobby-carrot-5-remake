export interface OfflineFile {
  url: string;
  bytes: number;
  sha256: string;
  type: string;
}

export interface Manifest {
  version: string;
  files: OfflineFile[];
  routes: string[];
  bytes: number;
}

export interface Release {
  manifestHash: string;
  manifest: Manifest;
}

export interface Installation {
  offline: boolean;
  current: Release;
  installedAt: number;
  checkedAt: number;
  update: Release | null;
}

export type OfflineProblem =
  | "network"
  | "integrity"
  | "quota"
  | "busy"
  | "storage"
  | "obsolete";

export class OfflineError extends Error {
  constructor(readonly problem: OfflineProblem) {
    super(problem);
  }
}

export function offlineRoot(): URL {
  const base = typeof document === "undefined" ? location.href : document.baseURI;
  return new URL(".", base);
}

export function offlineName(): string {
  return "bc5r:offline:" + offlineRoot().pathname;
}

export function contentKey(hash: string): string {
  return new URL("offline/content/" + hash, offlineRoot()).href;
}
