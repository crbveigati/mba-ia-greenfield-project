import { S3ServiceException } from '@aws-sdk/client-s3';
import { QueryFailedError } from 'typeorm';
import {
  ChannelNotFoundException,
  VideoNotFoundException,
  VideoUploadInvalidException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VIDEO_MAX_FILE_SIZE_BYTES } from './videos.constants';
import {
  computeUploadPlan,
  deriveTitle,
  VideosService,
} from './videos.service';

const MIB = 1024 * 1024;
const PART_SIZE = 100 * MIB;

const config = {
  uploadPartSizeBytes: PART_SIZE,
  uploadUrlTtlSeconds: 600,
  playbackUrlTtlSeconds: 60,
  processingAttempts: 3,
  processingBackoffMs: 5000,
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
};

function slugViolation(): QueryFailedError {
  const err = new QueryFailedError('INSERT', [], new Error('duplicate'));
  Object.assign(err, {
    code: '23505',
    detail: 'Key (slug)=(abc) already exists.',
  });
  return err;
}

function draftVideo(overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: 'video-1',
    channel_id: 'channel-1',
    title: 'aula',
    slug: 'Ab3_xY9-Qz1',
    status: VideoStatus.DRAFT,
    original_file_name: 'aula.mp4',
    content_type: 'video/mp4',
    file_size: 10,
    storage_key: 'videos/video-1/original',
    upload_id: 'upload-1',
    thumbnail_key: null,
    duration_seconds: null,
    metadata: null,
    failure_reason: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  });
}

describe('computeUploadPlan', () => {
  it('should split 10 GiB into 103 parts of 100 MiB', () => {
    expect(computeUploadPlan(VIDEO_MAX_FILE_SIZE_BYTES, PART_SIZE)).toEqual({
      partSize: PART_SIZE,
      partCount: 103,
    });
  });

  it('should use a single part for small files', () => {
    expect(computeUploadPlan(1, PART_SIZE)).toEqual({
      partSize: PART_SIZE,
      partCount: 1,
    });
  });

  it('should grow the part size so the count never exceeds 10,000', () => {
    const plan = computeUploadPlan(VIDEO_MAX_FILE_SIZE_BYTES, 5 * MIB);

    expect(plan.partCount).toBeLessThanOrEqual(10_000);
    expect(plan.partSize * plan.partCount).toBeGreaterThanOrEqual(
      VIDEO_MAX_FILE_SIZE_BYTES,
    );
  });
});

describe('deriveTitle', () => {
  it('should drop the extension', () => {
    expect(deriveTitle('aula 01.final.mp4')).toBe('aula 01.final');
  });

  it('should keep names without extension', () => {
    expect(deriveTitle('aula')).toBe('aula');
  });

  it('should truncate to 100 characters', () => {
    expect(deriveTitle(`${'a'.repeat(150)}.mp4`)).toHaveLength(100);
  });
});

