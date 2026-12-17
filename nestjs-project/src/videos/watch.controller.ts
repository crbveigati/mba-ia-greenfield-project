import { Controller, Get, Param, Redirect } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { PublicVideoResponseDto } from './dto/video-response.dto';
import { toPublicVideoResponse } from './video.mapper';
import { PlaybackKind, VideosService } from './videos.service';

const notFound = {
  status: 404,
  description: 'VIDEO_NOT_FOUND (unknown slug or video not ready)',
  schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
};

/**
 * Public playback by the video's unique slug. Media bytes never pass through
 * the API: each media route answers 302 to a short-lived presigned storage URL
 * and storage serves Range requests (206) — phase-03-videos/TD-07.
 * Throttling is skipped because players re-request on every seek.
 */
@ApiTags('watch')
@Public()
@SkipThrottle()
@Controller('watch')
export class WatchController {
  constructor(private readonly videosService: VideosService) {}

  @Get(':slug')
  @ApiOperation({ summary: 'Public metadata of a ready video' })
  @ApiResponse({ status: 200, type: PublicVideoResponseDto })
  @ApiResponse(notFound)
  async metadata(@Param('slug') slug: string): Promise<PublicVideoResponseDto> {
    return toPublicVideoResponse(
      await this.videosService.findReadyBySlug(slug),
    );
  }

  @Get(':slug/stream')
  @Redirect()
  @ApiOperation({
    summary: 'Stream a ready video',
    description: 'Redirects to a presigned URL that supports HTTP Range (206).',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned media URL' })
  @ApiResponse(notFound)
  stream(@Param('slug') slug: string): Promise<{ url: string }> {
    return this.redirectTo(slug, 'stream');
  }

  @Get(':slug/download')
  @Redirect()
  @ApiOperation({
    summary: 'Download a ready video',
    description:
      'Redirects to a presigned URL answered with Content-Disposition: attachment and the original file name.',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned download URL' })
  @ApiResponse(notFound)
  download(@Param('slug') slug: string): Promise<{ url: string }> {
    return this.redirectTo(slug, 'download');
  }

  @Get(':slug/thumbnail')
  @Redirect()
  @ApiOperation({ summary: 'Thumbnail (JPEG) of a ready video' })
  @ApiResponse({ status: 302, description: 'Location: presigned JPEG URL' })
  @ApiResponse(notFound)
  thumbnail(@Param('slug') slug: string): Promise<{ url: string }> {
    return this.redirectTo(slug, 'thumbnail');
  }

  private async redirectTo(
    slug: string,
    kind: PlaybackKind,
  ): Promise<{ url: string }> {
    return { url: await this.videosService.getPlaybackUrl(slug, kind) };
  }
}
