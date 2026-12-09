import { IDENTITY_LIMITS } from '@atrium/shared';

/** File types the picture picker accepts (PROFILE-1). */
export const PICTURE_ACCEPT = 'image/jpeg,image/png,image/webp';
const ACCEPTED_TYPES: readonly string[] = PICTURE_ACCEPT.split(',');
/** Largest file the person may pick; it is shrunk in the browser before it is sent. */
export const PICTURE_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export const PICTURE_ZOOM = { min: 1, max: 3, step: 0.05 } as const;

export const PICTURE_TYPE_MESSAGE = 'Choose a JPEG, PNG or WebP picture.';
export const PICTURE_SIZE_MESSAGE = 'That picture is larger than 5 MB. Choose a smaller one.';
export const PICTURE_UNREADABLE_MESSAGE = "Couldn't read that picture. Choose another one.";
export const PICTURE_PIXELS_MESSAGE =
  'That picture has too many pixels (over 50 megapixels). Choose a smaller one.';
export const PICTURE_ENCODE_MESSAGE =
  "This browser can't prepare the picture. Try another browser.";

/** An error message for a file that can't be used, or null when it can. */
export function checkPictureFile(file: { type: string; size: number }): string | null {
  if (!ACCEPTED_TYPES.includes(file.type)) return PICTURE_TYPE_MESSAGE;
  if (file.size > PICTURE_MAX_UPLOAD_BYTES) return PICTURE_SIZE_MESSAGE;
  return null;
}

/** Largest picture, in pixels, that is drawn: a huge decoded image can exhaust a phone's memory. */
export const PICTURE_MAX_PIXELS = 50_000_000;

/** An error whose message is meant to be shown to the person as it is. */
export class PictureError extends Error {}

/** An error message for an image that has too many pixels to draw, or null when it is fine. */
export function checkPictureDimensions(width: number, height: number): string | null {
  return width * height > PICTURE_MAX_PIXELS ? PICTURE_PIXELS_MESSAGE : null;
}

export interface SquareCrop {
  sx: number;
  sy: number;
  side: number;
}

/** The centered square of an image that is shown at `zoom` (1 = the largest square that fits). */
export function centerCrop(width: number, height: number, zoom: number): SquareCrop {
  const side = Math.min(width, height) / Math.max(zoom, 1);
  return { sx: (width - side) / 2, sy: (height - side) / 2, side };
}

/** A decoded picture ready to draw. `release` frees it (an object URL or a bitmap). */
export interface PictureSource {
  image: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

/**
 * Decodes the chosen file, honoring its camera orientation. Rejects when it isn't a readable image,
 * and with a `PictureError` when it has more than 50 megapixels (nothing is drawn then).
 */
export async function loadPicture(file: Blob): Promise<PictureSource> {
  const source = await decodePicture(file);
  const tooBig = checkPictureDimensions(source.width, source.height);
  if (tooBig) {
    source.release();
    throw new PictureError(tooBig);
  }
  return source;
}

async function decodePicture(file: Blob): Promise<PictureSource> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return {
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return {
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** Draws the centered, zoomed square of `source` onto a 256 x 256 canvas. */
export function drawAvatar(canvas: HTMLCanvasElement, source: PictureSource, zoom: number): void {
  const size = IDENTITY_LIMITS.pictureSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { sx, sy, side } = centerCrop(source.width, source.height, zoom);
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, sx, sy, side, side, 0, 0, size, size);
}

const QUALITIES = [0.85, 0.7, 0.5];

const toBlob = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Encodes the canvas as WebP, lowering the quality until it fits the server's 64 KB limit. Rejects
 * with `PICTURE_ENCODE_MESSAGE` when the browser can't make a WebP (some old Safari versions fall
 * back to PNG) or the result is still too large.
 */
export async function encodeAvatar(canvas: HTMLCanvasElement): Promise<string> {
  for (const quality of QUALITIES) {
    const blob = await toBlob(canvas, quality);
    if (!blob || blob.type !== 'image/webp') throw new Error(PICTURE_ENCODE_MESSAGE);
    if (blob.size <= IDENTITY_LIMITS.pictureMaxBytes) return toBase64(blob);
  }
  throw new Error(PICTURE_ENCODE_MESSAGE);
}
