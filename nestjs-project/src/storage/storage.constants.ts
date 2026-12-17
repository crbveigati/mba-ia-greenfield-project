export const S3_CLIENT = Symbol('S3_CLIENT');
export const S3_PRESIGN_CLIENT = Symbol('S3_PRESIGN_CLIENT');

export const STORAGE_URL_AUDIENCE = {
  PUBLIC: 'public',
  INTERNAL: 'internal',
} as const;

export type StorageUrlAudience =
  (typeof STORAGE_URL_AUDIENCE)[keyof typeof STORAGE_URL_AUDIENCE];
