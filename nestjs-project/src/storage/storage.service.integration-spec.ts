import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import { STORAGE_URL_AUDIENCE } from './storage.constants';

const MIB = 1024 * 1024;

describe('StorageService (integration, real MinIO)', () => {
  let module: TestingModule;
  let storage: StorageService;
  const createdKeys: string[] = [];

  const newKey = () => {
    const key = `test/${randomUUID()}/original`;
    createdKeys.push(key);
    return key;
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await module.init();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await storage.deleteObject(key);
    }
    await module.close();
  });

  it('should use the isolated test bucket', () => {
    expect(storage.bucket).toBe('streamtube-videos-test');
  });

  it('should ensure the bucket idempotently', async () => {
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
  });

  it('should complete a multipart upload sent through presigned part URLs', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const parts = await storage.presignUploadParts(key, uploadId, 2, 600);
    expect(parts.map((p) => p.partNumber)).toEqual([1, 2]);

    const bodies = [Buffer.alloc(5 * MIB, 1), Buffer.from('tail-of-file')];
    const completed: { partNumber: number; etag: string }[] = [];
    for (const [i, part] of parts.entries()) {
      const res = await fetch(part.url, { method: 'PUT', body: bodies[i] });
      expect(res.status).toBe(200);
      completed.push({
        partNumber: part.partNumber,
        etag: res.headers.get('etag') ?? '',
      });
    }

    await storage.completeMultipartUpload(key, uploadId, completed.reverse());

    expect(await storage.headObject(key)).toBe(5 * MIB + 12);
  });

  it('should abort a multipart upload so its parts can no longer be completed', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [part] = await storage.presignUploadParts(key, uploadId, 1, 600);
    const res = await fetch(part.url, { method: 'PUT', body: 'x' });

    await storage.abortMultipartUpload(key, uploadId);

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: res.headers.get('etag') ?? '' },
      ]),
    ).rejects.toThrow();
    expect(await storage.headObject(key)).toBeNull();
  });

  it('should put, head and delete an object', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('hello'), 'text/plain');
    expect(await storage.headObject(key)).toBe(5);

    await storage.deleteObject(key);
    expect(await storage.headObject(key)).toBeNull();
  });

  it('should return null when heading a missing object', async () => {
    expect(await storage.headObject(`test/${randomUUID()}/missing`)).toBeNull();
  });

  it('should presign a GET that honours Range with 206', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('0123456789'), 'video/mp4');
    const url = await storage.presignGetObject(key, {
      ttlSeconds: 60,
      audience: STORAGE_URL_AUDIENCE.PUBLIC,
    });

    const res = await fetch(url, { headers: { Range: 'bytes=2-5' } });

    expect(res.status).toBe(206);
    expect(await res.text()).toBe('2345');
    expect(res.headers.get('content-range')).toBe('bytes 2-5/10');
  });

  it('should presign a download with an attachment Content-Disposition', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('abc'), 'video/mp4');
    const url = await storage.presignGetObject(key, {
      ttlSeconds: 60,
      audience: STORAGE_URL_AUDIENCE.INTERNAL,
      downloadFileName: 'aula final.mp4',
    });

    const res = await fetch(url);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(
      'attachment; filename="aula final.mp4"',
    );
  });
});
