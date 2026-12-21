import { randomBytes } from 'node:crypto';

/** 64 random bits encoded as 11 URL-safe characters (phase-03-videos/TD-06). */
export function generateVideoSlug(): string {
  return randomBytes(8).toString('base64url');
}
