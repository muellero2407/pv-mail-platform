import { assetsApi } from "./api";

const MAX_WIDTH = 1200;
const ACCEPTED = ["image/jpeg", "image/png", "image/gif", "image/webp"];

export const UPLOAD_ERRORS: Record<string, string> = {
  storage_not_configured: "Der Bildspeicher (R2) ist noch nicht eingerichtet.",
  unsupported_type: "Dieses Dateiformat wird nicht unterstützt (JPG, PNG, GIF, WebP).",
  too_large: "Das Bild ist zu groß (höchstens 5 MB).",
  unsupported_video: "Bitte einen YouTube- oder Vimeo-Link einfügen.",
  thumbnail_failed: "Das Vorschaubild des Videos konnte nicht geladen werden.",
};

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Bild konnte nicht gelesen werden."));
    };
    img.src = url;
  });
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Bild konnte nicht erzeugt werden."))), type, quality));
}

/** Verkleinert große Bilder auf höchstens 1200 px Breite (GIFs bleiben unverändert, damit Animationen erhalten bleiben). */
async function prepare(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  if (!ACCEPTED.includes(file.type)) throw new Error(UPLOAD_ERRORS.unsupported_type);
  const img = await loadImage(file);
  if (file.type === "image/gif" || img.naturalWidth <= MAX_WIDTH) {
    return { blob: file, width: img.naturalWidth, height: img.naturalHeight };
  }
  const width = MAX_WIDTH;
  const height = Math.round((img.naturalHeight * MAX_WIDTH) / img.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  let blob = await canvasBlob(canvas, type, 0.85);
  // Große PNG-Fotos lieber als JPEG speichern.
  if (type === "image/png" && blob.size > 1_500_000) blob = await canvasBlob(canvas, "image/jpeg", 0.85);
  return { blob, width, height };
}

export async function uploadImage(file: File, kind: "image" | "logo" = "image"): Promise<{ url: string; width: number; height: number }> {
  const { blob, width, height } = await prepare(file);
  const { url } = await assetsApi.upload(blob, { name: file.name, width, height, kind });
  return { url, width, height };
}

/** Holt das Vorschaubild eines YouTube-/Vimeo-Videos, malt ein Play-Symbol darauf und legt es im Bildspeicher ab. */
export async function createVideoThumbnail(videoUrl: string): Promise<{ thumb: string; url: string; title: string }> {
  const { blob, url, title } = await assetsApi.videoThumbnail(videoUrl);
  const img = await loadImage(blob);
  const width = Math.min(1104, img.naturalWidth);
  const height = Math.round((img.naturalHeight * width) / img.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, width, height);
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.fillRect(0, 0, width, height);
  const r = Math.round(Math.min(width, height) * 0.14);
  const cx = width / 2;
  const cy = height / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.32, cy - r * 0.45);
  ctx.lineTo(cx - r * 0.32, cy + r * 0.45);
  ctx.lineTo(cx + r * 0.5, cy);
  ctx.closePath();
  ctx.fillStyle = "#404040";
  ctx.fill();
  const out = await canvasBlob(canvas, "image/jpeg", 0.85);
  const { url: thumb } = await assetsApi.upload(out, { name: `Video ${title || url}`.slice(0, 120), width, height, kind: "video_thumbnail" });
  return { thumb, url, title };
}
