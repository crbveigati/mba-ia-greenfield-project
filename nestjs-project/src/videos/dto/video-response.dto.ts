import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class VideoMetadataDto {
  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'mov,mp4,m4a,3gp' })
  formatName: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 5000000 })
  bitRate: number | null;
}

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Ab3_xY9-Qz1' })
  slug: string;

  @ApiProperty({ example: 'aula-01' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 'aula-01.mp4' })
  originalFileName: string;

  @ApiProperty({ example: 'video/mp4' })
  contentType: string;

  @ApiProperty({ example: 104857600 })
  fileSize: number;

  @ApiProperty({ type: Number, nullable: true, example: 63.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  failureReason: string | null;

  @ApiProperty({ example: '/watch/Ab3_xY9-Qz1' })
  watchUrl: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;
}

export class PublicVideoResponseDto {
  @ApiProperty({ example: 'Ab3_xY9-Qz1' })
  slug: string;

  @ApiProperty({ example: 'aula-01' })
  title: string;

  @ApiProperty({ type: Number, nullable: true, example: 63.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ example: '/watch/Ab3_xY9-Qz1/stream' })
  streamUrl: string;

  @ApiProperty({ example: '/watch/Ab3_xY9-Qz1/download' })
  downloadUrl: string;

  @ApiProperty({ example: '/watch/Ab3_xY9-Qz1/thumbnail' })
  thumbnailUrl: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}