describe('VideosService', () => {
  let manager: {
    query: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  let repository: {
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let channelsService: { findByUserId: jest.Mock };
  let storage: {
    createMultipartUpload: jest.Mock;
    presignUploadParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    headObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let queue: { add: jest.Mock };
  let service: VideosService;

  beforeEach(() => {
    manager = {
      query: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((v: Video) => Promise.resolve(v)),
      create: jest.fn((_e: unknown, data: Partial<Video>) =>
        Object.assign(new Video(), data),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    repository = {
      findOne: jest.fn(),
      findOneBy: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
      getRepository: jest.fn(() => repository),
    };
    channelsService = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-1' }),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadParts: jest.fn((_k, _u, count: number) =>
        Promise.resolve(
          Array.from({ length: count }, (_, i) => ({
            partNumber: i + 1,
            url: `http://minio/part${i + 1}`,
          })),
        ),
      ),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    queue = { add: jest.fn().mockResolvedValue({ id: 'video-1' }) };
    service = new VideosService(
      dataSource as never,
      channelsService as never,
      storage as never,
      queue as never,
      config,
    );
  });

  describe('initiateUpload', () => {
    const dto = {
      fileName: 'aula.mp4',
      fileSize: 250 * MIB,
      contentType: 'video/mp4',
    };

    it('should throw ChannelNotFoundException when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(
        service.initiateUpload('user-1', dto),
      ).rejects.toBeInstanceOf(ChannelNotFoundException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should create a draft with derived title and return presigned parts', async () => {
      const result = await service.initiateUpload('user-1', dto);

      expect(result.video.status).toBe(VideoStatus.DRAFT);
      expect(result.video.title).toBe('aula');
      expect(result.video.slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(result.upload.partCount).toBe(3);
      expect(result.upload.parts).toHaveLength(3);
      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        `videos/${result.video.id}/original`,
        'video/mp4',
      );
    });

    it('should retry with a new slug inside a savepoint on slug collision', async () => {
      manager.save
        .mockRejectedValueOnce(slugViolation())
        .mockImplementation((v: Video) => Promise.resolve(v));

      await service.initiateUpload('user-1', dto);

      expect(manager.save).toHaveBeenCalledTimes(2);
      const firstSlug = (manager.save.mock.calls[0][0] as Video).slug;
      const secondSlug = (manager.save.mock.calls[1][0] as Video).slug;
      expect(firstSlug).not.toBe(secondSlug);
      expect(manager.query).toHaveBeenCalledWith(
        'ROLLBACK TO SAVEPOINT video_slug_attempt',
      );
    });

    it('should propagate non-slug database errors', async () => {
      manager.save.mockRejectedValue(new Error('boom'));

      await expect(service.initiateUpload('user-1', dto)).rejects.toThrow(
        'boom',
      );
    });
  });

  describe('completeUpload', () => {
    const dto = { parts: [{ partNumber: 1, etag: '"e1"' }] };

    it('should throw VideoNotFoundException for a video of another user', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.completeUpload('user-2', 'video-1', dto),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should throw 409 when the video is not a draft', async () => {
      repository.findOne.mockResolvedValue(
        draftVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.completeUpload('user-1', 'video-1', dto),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });

    it('should map storage rejection of the part list to 422 and keep the draft', async () => {
      repository.findOne.mockResolvedValue(draftVideo());
      storage.headObject.mockResolvedValue(null);
      storage.completeMultipartUpload.mockRejectedValue(
        new S3ServiceException({
          name: 'InvalidPart',
          $fault: 'client',
          $metadata: { httpStatusCode: 400 },
        }),
      );

      await expect(
        service.completeUpload('user-1', 'video-1', dto),
      ).rejects.toBeInstanceOf(VideoUploadInvalidException);
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should delete the object and mark failed when the stored size differs', async () => {
      repository.findOne.mockResolvedValue(draftVideo({ file_size: 10 }));
      storage.headObject.mockResolvedValueOnce(null).mockResolvedValueOnce(7);

      await expect(
        service.completeUpload('user-1', 'video-1', dto),
      ).rejects.toBeInstanceOf(VideoUploadInvalidException);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos/video-1/original',
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-1', status: VideoStatus.DRAFT },
        expect.objectContaining({ status: VideoStatus.FAILED }),
      );
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should move to processing and enqueue with jobId = videoId', async () => {
      repository.findOne.mockResolvedValue(draftVideo());
      storage.headObject.mockResolvedValueOnce(null).mockResolvedValueOnce(10);

      await service.completeUpload('user-1', 'video-1', dto);

      expect(manager.update).toHaveBeenCalledWith(
        Video,
        { id: 'video-1', status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(queue.add).toHaveBeenCalledWith(
        'process-video',
        { videoId: 'video-1' },
        expect.objectContaining({
          jobId: 'video-1',
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
        }),
      );
    });

    it('should skip multipart completion when the object already exists', async () => {
      repository.findOne.mockResolvedValue(draftVideo());
      storage.headObject.mockResolvedValue(10);

      await service.completeUpload('user-1', 'video-1', dto);

      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalled();
    });
  });

  describe('abortUpload', () => {
    it('should reject when the video is not a draft', async () => {
      repository.findOne.mockResolvedValue(
        draftVideo({ status: VideoStatus.READY }),
      );

      await expect(
        service.abortUpload('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });

    it('should abort the multipart upload and delete the row', async () => {
      repository.findOne.mockResolvedValue(draftVideo());

      await service.abortUpload('user-1', 'video-1');

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
      );
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
    });
  });

  describe('worker status transitions', () => {
    it('should only mark ready from processing', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      const updated = await service.markReady('video-1', {
        durationSeconds: 3,
        metadata: {
          width: 1,
          height: 1,
          videoCodec: null,
          audioCodec: null,
          formatName: null,
          bitRate: null,
        },
        thumbnailKey: 'videos/video-1/thumbnail.jpg',
      });

      expect(updated).toBe(false);
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-1', status: VideoStatus.PROCESSING },
        expect.objectContaining({ status: VideoStatus.READY }),
      );
    });
  });

  describe('getPlaybackUrl', () => {
    it('should throw VideoNotFoundException for a slug that is not ready', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(
        service.getPlaybackUrl('Ab3_xY9-Qz1', 'stream'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});
