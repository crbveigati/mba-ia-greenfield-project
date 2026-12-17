import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { spawn } from 'node:child_process';
import videoConfig from '../config/video.config';
import { InvalidMediaError } from './invalid-media.error';
import { parseProbeOutput, ProbeResult } from './media-metadata.util';

const PROCESS_TIMEOUT_MS = 10 * 60 * 1000;
const INVALID_MEDIA_PATTERN =
  /invalid data found|moov atom not found|could not find codec|no such file|end of file|does not contain any stream|output file is empty|nothing was encoded/i;

interface RunResult {
  stdout: Buffer;
  stderr: string;
  code: number | null;
}

/**
 * Thin wrapper over the ffprobe/ffmpeg binaries (phase-03-videos/TD-05).
 * Arguments are passed as an array (no shell); the input is a presigned
 * HTTP URL, so the worker never stores the whole file on disk.
 */
@Injectable()
export class FfmpegService {
  constructor(
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async probe(inputUrl: string): Promise<ProbeResult> {
    const result = await this.run(this.config.ffprobePath, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputUrl,
    ]);
    this.assertSuccess('ffprobe', result);
    return parseProbeOutput(result.stdout.toString('utf8'));
  }

  /** Extracts one JPEG frame (max 1280px wide) at `atSeconds`. */
  async extractThumbnail(inputUrl: string, atSeconds: number): Promise<Buffer> {
    const result = await this.run(this.config.ffmpegPath, [
      '-v',
      'error',
      '-ss',
      atSeconds.toFixed(3),
      '-i',
      inputUrl,
      '-frames:v',
      '1',
      '-vf',
      "scale='min(1280,iw)':-2",
      '-f',
      'image2',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    this.assertSuccess('ffmpeg', result);
    if (result.stdout.length === 0) {
      throw new InvalidMediaError('ffmpeg produced no thumbnail frame');
    }
    return result.stdout;
  }

  private assertSuccess(tool: string, result: RunResult): void {
    if (result.code === 0) return;
    // Never leak the presigned source URL (it carries a signature).
    const detail = result.stderr
      .replace(/https?:\/\/\S+/g, '<source>')
      .trim()
      .split('\n')
      .slice(-3)
      .join(' | ');
    if (INVALID_MEDIA_PATTERN.test(result.stderr)) {
      throw new InvalidMediaError(`${tool}: ${detail}`);
    }
    throw new Error(`${tool} exited with code ${result.code}: ${detail}`);
  }

  private run(command: string, args: string[]): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), PROCESS_TIMEOUT_MS);

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ stdout: Buffer.concat(stdout), stderr, code });
      });
    });
  }
}
