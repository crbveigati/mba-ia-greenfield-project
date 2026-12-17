import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `owner${counter}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      channel_id: channel.id,
      title: 'aula',
      slug: `slug${String(++counter).padStart(7, '0')}`,
      original_file_name: 'aula.mp4',
      content_type: 'video/mp4',
      file_size: 1024,
      storage_key: 'videos/x/original',
      ...overrides,
    });
  }

  it('should default status to draft and nullable processing fields to null', async () => {
    const saved = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.upload_id).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.duration_seconds).toBeNull();
    expect(found.metadata).toBeNull();
    expect(found.processed_at).toBeNull();
  });

  it('should enforce a unique slug', async () => {
    await videoRepository.save(buildVideo({ slug: 'dupSlug_001' }));

    await expect(
      videoRepository.save(buildVideo({ slug: 'dupSlug_001' })),
    ).rejects.toThrow();
  });

  it('should round-trip a 10 GiB file size as a number', async () => {
    const tenGiB = 10 * 1024 ** 3;
    const saved = await videoRepository.save(buildVideo({ file_size: tenGiB }));

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.file_size).toBe(tenGiB);
    expect(typeof found.file_size).toBe('number');
  });

  it('should store metadata as jsonb', async () => {
    const metadata = {
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: null,
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitRate: 123456,
    };
    const saved = await videoRepository.save(buildVideo({ metadata }));

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.metadata).toEqual(metadata);
  });

  it('should delete videos when their channel is deleted', async () => {
    const saved = await videoRepository.save(buildVideo());

    await dataSource.getRepository(Channel).delete(channel.id);

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
  });
});
