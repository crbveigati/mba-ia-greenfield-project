import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { bullRootOptions } from '../config/bullmq.factory';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { generateTestClip } from '../test/media';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  videoOriginalKey,
} from '../videos/videos.constants';
import { VideoProcessingModule } from './video-processing.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessor (integration: Redis + MinIO + DB + ffmpeg)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let channelId: string;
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
        VideoProcessingModule,
      ],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `processor_${++counter}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `processor${counter}`,
      user_id: user.id,
    });
    channelId = channel.id;
  });

  async function processingVideoWith(body: Buffer): Promise<Video> {
    const id = randomUUID();
    await storage.putObject(videoOriginalKey(id), body, 'video/mp4');
    return dataSource.getRepository(Video).save({
      id,
      channel_id: channelId,
      title: 'clip',
      slug: id.replace(/-/g, '').slice(0, 11),
      status: VideoStatus.PROCESSING,
      original_file_name: 'clip.mp4',
      content_type: 'video/mp4',
      file_size: body.length,
      storage_key: videoOriginalKey(id),
    });
  }

  async function waitForStatus(
    id: string,
    statuses: VideoStatus[],
    timeoutMs = 20_000,
  ): Promise<Video> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id });
      if (statuses.includes(video.status)) return video;
      if (Date.now() > deadline) {
        throw new Error(`Video ${id} still ${video.status}`);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  it('should turn an enqueued clip into a ready video with metadata and thumbnail', async () => {
    const video = await processingVideoWith(await generateTestClip(3));

    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { jobId: video.id, attempts: 3 },
    );
    const done = await waitForStatus(video.id, [
      VideoStatus.READY,
      VideoStatus.FAILED,
    ]);

    expect(done.status).toBe(VideoStatus.READY);
    expect(done.duration_seconds).toBeCloseTo(3, 0);
    expect(done.metadata).toMatchObject({ width: 320, height: 240 });
    expect(done.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    expect(done.processed_at).toBeInstanceOf(Date);
    expect(await storage.headObject(done.thumbnail_key!)).toBeGreaterThan(0);

    await storage.deleteObject(done.thumbnail_key!);
    await storage.deleteObject(done.storage_key);
  }, 30_000);

  it('should mark a non-video file as failed without retries', async () => {
    const video = await processingVideoWith(Buffer.from('not a video at all'));

    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      {
        jobId: video.id,
        attempts: 3,
        backoff: { type: 'fixed', delay: 10_000 },
      },
    );
    const done = await waitForStatus(video.id, [
      VideoStatus.READY,
      VideoStatus.FAILED,
    ]);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.failure_reason).toMatch(/ffprobe/i);
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(1);

    await storage.deleteObject(done.storage_key);
  }, 30_000);
});
