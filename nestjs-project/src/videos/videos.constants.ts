/** 10 GiB — upper bound of a single upload (phase-03-videos/TD-02). */
export const VIDEO_MAX_FILE_SIZE_BYTES = 10 * 1024 ** 3;

export const ALLOWED_VIDEO_CONTENT_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/x-msvideo',
  'video/mpeg',
] as const;

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export interface ProcessVideoJobData {
  videoId: string;
}

export const VIDEO_SLUG_LENGTH = 11;
export const VIDEO_TITLE_MAX_LENGTH = 100;
export const VIDEO_SLUG_MAX_RETRIES = 5;

/** S3 multipart limit on the number of parts per upload. */
export const S3_MAX_UPLOAD_PARTS = 10_000;

export const videoOriginalKey = (videoId: string): string =>
  `videos/${videoId}/original`;

export const videoThumbnailKey = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;
