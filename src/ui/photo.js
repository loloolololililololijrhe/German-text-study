// Photos of a page: choosing or taking them, and making them small enough to send.

import { MAX_EDGE, MAX_PHOTOS, fitSize } from '../lib/scan.js';

/**
 * Let the learner take a photo (`camera`) or choose one or more pictures.
 * Resolves to the chosen files, at most MAX_PHOTOS; to none if the dialog is closed.
 */
export function pickPhotos({ camera = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    // Set as an attribute: not every browser has the matching property, and the camera opens only if it is there.
    if (camera) input.setAttribute('capture', 'environment');
    else input.multiple = true;
    input.addEventListener('change', () => resolve([...input.files].slice(0, MAX_PHOTOS)));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

/**
 * A picture as it is sent: turned upright, shrunk to MAX_EDGE on its longer
 * side and encoded as JPEG. Resolves to { data, mediaType, width, height },
 * `data` being base64. Rejects if the browser cannot read the file as a picture.
 */
export async function shrinkPhoto(file, { max = MAX_EDGE, quality = 0.85 } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('This picture could not be opened. Try a JPEG or PNG file.'));
      img.src = url;
    });
    const { width, height } = fitSize(img.naturalWidth, img.naturalHeight, max);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    // A white ground, so that a picture with transparent parts does not turn black as JPEG.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (!data) throw new Error('This picture could not be prepared for sending.');
    return { data, mediaType: 'image/jpeg', width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
