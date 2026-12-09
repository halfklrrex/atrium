import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PICTURE_ENCODE_MESSAGE,
  PICTURE_MAX_UPLOAD_BYTES,
  PICTURE_SIZE_MESSAGE,
  PICTURE_TYPE_MESSAGE,
  centerCrop,
  checkPictureFile,
  encodeAvatar,
} from './identity-picture';

describe('checkPictureFile', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp'])('accepts %s', (type) => {
    expect(checkPictureFile({ type, size: 1000 })).toBeNull();
  });

  it('accepts a file of exactly 5 MB and refuses one byte more', () => {
    expect(checkPictureFile({ type: 'image/png', size: PICTURE_MAX_UPLOAD_BYTES })).toBeNull();
    expect(checkPictureFile({ type: 'image/png', size: PICTURE_MAX_UPLOAD_BYTES + 1 })).toBe(
      PICTURE_SIZE_MESSAGE,
    );
  });

  it.each(['image/gif', 'image/heic', 'application/pdf', ''])('refuses %j', (type) => {
    expect(checkPictureFile({ type, size: 10 })).toBe(PICTURE_TYPE_MESSAGE);
  });
});

describe('centerCrop', () => {
  it('takes the largest centered square at zoom 1', () => {
    expect(centerCrop(400, 200, 1)).toEqual({ sx: 100, sy: 0, side: 200 });
    expect(centerCrop(200, 400, 1)).toEqual({ sx: 0, sy: 100, side: 200 });
  });

  it('shrinks the square around the center when zoomed', () => {
    expect(centerCrop(400, 400, 2)).toEqual({ sx: 100, sy: 100, side: 200 });
  });

  it('never zooms out past the full square', () => {
    expect(centerCrop(300, 300, 0.2)).toEqual({ sx: 0, sy: 0, side: 300 });
  });
});

describe('encodeAvatar', () => {
  afterEach(() => vi.restoreAllMocks());

  const canvasWith = (blobs: Array<{ type: string; size: number } | null>) => {
    const toBlob = vi.fn((cb: BlobCallback) => {
      const next = blobs.shift() ?? null;
      cb(next ? new Blob([new Uint8Array(next.size)], { type: next.type }) : null);
    });
    return { canvas: { toBlob } as unknown as HTMLCanvasElement, toBlob };
  };

  it('returns the base64 of the first WebP that fits', async () => {
    const { canvas, toBlob } = canvasWith([{ type: 'image/webp', size: 3 }]);
    await expect(encodeAvatar(canvas)).resolves.toBe('AAAA');
    expect(toBlob).toHaveBeenCalledTimes(1);
  });

  it('lowers the quality when the first result is over 64 KB', async () => {
    const { canvas, toBlob } = canvasWith([
      { type: 'image/webp', size: 70 * 1024 },
      { type: 'image/webp', size: 3 },
    ]);
    await expect(encodeAvatar(canvas)).resolves.toBe('AAAA');
    expect(toBlob).toHaveBeenCalledTimes(2);
  });

  it('refuses a browser that falls back to PNG', async () => {
    const { canvas } = canvasWith([{ type: 'image/png', size: 10 }]);
    await expect(encodeAvatar(canvas)).rejects.toThrow(PICTURE_ENCODE_MESSAGE);
  });

  it('refuses when no quality gets under the limit', async () => {
    const big = { type: 'image/webp', size: 70 * 1024 };
    const { canvas } = canvasWith([big, big, big]);
    await expect(encodeAvatar(canvas)).rejects.toThrow(PICTURE_ENCODE_MESSAGE);
  });
});
