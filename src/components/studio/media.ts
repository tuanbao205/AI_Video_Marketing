import { useEffect, useState } from "react";

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  mp4: "video/mp4", mov: "video/quicktime",
};
const aliases: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "image/x-png": "image/png",
  "video/mov": "video/quicktime", "video/x-quicktime": "video/quicktime",
};
const imageExtensions = ".jpg,.jpeg,.png,.webp";
export const mediaExtensions = `${imageExtensions},.mp4,.mov`;
export const logoExtensions = imageExtensions;

type MediaValidation = { error: string } | { kind: "image" | "video"; mimeType: string };

export function validateMedia(file: File, imagesOnly = false): MediaValidation {
  const extension = file.name.toLowerCase().split(".").at(-1) ?? "";
  const mimeType = Object.hasOwn(MIME_BY_EXTENSION, extension) ? MIME_BY_EXTENSION[extension] : "";
  const browserType = Object.hasOwn(aliases, file.type) ? aliases[file.type] : file.type;
  const kind = mimeType.startsWith("image/") ? "image" : "video";
  const sizeLimit = kind === "image" ? 20 : 100;
  if (!mimeType || (imagesOnly && kind === "video")
    || (browserType && browserType !== "application/octet-stream" && browserType !== mimeType)) {
    return { error: `${file.name}: định dạng không được hỗ trợ.` };
  }
  if (file.size === 0) return { error: `${file.name}: tệp rỗng.` };
  if (file.size > sizeLimit * 1024 ** 2) return { error: `${file.name}: vượt giới hạn ${sizeLimit} MB.` };
  return { kind, mimeType };
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;
}

let connection: Promise<IDBDatabase> | undefined;

function openDatabase() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("ai-video-marketing-studio", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files");
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("IndexedDB blocked by another tab"));
    }).catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
  }
  return connection;
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction("files", mode);
    const request = action(transaction.objectStore("files"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? request.error);
    transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}

export function saveFile(id: string, file: Blob) {
  return transact("readwrite", (store) => store.put(file, id));
}

export function deleteFile(id: string) {
  return transact("readwrite", (store) => store.delete(id));
}

export async function getFile(id: string) {
  const blob: unknown = await transact("readonly", (store) => store.get(id));
  return blob instanceof Blob ? blob : undefined;
}

export function useFileUrl(fileId: string | undefined) {
  const [loaded, setLoaded] = useState<{ id: string; url?: string; error?: string }>();
  useEffect(() => {
    if (!fileId) return;
    const key = fileId;
    let disposed = false;
    let url: string | undefined;

    async function readFile() {
      try {
        const blob = await getFile(key);
        if (disposed) return;
        if (!blob) {
          setLoaded({ id: key, error: "Tệp không còn trong bộ nhớ trình duyệt." });
          return;
        }
        url = URL.createObjectURL(blob);
        setLoaded({ id: key, url });
      } catch {
        if (!disposed) setLoaded({ id: key, error: "Không đọc được tệp trong trình duyệt." });
      }
    }

    void readFile();
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId]);
  return fileId && loaded?.id === fileId ? loaded : undefined;
}
