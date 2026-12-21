import * as argon2 from 'argon2';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateTestClip } from '../src/test/media';
import { User } from '../src/users/entities/user.entity';
import { UsersService } from '../src/users/users.service';
import { VideoProcessingModule } from '../src/video-processing/video-processing.module';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  VIDEO_MAX_FILE_SIZE_BYTES,
  VIDEO_PROCESSING_QUEUE,
} from '../src/videos/videos.constants';

interface InitiateBody {
  video: { id: string; slug: string; status: string };
  upload: {
    uploadId: string;
    partSize: number;
    partCount: number;
    parts: { partNumber: number; url: string }[];
  };
}

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let counter = 0;

  beforeAll(async () => {
    // The API and the video-processing consumer run in-process, against the
    // test queue prefix and test bucket (src/test/setup-env.ts).
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule, VideoProcessingModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  const http = () => request(app.getHttpServer());

  async function loginNewUser(): Promise<string> {
    const email = `videos_e2e_${++counter}@example.com`;
    const password = 'password123';
    const user = await app
      .get(UsersService)
      .createUserWithChannel(email, await argon2.hash(password));
    await dataSource
      .getRepository(User)
      .update({ id: user.id }, { is_confirmed: true });
    const res = await http()
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (res.body as { access_token: string }).access_token;
  }

  async function initiate(
    token: string,
    body: Record<string, unknown>,
  ): Promise<InitiateBody> {
    const res = await http()
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(201);
    return res.body as InitiateBody;
  }

  async function putPart(url: string, body: Buffer): Promise<string> {
    const res = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(res.status).toBe(200);
    return res.headers.get('etag') ?? '';
  }

  async function waitForStatus(
    token: string,
    id: string,
    timeoutMs = 25_000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const res = await http()
        .get(`/videos/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const body = res.body as Record<string, unknown>;
      if (
        body.status === VideoStatus.READY ||
        body.status === VideoStatus.FAILED
      ) {
        return body;
      }
      if (Date.now() > deadline)
        throw new Error(`still ${String(body.status)}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  describe('POST /videos', () => {
    it('should return 401 without a token', async () => {
      await http()
        .post('/videos')
        .send({ fileName: 'a.mp4', fileSize: 1, contentType: 'video/mp4' })
        .expect(401);
    });

    it('should pre-register a 10 GiB draft with 103 presigned parts', async () => {
      const token = await loginNewUser();

      const body = await initiate(token, {
        fileName: 'aula longa.mp4',
        fileSize: VIDEO_MAX_FILE_SIZE_BYTES,
        contentType: 'video/mp4',
      });

      expect(body.video).toMatchObject({
        status: 'draft',
        title: 'aula longa',
        originalFileName: 'aula longa.mp4',
        fileSize: VIDEO_MAX_FILE_SIZE_BYTES,
        durationSeconds: null,
        watchUrl: `/watch/${body.video.slug}`,
      });
      expect(body.video.slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(body.upload.partSize).toBe(104857600);
      expect(body.upload.partCount).toBe(103);
      expect(body.upload.parts).toHaveLength(103);
      expect(body.upload.parts[0].url).toContain('X-Amz-Signature');

      await http()
        .delete(`/videos/${body.video.id}/upload`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);
    });

    it.each([
      ['a file over 10 GiB', { fileSize: VIDEO_MAX_FILE_SIZE_BYTES + 1 }],
      ['a non-video content type', { contentType: 'text/plain' }],
      ['an unknown field', { extra: true }],
      ['a zero size', { fileSize: 0 }],
    ])('should return 400 VALIDATION_ERROR for %s', async (_label, patch) => {
      const token = await loginNewUser();

      const res = await http()
        .post('/videos')
        .set('Authorization', `Bearer ${token}`)
        .send({
          fileName: 'a.mp4',
          fileSize: 10,
          contentType: 'video/mp4',
          ...patch,
        })
        .expect(400);

      expect(res.body.error).toBe('VALIDATION_ERROR');
    });
  });

  describe('upload completion and owner read', () => {
    it('should return 404 for another user and 400 for a non-UUID id', async () => {
      const owner = await loginNewUser();
      const other = await loginNewUser();
      const { video } = await initiate(owner, {
        fileName: 'a.mp4',
        fileSize: 5,
        contentType: 'video/mp4',
      });

      const res = await http()
        .get(`/videos/${video.id}`)
        .set('Authorization', `Bearer ${other}`)
        .expect(404);
      expect(res.body.error).toBe('VIDEO_NOT_FOUND');
      await http()
        .get('/videos/not-a-uuid')
        .set('Authorization', `Bearer ${owner}`)
        .expect(400);
      await http()
        .delete(`/videos/${video.id}/upload`)
        .set('Authorization', `Bearer ${other}`)
        .expect(404);
    });

    it('should return 422 VIDEO_UPLOAD_INVALID and mark failed when the size differs', async () => {
      const token = await loginNewUser();
      const { video, upload } = await initiate(token, {
        fileName: 'a.mp4',
        fileSize: 100,
        contentType: 'video/mp4',
      });
      const etag = await putPart(upload.parts[0].url, Buffer.from('short'));

      const res = await http()
        .post(`/videos/${video.id}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag }] })
        .expect(422);

      expect(res.body.error).toBe('VIDEO_UPLOAD_INVALID');
      const read = await http()
        .get(`/videos/${video.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(read.body.status).toBe('failed');
      await http()
        .delete(`/videos/${video.id}/upload`)
        .set('Authorization', `Bearer ${token}`)
        .expect(409);
    });

    it('should return 400 for an empty part list', async () => {
      const token = await loginNewUser();
      const { video } = await initiate(token, {
        fileName: 'a.mp4',
        fileSize: 5,
        contentType: 'video/mp4',
      });

      await http()
        .post(`/videos/${video.id}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [] })
        .expect(400);
    });
  });

  describe('full flow: upload → processing → ready → public playback', () => {
    it('should upload directly to storage, process and serve stream, download and thumbnail', async () => {
      const token = await loginNewUser();
      const clip = await generateTestClip(3, '320x240');
      const { video, upload } = await initiate(token, {
        fileName: 'minha aula.mp4',
        fileSize: clip.length,
        contentType: 'video/mp4',
      });
      expect(upload.partCount).toBe(1);

      // Draft is not publicly visible yet
      await http().get(`/watch/${video.slug}`).expect(404);

      const etag = await putPart(upload.parts[0].url, clip);
      const completed = await http()
        .post(`/videos/${video.id}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag }] })
        .expect(200);
      expect(['processing', 'ready']).toContain(completed.body.status);

      const again = await http()
        .post(`/videos/${video.id}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag }] })
        .expect(409);
      expect(again.body.error).toBe('VIDEO_UPLOAD_NOT_IN_PROGRESS');

      const ready = await waitForStatus(token, video.id);
      expect(ready.status).toBe('ready');
      expect(ready.durationSeconds as number).toBeCloseTo(3, 0);
      expect(ready.metadata).toMatchObject({ width: 320, height: 240 });

      const meta = await http().get(`/watch/${video.slug}`).expect(200);
      expect(meta.body).toMatchObject({
        slug: video.slug,
        title: 'minha aula',
        streamUrl: `/watch/${video.slug}/stream`,
        downloadUrl: `/watch/${video.slug}/download`,
        thumbnailUrl: `/watch/${video.slug}/thumbnail`,
      });

      const stream = await http()
        .get(`/watch/${video.slug}/stream`)
        .expect(302);
      const ranged = await fetch(stream.headers.location, {
        headers: { Range: 'bytes=0-1023' },
      });
      expect(ranged.status).toBe(206);
      expect((await ranged.arrayBuffer()).byteLength).toBe(1024);
      expect(ranged.headers.get('content-range')).toBe(
        `bytes 0-1023/${clip.length}`,
      );

      const download = await http()
        .get(`/watch/${video.slug}/download`)
        .expect(302);
      const file = await fetch(download.headers.location);
      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toContain(
        'attachment; filename="minha aula.mp4"',
      );
      expect(Buffer.from(await file.arrayBuffer()).equals(clip)).toBe(true);

      const thumbnail = await http()
        .get(`/watch/${video.slug}/thumbnail`)
        .expect(302);
      const jpeg = await fetch(thumbnail.headers.location);
      expect(jpeg.status).toBe(200);
      expect(jpeg.headers.get('content-type')).toBe('image/jpeg');
    }, 60_000);

    it('should mark a non-video upload as failed and keep it private', async () => {
      const token = await loginNewUser();
      const body = Buffer.from('this is not a video');
      const { video, upload } = await initiate(token, {
        fileName: 'fake.mp4',
        fileSize: body.length,
        contentType: 'video/mp4',
      });
      const etag = await putPart(upload.parts[0].url, body);
      await http()
        .post(`/videos/${video.id}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag }] })
        .expect(200);

      const failed = await waitForStatus(token, video.id);

      expect(failed.status).toBe('failed');
      expect(failed.failureReason).toEqual(expect.any(String));
      await http().get(`/watch/${video.slug}/stream`).expect(404);
    }, 30_000);
  });

  describe('GET /watch/:slug', () => {
    it('should return 404 VIDEO_NOT_FOUND for an unknown slug without auth', async () => {
      const res = await http().get('/watch/unknownSlug').expect(404);
      expect(res.body.error).toBe('VIDEO_NOT_FOUND');
      await http().get('/watch/unknownSlug/download').expect(404);
      await http().get('/watch/unknownSlug/thumbnail').expect(404);
    });

    it('should not be throttled (players re-request on seek)', async () => {
      for (let i = 0; i < 15; i++) {
        await http().get('/watch/unknownSlug/stream').expect(404);
      }
    });
  });
});
