/** Test helpers: minimal WebP headers (only what `readWebpSize` reads), no real image data. */

function riff(chunk: Uint8Array): Uint8Array {
  const padded = chunk.length % 2 === 0 ? chunk : Uint8Array.from([...chunk, 0]);
  const out = new Uint8Array(12 + padded.length);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 4 + padded.length, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set(padded, 12);
  return out;
}

const tag = (name: string, payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(8 + payload.length);
  out.set(
    [...name].map((c) => c.charCodeAt(0)),
    0,
  );
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
};

/** Lossy (`VP8 `) with the given size and `extra` filler bytes. */
export function lossyWebp(width: number, height: number, extra = 20): Uint8Array {
  const payload = new Uint8Array(10 + extra);
  payload.set([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a], 0);
  const view = new DataView(payload.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return riff(tag('VP8 ', payload));
}

/** Lossless (`VP8L`). */
export function losslessWebp(width: number, height: number): Uint8Array {
  const payload = new Uint8Array(16);
  payload[0] = 0x2f;
  new DataView(payload.buffer).setUint32(1, (width - 1) | ((height - 1) << 14), true);
  return riff(tag('VP8L', payload));
}

/** Extended (`VP8X`), optionally flagged as animated. */
export function extendedWebp(width: number, height: number, animated = false): Uint8Array {
  const payload = new Uint8Array(20);
  payload[0] = animated ? 0x02 : 0x00;
  const w = width - 1;
  const h = height - 1;
  payload.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 4);
  payload.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 7);
  return riff(tag('VP8X', payload));
}

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
