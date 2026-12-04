import type { Storage } from "@yourworkspace/storage-core";
import { LocalStorage } from "@yourworkspace/storage-local";

// Сервер выбирает каталог при настройке. Проверяйте право записи до вызова put.
export function attachmentStorage(root: string) {
  return new LocalStorage({ root, maxBytes: 20 * 1024 * 1024, timeoutMs: 5000 });
}

export async function saveAttachment(storage: Storage, key: string, file: Blob) {
  await storage.put(key, file.stream());
  return storage.stat(key);
}
