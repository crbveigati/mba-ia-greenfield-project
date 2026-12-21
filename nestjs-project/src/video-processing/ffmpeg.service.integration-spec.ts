import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { STORAGE_URL_AUDIENCE } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { generateTestClip } from '../test/media';
import { FfmpegService } from './ffmpeg.service';
import { InvalidMediaError } from './invalid-media.error';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

describe('FfmpegService (integration: real ffmpeg + MinIO)', () => {
  let module: TestingModule;
  let ffmpeg: FfmpegService;
  let storage: StorageService;
  const keys: string[] = [];

  async function storeAndSign(body: Buffer): Promise<string> {
    const key = `test/${randomUUID()}/original`;
    keys.push(key);
    await storage.putObject(key, body, 'video/mp4');
    return storage.presignGetObject(key, {
      ttlSeconds: 300,
      audience: STORAGE_URL_AUDIENCE.INTERNAL,
    });
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videoConfig],
        }),
        StorageModule,
      ],
      providers: [FfmpegService],
    }).compile();
    await module.init();
    ffmpeg = module.get(FfmpegService);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    for (const key of keys) await storage.deleteObject(key);
    await module.close();
  });

  it('should probe a clip over a presigned URL and extract a JPEG frame', async () => {
    const url = await storeAndSign(await generateTestClip(3, '320x240'));

    const probe = await ffmpeg.probe(url);
    const frame = await ffmpeg.extractThumbnail(url, 0.3);

    expect(probe.durationSeconds).toBeCloseTo(3, 0);
    expect(probe.metadata).toMatchObject({
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    expect(frame.subarray(0, 3).equals(JPEG_MAGIC)).toBe(true);
  }, 30_000);

  it('should raise InvalidMediaError for a file that is not a video', async () => {
    const url = await storeAndSign(Buffer.from('definitely not a video'));

    const error = await ffmpeg.probe(url).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InvalidMediaError);
    expect((error as Error).message).toContain('<source>');
    expect((error as Error).message).not.toContain('X-Amz-Signature');
  });
});
