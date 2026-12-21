import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { InvalidMediaError } from './invalid-media.error';
import {
  ProcessOutcome,
  VideoProcessingService,
} from './video-processing.service';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly processing: VideoProcessingService,
    private readonly videosService: VideosService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<ProcessOutcome> {
    try {
      return await this.processing.process(job.data.videoId);
    } catch (err) {
      // Invalid media fails immediately; anything else is retried with backoff.
      if (err instanceof InvalidMediaError) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const finalAttempt =
      error instanceof UnrecoverableError ||
      error.name === 'UnrecoverableError' ||
      job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!finalAttempt) {
      this.logger.warn(
        `Video ${job.data.videoId} attempt ${job.attemptsMade} failed: ${error.message}`,
      );
      return;
    }
    try {
      await this.videosService.markFailed(job.data.videoId, error.message);
      this.logger.error(`Video ${job.data.videoId} failed: ${error.message}`);
    } catch (err) {
      // Background context: log instead of crashing the worker.
      this.logger.error(
        `Could not mark video ${job.data.videoId} as failed`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
