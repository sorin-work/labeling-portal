import { pictureType } from '../files';

/**
 * How large a picture is, from the first bytes of its file. Only the header is
 * looked at and nothing is decoded. AVIF is not read: its size sits in boxes
 * within boxes, and who has such a file can give the size on the page.
 */

type Size = { width: number; height: number };

/** So much of a file is enough: a photo carries its preview before its size. */
export const HEADER_BYTES = 512 * 1024;

const sized = (width: number, height: number): Size | null =>
  width > 0 && height > 0 ? { width, height } : null;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Whether the camera was held sideways: a browser then shows the picture turned. */
function isTurned(exif: Uint8Array): boolean {
  if (String.fromCharCode(...exif.subarray(0, 4)) !== 'Exif') return false;
  const tiff = view(exif.subarray(6));
  const little = tiff.getUint16(0) === 0x4949;
  const start = tiff.getUint32(4, little);
  const entries = tiff.getUint16(start, little);
  for (let i = 0; i < entries; i++) {
    const at = start + 2 + i * 12;
    if (tiff.getUint16(at, little) === 0x0112) return tiff.getUint16(at + 8, little) >= 5;
  }
  return false;
}

function jpegSize(bytes: Uint8Array): Size | null {
  const data = view(bytes);
  let turned = false;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    // a marker can have fill bytes in front of it
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = data.getUint16(at + 2);
    if (marker === 0xe1) {
      try {
        turned ||= isTurned(bytes.subarray(at + 4, at + 2 + length));
      } catch {
        // a damaged note about the camera says nothing about the picture
      }
    }
    // the frame headers; c4, c8 and cc in between are something else
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [data.getUint16(at + 5), data.getUint16(at + 7)];
      return turned ? sized(height, width) : sized(width, height);
    }
    at += 2 + length;
  }
  return null;
}

function webpSize(bytes: Uint8Array): Size | null {
  const data = view(bytes);
  const three = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  switch (String.fromCharCode(...bytes.subarray(12, 16))) {
    case 'VP8 ':
      return sized(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    case 'VP8L': {
      const bits = data.getUint32(21, true);
      return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    case 'VP8X':
      return sized(three(24) + 1, three(27) + 1);
    default:
      return null;
  }
}

/** Width and height as a browser shows the picture, or null when the bytes do not say. */
export function pictureSize(bytes: Uint8Array): Size | null {
  const type = pictureType(bytes);
  try {
    switch (type) {
      case 'image/png':
        return sized(view(bytes).getUint32(16), view(bytes).getUint32(20));
      case 'image/gif':
        return sized(view(bytes).getUint16(6, true), view(bytes).getUint16(8, true));
      case 'image/jpeg':
        return jpegSize(bytes);
      case 'image/webp':
        return webpSize(bytes);
      case 'image/avif':
      case null:
        return null;
    }
  } catch {
    // the file ends before it says so
    return null;
  }
}
