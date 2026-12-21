import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  VideoUploadInvalidException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import { bullRootOptions } from '../config/bullmq.factory';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VIDEO_PROCESSING_QUEUE } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration: DB + MinIO + Redis)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let userId: string;
  let counter = 0;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig, videoConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        BullModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: bullRootOptions,
        }),
        VideosModule,
      ],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    service = module.get(VideosService);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    const user = await dataSource.getRepository(User).save({
      email: `video_svc_${++counter}@example.com`,
      password: 'hashed',
    });
    await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `videosvc${counter}`,
      user_id: user.id,
    });
    userId = user.id;
  });

  async function uploadSinglePart(
    url: string,
    body: Buffer,
  ): Promise<{ partNumber: number; etag: string }> {
    const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
    expect(res.status).toBe(200);
    return { partNumber: 1, etag: res.headers.get('etag') ?? '' };
  }

  it('should use the isolated test queue prefix', () => {
    expect(queue.opts.prefix).toBe('streamtube-test');
  });

  it('should persist a draft with storage key and upload id when initiating', async () => {
    const result = await service.initiateUpload(userId, {
      fileName: 'aula.mp4',
      fileSize: 11,
      contentType: 'video/mp4',
    });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.video.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.storage_key).toBe(`videos/${row.id}/original`);
    expect(row.upload_id).toBe(result.upload.uploadId);
    expect(row.slug).toHaveLength(11);
    expect(result.upload.parts).toHaveLength(1);

    await uploadSinglePart(
      result.upload.parts[0].url,
      Buffer.from('hello video'),
    );
    await service.abortUpload(userId, row.id);
  });

  it('should complete the upload, move to processing and enqueue one job', async () => {
    const body = Buffer.from('hello video');
    const { video, upload } = await service.initiateUpload(userId, {
      fileName: 'aula.mp4',
      fileSize: body.length,
      contentType: 'video/mp4',
    });
    const part = await uploadSinglePart(upload.parts[0].url, body);

    const completed = await service.completeUpload(userId, video.id, {
      parts: [part],
    });

    expect(completed.status).toBe(VideoStatus.PROCESSING);
    expect(completed.upload_id).toBeNull();
    expect(await storage.headObject(completed.storage_key)).toBe(body.length);
    const job = await queue.getJob(video.id);
    expect(job?.data).toEqual({ videoId: video.id });
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);

    await expect(
      service.completeUpload(userId, video.id, { parts: [part] }),
    ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);

    await storage.deleteObject(completed.storage_key);
  });

  it('should mark the video failed when the stored size differs from the declared size', async () => {
    const { video, upload } = await service.initiateUpload(userId, {
      fileName: 'aula.mp4',
      fileSize: 100,
      contentType: 'video/mp4',
    });
    const part = await uploadSinglePart(
      upload.parts[0].url,
      Buffer.from('short'),
    );

    await expect(
      service.completeUpload(userId, video.id, { parts: [part] }),
    ).rejects.toBeInstanceOf(VideoUploadInvalidException);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toContain('differs');
    expect(await storage.headObject(row.storage_key)).toBeNull();
    expect(await queue.getJob(video.id)).toBeUndefined();
  });

  it('should reject a wrong ETag with 422 and keep the draft', async () => {
    const { video, upload } = await service.initiateUpload(userId, {
      fileName: 'aula.mp4',
      fileSize: 5,
      contentType: 'video/mp4',
    });
    await uploadSinglePart(upload.parts[0].url, Buffer.from('12345'));

    await expect(
      service.completeUpload(userId, video.id, {
        parts: [{ partNumber: 1, etag: '"00000000000000000000000000000000"' }],
      }),
    ).rejects.toBeInstanceOf(VideoUploadInvalidException);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    await service.abortUpload(userId, video.id);
  });

  it('should abort a draft: removes the row and the multipart upload', async () => {
    const { video, upload } = await service.initiateUpload(userId, {
      fileName: 'aula.mp4',
      fileSize: 5,
      contentType: 'video/mp4',
    });
    const part = await uploadSinglePart(
      upload.parts[0].url,
      Buffer.from('12345'),
    );

    await service.abortUpload(userId, video.id);

    expect(
      await dataSource.getRepository(Video).findOneBy({ id: video.id }),
    ).toBeNull();
    await expect(
      storage.completeMultipartUpload(
        `videos/${video.id}/original`,
        upload.uploadId,
        [part],
      ),
    ).rejects.toThrow();
  });
});
