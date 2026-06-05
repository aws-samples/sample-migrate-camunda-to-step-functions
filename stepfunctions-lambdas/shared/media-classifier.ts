/**
 * Media classification utilities.
 * Single Responsibility: classifies media files by extension.
 * Extracted to eliminate duplication across extract-media-info and transcode functions.
 */

import { MediaType, VIDEO_FORMATS, AUDIO_FORMATS } from './types';

/**
 * Extract the file extension from a filename or S3 key.
 * Handles paths with multiple dots (e.g., "archive.tar.gz" → "gz").
 */
export function getFileExtension(filename: string): string {
  if (!filename || typeof filename !== 'string') {
    return '';
  }
  const lastDotIndex = filename.lastIndexOf('.');
  if (lastDotIndex === -1 || lastDotIndex === filename.length - 1) {
    return '';
  }
  return filename.slice(lastDotIndex + 1).toLowerCase();
}

/**
 * Classify a file format into a media type category.
 * Uses constant-time Set lookups for O(1) classification.
 */
export function classifyMediaType(format: string): MediaType {
  if (!format) return 'unsupported';

  const normalizedFormat = format.toLowerCase();

  if (videoFormatSet.has(normalizedFormat)) return 'video';
  if (audioFormatSet.has(normalizedFormat)) return 'audio';
  return 'unsupported';
}

// Pre-computed Sets for O(1) lookup instead of O(n) Array.includes()
const videoFormatSet = new Set<string>(VIDEO_FORMATS);
const audioFormatSet = new Set<string>(AUDIO_FORMATS);
