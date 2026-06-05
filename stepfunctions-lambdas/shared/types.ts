/**
 * Shared type definitions for the media processing workflow.
 * Centralizes interfaces to enforce consistency across Lambda functions
 * and eliminate type duplication (DRY principle).
 */

/** Supported media types for the workflow */
export type MediaType = 'video' | 'audio' | 'unsupported';

/** Workflow lifecycle statuses */
export enum WorkflowStatus {
  STARTED = 'STARTED',
  MEDIA_INFO_EXTRACTED = 'MEDIA_INFO_EXTRACTED',
  VIDEO_TRANSCODING_STARTED = 'VIDEO_TRANSCODING_STARTED',
  AUDIO_TRANSCODING_STARTED = 'AUDIO_TRANSCODING_STARTED',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

/** Base input shared by all workflow Lambda functions */
export interface WorkflowInput {
  workflowId: string;
  inputBucket: string;
  inputKey: string;
}

/** Media metadata extracted from the source file */
export interface MediaInfo {
  mediaType: MediaType;
  format: string;
  size: number;
  duration?: number;
  width?: number;
  height?: number;
  bitrate?: number;
}

/** Input for transcode Lambda functions */
export interface TranscodeInput extends WorkflowInput {
  mediaInfo: MediaInfo;
  outputBucket: string;
}

/** Output from transcode Lambda functions */
export interface TranscodeOutput {
  jobId: string;
  status: string;
  outputUri: string;
}

/** Input for the workflow completion Lambda */
export interface WorkflowCompletionInput extends WorkflowInput {
  mediaInfo: MediaInfo;
  transcodeResult: TranscodeOutput;
}

/** Supported video file extensions */
export const VIDEO_FORMATS: ReadonlyArray<string> = Object.freeze([
  'mp4', 'avi', 'mov', 'mkv', 'wmv', 'flv', 'webm',
]);

/** Supported audio file extensions */
export const AUDIO_FORMATS: ReadonlyArray<string> = Object.freeze([
  'mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg',
]);
