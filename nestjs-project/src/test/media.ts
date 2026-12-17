import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Generates a small H.264/AAC MP4 test clip with ffmpeg (lavfi sources). */
export async function generateTestClip(
  seconds = 3,
  size = '320x240',
): Promise<Buffer> {
  const path = join(tmpdir(), `streamtube-clip-${randomUUID()}.mp4`);
  try {
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${seconds}:size=${size}:rate=25`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${seconds}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      '-movflags',
      '+faststart',
      '-y',
      path,
    ]);
    return await readFile(path);
  } finally {
    await rm(path, { force: true });
  }
}
