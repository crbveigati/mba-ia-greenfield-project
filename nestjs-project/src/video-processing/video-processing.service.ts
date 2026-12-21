import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';
import { STORAGE_URL_AUDIENCE } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { VideoStatus } from '../videos/video-status.enum';
import { videoThumbnailKey } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { FfmpegService } from './ffmpeg.service';
import { thumbnailTimestamp } from './media-metadata.util';

/** Signed internal URL lifetime while ffprobe/ffmpeg read the original. */
const INTERNAL_READ_TTL_SECONDS = 6 * 60 * 60;

export type ProcessOutcome = 'ready' | 'skipped';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  /**
   * Idempotent: a redelivered job for a video that already left
   * `processing` is skipped (at-least-once delivery — TD-08).
   */
  async process(videoId: string): Promise<ProcessOutcome> {
    const video = await this.videosService.findById(videoId);
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: status ${video?.status ?? 'missing'}`,
      );
      return 'skipped';
    }

    const sourceUrl = await this.storage.presignGetObject(video.storage_key, {
      ttlSeconds: INTERNAL_READ_TTL_SECONDS,
      audience: STORAGE_URL_AUDIENCE.INTERNAL,
    });

    const probe = await this.ffmpeg.probe(sourceUrl);
    const thumbnail = await this.ffmpeg.extractThumbnail(
      sourceUrl,
      thumbnailTimestamp(probe.durationSeconds),
    );
    const thumbnailKey = videoThumbnailKey(video.id);
    await this.storage.putObject(thumbnailKey, thumbnail, 'image/jpeg');

    const updated = await this.videosService.markReady(video.id, {
      durationSeconds: probe.durationSeconds,
      metadata: probe.metadata,
      thumbnailKey,
    });
    if (!updated) {
      this.logger.warn(`Video ${video.id} left processing before completion`);
      return 'skipped';
    }
    this.logger.log(
      `Video ${video.id} ready (${probe.durationSeconds.toFixed(1)}s)`,
    );
    return 'ready';
  }
}
