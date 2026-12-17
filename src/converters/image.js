/**
 * Image Converter - Uses HTML5 Canvas API
 * Supports: PNG, JPG, WebP, BMP, GIF, SVG, ICO, TIFF → PNG, JPG, WebP, BMP
 */

import { OUTPUT_MIME_TYPES } from './registry.js';
import { loadImageForCanvas } from '../utils/imageDecode.js';

/**
 * Convert an image file to a target format using Canvas API
 * @param {File} file - The input image file
 * @param {string} outputExt - Target format extension (png, jpg, webp, bmp)
 * @param {object} options - Conversion options
 * @param {number} options.quality - Quality 0-1 (for jpg/webp)
 * @param {function} options.onProgress - Progress callback (0-100)
 * @returns {Promise<Blob>} - Converted image blob
 */
export async function convertImage(file, outputExt, options = {}) {
  const { quality = 0.9, maxDimension = 0, onProgress = () => {} } = options;

  onProgress(10, 'Reading image...');
  onProgress(30, 'Decoding image...');

  // Native decode for standard formats; HEIC/HEIF falls back to the lazy
  // heic2any decoder. maxDimension is applied while drawing the source copy.
  const source = await loadImageForCanvas(file, { maxDimension });
  onProgress(60, 'Converting format...');

  // Draw onto canvas and export
  const canvas = document.createElement('canvas');
  const drawW = source.width;
  const drawH = source.height;
  canvas.width = drawW;
  canvas.height = drawH;

  const ctx = canvas.getContext('2d');

  // For JPG/BMP output, fill white background (no transparency support)
  if (outputExt === 'jpg' || outputExt === 'jpeg' || outputExt === 'bmp') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  ctx.drawImage(source.canvas, 0, 0);
  onProgress(80, 'Encoding output...');

  // Get output MIME type
  const mimeType = OUTPUT_MIME_TYPES[outputExt] || 'image/png';

  // Convert canvas to blob
  const blob = await canvasToBlob(canvas, mimeType, quality);
  onProgress(100, 'Done!');

  return blob;
}

/**
 * Convert canvas to blob
 */
function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error(`Failed to encode image as ${mimeType}. Your browser may not support this output format.`));
        }
      },
      mimeType,
      quality
    );
  });
}
