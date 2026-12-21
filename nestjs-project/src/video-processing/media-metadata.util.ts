import type { VideoMetadata } from '../videos/entities/video.entity';
import { InvalidMediaError } from './invalid-media.error';

export interface ProbeResult {
  durationSeconds: number;
  metadata: VideoMetadata;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

/** Fraction of the duration where the thumbnail frame is taken. */
export const THUMBNAIL_POSITION = 0.1;

function toNumber(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Parses `ffprobe -print_format json -show_format -show_streams` output. */
export function parseProbeOutput(raw: string): ProbeResult {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(raw) as FfprobeOutput;
  } catch {
    throw new InvalidMediaError('ffprobe returned unreadable output');
  }

  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  if (!video) throw new InvalidMediaError('No video stream found');
  const audio = streams.find((s) => s.codec_type === 'audio');

  const duration =
    toNumber(parsed.format?.duration) ?? toNumber(video.duration);
  if (duration === null || duration <= 0) {
    throw new InvalidMediaError('Could not determine the video duration');
  }

  return {
    durationSeconds: duration,
    metadata: {
      width: video.width ?? null,
      height: video.height ?? null,
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      formatName: parsed.format?.format_name ?? null,
      bitRate: toNumber(parsed.format?.bit_rate),
    },
  };
}

export function thumbnailTimestamp(durationSeconds: number): number {
  return Math.max(0, durationSeconds * THUMBNAIL_POSITION);
}
