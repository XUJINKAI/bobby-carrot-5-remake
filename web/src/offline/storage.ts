import { offlineName, type Installation } from "./contracts.js";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(offlineName(), 1);
    request.onupgradeneeded = () => request.result.createObjectStore("state");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// 运行模式单独索引，在线导航只需读取一个布尔值。写入时与版本清单一起提交。
export async function readInstallation(activeOnly = false): Promise<Installation | null> {
  const db = await openDatabase();
  try {
    return await new Promise<Installation | null>((resolve, reject) => {
      const transaction = db.transaction("state");
      const store = transaction.objectStore("state");
      const read = () => {
        const request = store.get("installation");
        request.onsuccess = () => resolve(request.result ?? null);
      };
      transaction.onabort = () => reject(transaction.error);
      if (!activeOnly) {
        read();
        return;
      }
      const mode = store.get("offline");
      mode.onsuccess = () => {
        if (mode.result) read();
        else resolve(null);
      };
    });
  } finally {
    db.close();
  }
}

export async function writeInstallation(value: Installation | null): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("state", "readwrite");
      const store = transaction.objectStore("state");
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve();
      if (value) {
        store.put(value.offline, "offline");
        store.put(value, "installation");
      } else {
        store.clear();
      }
    });
  } finally {
    db.close();
  }
}
