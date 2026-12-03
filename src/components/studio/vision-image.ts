import { getFile } from "./media";
import type { MediaAsset, VisionImage } from "./types";

// Compress for the vision API only. Never replace the user's original media.
const MAX_JPEG_BYTES = 950_000;
const SIZES = [1600, 1280, 960, 720];

function jpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error("Không nén được ảnh tham chiếu."));
  }, "image/jpeg", quality));
}

function toBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Không đọc được ảnh đã nén."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

export async function visionImageForAsset(asset: MediaAsset, signal: AbortSignal): Promise<VisionImage> {
  signal.throwIfAborted();
  const file = await getFile(asset.id);
  if (!file) throw new Error(`Không tìm thấy ảnh ${asset.name} trong bộ nhớ trình duyệt. Hãy tải ảnh lên lại.`);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error(`Không đọc được hình ảnh ${asset.name}. Hãy chuyển sang JPG hoặc PNG.`); }
  try {
    if (!bitmap.width || !bitmap.height) throw new Error(`Ảnh ${asset.name} không có kích thước hợp lệ.`);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Trình duyệt không hỗ trợ xử lý ảnh Vision.");
    for (const maxEdge of SIZES) {
      signal.throwIfAborted();
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.78, 0.62, 0.48]) {
        const compressed = await jpeg(canvas, quality);
        if (compressed.size <= MAX_JPEG_BYTES) {
          const data = await toBase64(compressed);
          signal.throwIfAborted();
          return { name: asset.name.slice(0, 255), alias: asset.alias, mimeType: "image/jpeg", data };
        }
      }
    }
    throw new Error(`Ảnh ${asset.name} vẫn quá lớn để phân tích. Hãy giảm độ phân giải.`);
  } finally { bitmap.close(); }
}
