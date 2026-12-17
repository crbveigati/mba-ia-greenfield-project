import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VideosModule } from '../videos/videos.module';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

/** Consumer side of the video-processing queue (runs in the video-worker). */
@Module({
  imports: [VideosModule, StorageModule],
  providers: [FfmpegService, VideoProcessingService, VideoProcessor],
})
export class VideoProcessingModule {}
