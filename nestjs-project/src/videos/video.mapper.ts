import type {
  PublicVideoResponseDto,
  VideoResponseDto,
} from './dto/video-response.dto';
import type { Video } from './entities/video.entity';

export const watchPath = (slug: string): string => `/watch/${slug}`;

export function toVideoResponse(video: Video): VideoResponseDto {
  return {
    id: video.id,
    slug: video.slug,
    title: video.title,
    status: video.status,
    originalFileName: video.original_file_name,
    contentType: video.content_type,
    fileSize: video.file_size,
    durationSeconds: video.duration_seconds,
    metadata: video.metadata,
    failureReason: video.failure_reason,
    watchUrl: watchPath(video.slug),
    createdAt: video.created_at,
    updatedAt: video.updated_at,
  };
}

export function toPublicVideoResponse(video: Video): PublicVideoResponseDto {
  const base = watchPath(video.slug);
  return {
    slug: video.slug,
    title: video.title,
    durationSeconds: video.duration_seconds,
    metadata: video.metadata,
    streamUrl: `${base}/stream`,
    downloadUrl: `${base}/download`,
    thumbnailUrl: `${base}/thumbnail`,
    createdAt: video.created_at,
  };
}
