import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PICTURE_ENCODE_MESSAGE,
  PICTURE_MAX_PIXELS,
  PICTURE_MAX_UPLOAD_BYTES,
  PICTURE_PIXELS_MESSAGE,
  PictureError,
  PICTURE_SIZE_MESSAGE,
  PICTURE_TYPE_MESSAGE,
  centerCrop,
  checkPictureDimensions,
  checkPictureFile,
  loadPicture,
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

describe('checkPictureDimensions and loadPicture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts up to 50 megapixels and refuses more', () => {
    expect(checkPictureDimensions(10_000, 5_000)).toBeNull();
    expect(PICTURE_MAX_PIXELS).toBe(50_000_000);
    expect(checkPictureDimensions(10_001, 5_000)).toBe(PICTURE_PIXELS_MESSAGE);
    expect(checkPictureDimensions(20_000, 20_000)).toBe(PICTURE_PIXELS_MESSAGE);
  });

  it('rejects a huge image with a clear message and frees it before anything is drawn', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 9000, height: 9000, close }));
    const error = await loadPicture(new Blob(['x'])).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PictureError);
    expect((error as Error).message).toBe(PICTURE_PIXELS_MESSAGE);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('returns a normal picture', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close }));
    const source = await loadPicture(new Blob(['x']));
    expect(source).toMatchObject({ width: 4000, height: 3000 });
    expect(close).not.toHaveBeenCalled();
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
