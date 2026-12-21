import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import { InvalidMediaError } from './invalid-media.error';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService', () => {
  let videosService: { findById: jest.Mock; markReady: jest.Mock };
  let storage: { presignGetObject: jest.Mock; putObject: jest.Mock };
  let ffmpeg: { probe: jest.Mock; extractThumbnail: jest.Mock };
  let service: VideoProcessingService;

  const video = (status: VideoStatus) =>
    Object.assign(new Video(), {
      id: 'video-1',
      status,
      storage_key: 'videos/video-1/original',
    });

  beforeEach(() => {
    videosService = {
      findById: jest.fn(),
      markReady: jest.fn().mockResolvedValue(true),
    };
    storage = {
      presignGetObject: jest.fn().mockResolvedValue('http://minio/signed'),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    ffmpeg = {
      probe: jest.fn().mockResolvedValue({
        durationSeconds: 30,
        metadata: { width: 320, height: 240 },
      }),
      extractThumbnail: jest.fn().mockResolvedValue(Buffer.from('jpeg')),
    };
    service = new VideoProcessingService(
      videosService as never,
      storage as never,
      ffmpeg as never,
      {} as never,
    );
  });

  it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.FAILED])(
    'should skip a video in status %s',
    async (status) => {
      videosService.findById.mockResolvedValue(video(status));

      await expect(service.process('video-1')).resolves.toBe('skipped');
      expect(ffmpeg.probe).not.toHaveBeenCalled();
    },
  );

  it('should skip a missing video', async () => {
    videosService.findById.mockResolvedValue(null);

    await expect(service.process('video-1')).resolves.toBe('skipped');
  });

  it('should probe, store the thumbnail and mark the video ready', async () => {
    videosService.findById.mockResolvedValue(video(VideoStatus.PROCESSING));

    await expect(service.process('video-1')).resolves.toBe('ready');

    expect(ffmpeg.extractThumbnail).toHaveBeenCalledWith(
      'http://minio/signed',
      3,
    );
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      Buffer.from('jpeg'),
      'image/jpeg',
    );
    expect(videosService.markReady).toHaveBeenCalledWith('video-1', {
      durationSeconds: 30,
      metadata: { width: 320, height: 240 },
      thumbnailKey: 'videos/video-1/thumbnail.jpg',
    });
  });

  it('should propagate invalid media without marking ready', async () => {
    videosService.findById.mockResolvedValue(video(VideoStatus.PROCESSING));
    ffmpeg.probe.mockRejectedValue(new InvalidMediaError('No video stream'));

    await expect(service.process('video-1')).rejects.toBeInstanceOf(
      InvalidMediaError,
    );
    expect(videosService.markReady).not.toHaveBeenCalled();
  });
});
