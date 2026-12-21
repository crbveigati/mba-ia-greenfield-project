import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  VideoNotFoundException,
  VideoUploadInvalidException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { STORAGE_URL_AUDIENCE } from '../storage/storage.constants';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { Video, VideoMetadata } from './entities/video.entity';
import { generateVideoSlug } from './slug.util';
import { VideoStatus } from './video-status.enum';
import { toVideoResponse } from './video.mapper';
import {
  PROCESS_VIDEO_JOB,
  ProcessVideoJobData,
  S3_MAX_UPLOAD_PARTS,
  VIDEO_PROCESSING_QUEUE,
  VIDEO_SLUG_MAX_RETRIES,
  VIDEO_TITLE_MAX_LENGTH,
  videoOriginalKey,
  videoThumbnailKey,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const SLUG_SAVEPOINT = 'video_slug_attempt';

export interface UploadPlan {
  partSize: number;
  partCount: number;
}

export type PlaybackKind = 'stream' | 'download' | 'thumbnail';

export interface ProcessingResult {
  durationSeconds: number;
  metadata: VideoMetadata;
  thumbnailKey: string;
}

/** Part size grows only if the configured one would exceed the S3 part limit. */
export function computeUploadPlan(
  fileSize: number,
  configuredPartSize: number,
): UploadPlan {
  const partSize = Math.max(
    configuredPartSize,
    Math.ceil(fileSize / S3_MAX_UPLOAD_PARTS),
  );
  return { partSize, partCount: Math.max(1, Math.ceil(fileSize / partSize)) };
}

/** File name without its extension, trimmed to the title column length. */
export function deriveTitle(fileName: string): string {
  const base = fileName
    .trim()
    .replace(/\.[^./\\]+$/, '')
    .trim();
  return (base || fileName.trim() || 'video').slice(0, VIDEO_TITLE_MAX_LENGTH);
}

function isSlugUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const e = err as QueryFailedError & { code?: unknown; detail?: unknown };
  return (
    e.code === PG_UNIQUE_VIOLATION &&
    typeof e.detail === 'string' &&
    e.detail.includes('slug')
  );
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async initiateUpload(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<InitiateUploadResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const plan = computeUploadPlan(
      dto.fileSize,
      this.config.uploadPartSizeBytes,
    );
    const id = randomUUID();
    const storageKey = videoOriginalKey(id);

    const video = await this.dataSource.transaction(async (manager) => {
      const draft = await this.insertDraftWithUniqueSlug(manager, {
        id,
        channel_id: channel.id,
        title: deriveTitle(dto.fileName),
        status: VideoStatus.DRAFT,
        original_file_name: dto.fileName,
        content_type: dto.contentType,
        file_size: dto.fileSize,
        storage_key: storageKey,
      });
      // A storage failure here rolls the draft back.
      draft.upload_id = await this.storage.createMultipartUpload(
        storageKey,
        dto.contentType,
      );
      await manager.update(Video, { id }, { upload_id: draft.upload_id });
      return draft;
    });

    const ttl = this.config.uploadUrlTtlSeconds;
    const parts = await this.storage.presignUploadParts(
      storageKey,
      video.upload_id!,
      plan.partCount,
      ttl,
    );

    return {
      video: toVideoResponse(video),
      upload: {
        uploadId: video.upload_id!,
        partSize: plan.partSize,
        partCount: plan.partCount,
        expiresAt: new Date(Date.now() + ttl * 1000),
        parts,
      },
    };
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<Video> {
    const video = await this.findOwned(userId, videoId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoUploadNotInProgressException();
    }

    // Retry-safe: a previous call may have completed the upload already.
    if ((await this.storage.headObject(video.storage_key)) === null) {
      try {
        await this.storage.completeMultipartUpload(
          video.storage_key,
          video.upload_id ?? '',
          dto.parts,
        );
      } catch (err) {
        if (err instanceof S3ServiceException) {
          this.logger.warn(
            `Multipart completion rejected for video ${video.id}: ${err.name}`,
          );
          throw new VideoUploadInvalidException();
        }
        throw err;
      }
    }

    const storedSize = await this.storage.headObject(video.storage_key);
    if (storedSize !== video.file_size) {
      if (storedSize !== null) {
        await this.storage.deleteObject(video.storage_key);
      }
      await this.markFailed(
        video.id,
        `Stored size ${storedSize ?? 0} differs from declared size ${video.file_size}`,
        VideoStatus.DRAFT,
      );
      throw new VideoUploadInvalidException();
    }

    await this.dataSource.transaction(async (manager) => {
      const result = await manager.update(
        Video,
        { id: video.id, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      if (!result.affected) throw new VideoUploadNotInProgressException();
      // If enqueueing fails the status change rolls back (stays draft).
      await this.processingQueue.add(
        PROCESS_VIDEO_JOB,
        { videoId: video.id },
        {
          jobId: video.id,
          attempts: this.config.processingAttempts,
          backoff: {
            type: 'exponential',
            delay: this.config.processingBackoffMs,
          },
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
    });

    return this.findOwned(userId, videoId);
  }

  async abortUpload(userId: string, videoId: string): Promise<void> {
    const video = await this.findOwned(userId, videoId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoUploadNotInProgressException();
    }

    if (video.upload_id) {
      try {
        await this.storage.abortMultipartUpload(
          video.storage_key,
          video.upload_id,
        );
      } catch (err) {
        // Already completed/aborted uploads are fine to ignore here.
        if (!(err instanceof S3ServiceException)) throw err;
      }
    }
    await this.storage.deleteObject(video.storage_key);
    await this.dataSource.getRepository(Video).delete({ id: video.id });
  }

  async findOwned(userId: string, videoId: string): Promise<Video> {
    const video = await this.dataSource.getRepository(Video).findOne({
      where: { id: videoId, channel: { user_id: userId } },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  findById(videoId: string): Promise<Video | null> {
    return this.dataSource.getRepository(Video).findOneBy({ id: videoId });
  }

  async findReadyBySlug(slug: string): Promise<Video> {
    const video = await this.dataSource
      .getRepository(Video)
      .findOneBy({ slug, status: VideoStatus.READY });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /** Presigned public URL for a ready video's original or thumbnail. */
  async getPlaybackUrl(slug: string, kind: PlaybackKind): Promise<string> {
    const video = await this.findReadyBySlug(slug);
    const ttlSeconds = this.config.playbackUrlTtlSeconds;
    const audience = STORAGE_URL_AUDIENCE.PUBLIC;

    if (kind === 'thumbnail') {
      if (!video.thumbnail_key) throw new VideoNotFoundException();
      return this.storage.presignGetObject(video.thumbnail_key, {
        ttlSeconds,
        audience,
      });
    }
    return this.storage.presignGetObject(video.storage_key, {
      ttlSeconds,
      audience,
      ...(kind === 'download' && {
        downloadFileName: video.original_file_name,
      }),
    });
  }

  /** Worker: processing → ready. Returns false if the video left processing. */
  async markReady(videoId: string, result: ProcessingResult): Promise<boolean> {
    const update = await this.dataSource.getRepository(Video).update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: result.durationSeconds,
        metadata: result.metadata,
        thumbnail_key: result.thumbnailKey,
        failure_reason: null,
        processed_at: new Date(),
      },
    );
    return (update.affected ?? 0) > 0;
  }

  /** Moves a video in `from` status to failed with a reason. */
  async markFailed(
    videoId: string,
    reason: string,
    from: VideoStatus = VideoStatus.PROCESSING,
  ): Promise<boolean> {
    const update = await this.dataSource.getRepository(Video).update(
      { id: videoId, status: from },
      {
        status: VideoStatus.FAILED,
        failure_reason: reason.slice(0, 2000),
        upload_id: null,
      },
    );
    return (update.affected ?? 0) > 0;
  }

  thumbnailKeyFor(videoId: string): string {
    return videoThumbnailKey(videoId);
  }

  private async insertDraftWithUniqueSlug(
    manager: EntityManager,
    data: Partial<Video>,
  ): Promise<Video> {
    for (let attempt = 0; attempt <= VIDEO_SLUG_MAX_RETRIES; attempt++) {
      await manager.query(`SAVEPOINT ${SLUG_SAVEPOINT}`);
      try {
        const video = await manager.save(
          manager.create(Video, { ...data, slug: generateVideoSlug() }),
        );
        await manager.query(`RELEASE SAVEPOINT ${SLUG_SAVEPOINT}`);
        return video;
      } catch (err) {
        await manager.query(`ROLLBACK TO SAVEPOINT ${SLUG_SAVEPOINT}`);
        if (!isSlugUniqueViolation(err)) throw err;
        this.logger.warn(`Slug collision on attempt ${attempt + 1}, retrying`);
      }
    }
    throw new Error('Could not generate a unique video slug');
  }
}
