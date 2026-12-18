import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ manipulate: vi.fn(), render: vi.fn(), save: vi.fn(), releaseImage: vi.fn(), releaseContext: vi.fn() }));
vi.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: mocks.manipulate },
  SaveFormat: { JPEG: 'jpeg' },
}));

import { prepareUploadPhoto } from '../src/features/uploads/preparePhoto';

describe('prepareUploadPhoto', () => {
  let sizes: number[];

  beforeEach(() => {
    vi.clearAllMocks();
    sizes = [100];
    mocks.manipulate.mockReturnValue({ renderAsync: mocks.render, release: mocks.releaseContext });
    mocks.render.mockResolvedValue({ saveAsync: mocks.save, release: mocks.releaseImage });
    mocks.save.mockImplementation(async ({ base64 }: { base64: boolean }) => ({
      uri: 'file:///converted.jpg', ...(base64 ? { base64: 'YWJj' } : {}),
    }));
    vi.stubGlobal('XMLHttpRequest', class {
      status = 200;
      response = new Blob([new Uint8Array(sizes.shift() ?? 100)], { type: 'image/jpeg' });
      onload?: () => void;
      open() {}
      send() { this.onload?.(); }
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('converts the selected URI to JPEG and releases native resources', async () => {
    const result = await prepareUploadPhoto('file:///scan.heic', { maxBytes: 1000, maxDimension: 3200 });
    expect(mocks.manipulate).toHaveBeenCalledWith('file:///scan.heic', { maxWidth: 3200, maxHeight: 3200 });
    expect(mocks.save).toHaveBeenCalledWith({ format: 'jpeg', compress: 0.94, base64: false });
    expect(result.blob.type).toBe('image/jpeg');
    expect(mocks.releaseImage).toHaveBeenCalledOnce();
    expect(mocks.releaseContext).toHaveBeenCalledOnce();
  });

  it('retries a large image at lower quality and returns base64 when requested', async () => {
    sizes = [1000, 300];
    const result = await prepareUploadPhoto('file:///scan.png', { maxBytes: 1000, maxDimension: 2000, base64: true });
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenLastCalledWith({ format: 'jpeg', compress: 0.84, base64: true });
    expect(result.base64).toBe('YWJj');
    expect(result.blob.size).toBe(300);
  });

  it('rejects files that remain above the storage limit', async () => {
    sizes = [1000, 1000, 1000];
    await expect(prepareUploadPhoto('file:///large.jpg', { maxBytes: 1000, maxDimension: 3200 }))
      .rejects.toThrow('still too large');
    expect(mocks.releaseImage).toHaveBeenCalledOnce();
  });

  it('shows a useful error and releases the context when decoding fails', async () => {
    mocks.render.mockRejectedValueOnce(new Error('Unsupported image'));
    await expect(prepareUploadPhoto('file:///unknown.heif', { maxBytes: 1000, maxDimension: 3200 }))
      .rejects.toThrow('exporting it as JPEG or PNG');
    expect(mocks.releaseContext).toHaveBeenCalledOnce();
  });
});
