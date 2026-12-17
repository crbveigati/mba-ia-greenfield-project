import { generateVideoSlug } from './slug.util';
import { VIDEO_SLUG_LENGTH } from './videos.constants';

describe('generateVideoSlug', () => {
  it('should return an 11-character base64url string', () => {
    const slug = generateVideoSlug();

    expect(slug).toHaveLength(VIDEO_SLUG_LENGTH);
    expect(slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('should return distinct values across calls', () => {
    const slugs = new Set(Array.from({ length: 1000 }, generateVideoSlug));

    expect(slugs.size).toBe(1000);
  });
});
