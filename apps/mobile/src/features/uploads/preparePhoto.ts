import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

/** Read the generated file as a Blob on both native and web. */
function readPhotoBlob(uri: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.onload = () => {
      if (request.status >= 400 || !(request.response instanceof Blob) || !request.response.size) {
        reject(new Error('Could not read the converted photo. Please choose it again.'));
        return;
      }
      resolve(request.response);
    };
    request.onerror = () => reject(new Error('Could not read the converted photo. Please choose it again.'));
    request.onabort = request.onerror;
    request.open('GET', uri, true);
    request.responseType = 'blob';
    request.send();
  });
}

/**
 * Decode the selected image and save real JPEG bytes. Picker metadata can refer
 * to the original HEIC file even when the returned URI is a different format.
 * Limit decoded dimensions and try a lower quality only if the upload is large.
 */
export async function prepareUploadPhoto(uri: string, options: {
  maxBytes: number;
  maxDimension: number;
  base64?: boolean;
}): Promise<{ blob: Blob; base64?: string }> {
  let context: ReturnType<typeof ImageManipulator.manipulate> | undefined;
  let image: Awaited<ReturnType<NonNullable<typeof context>['renderAsync']>> | undefined;
  try {
    context = ImageManipulator.manipulate(uri, {
      maxWidth: options.maxDimension,
      maxHeight: options.maxDimension,
    });
    image = await context.renderAsync();
    for (const compress of [0.94, 0.84, 0.74]) {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: options.base64 ?? false });
      try {
        const blob = await readPhotoBlob(saved.uri);
        if (blob.size < options.maxBytes && (!options.base64 || saved.base64)) {
          return { blob, ...(saved.base64 ? { base64: saved.base64 } : {}) };
        }
      } finally {
        if (saved.uri.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(saved.uri);
        }
      }
    }
    throw new Error('This photo is still too large. Choose a smaller, clear photo and try again.');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('This photo is still too large.')) throw error;
    throw new Error('This photo could not be converted. Try taking a new photo or exporting it as JPEG or PNG.');
  } finally {
    image?.release();
    context?.release();
  }
}
