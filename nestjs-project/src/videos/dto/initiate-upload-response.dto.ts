import { ApiProperty } from '@nestjs/swagger';
import { VideoResponseDto } from './video-response.dto';

export class PresignedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned URL — PUT the part bytes here and keep the ETag',
    example: 'http://localhost:9000/streamtube-videos/videos/…',
  })
  url: string;
}

export class UploadSessionDto {
  @ApiProperty({ description: 'S3 multipart upload id' })
  uploadId: string;

  @ApiProperty({ example: 104857600, description: 'Bytes per part' })
  partSize: number;

  @ApiProperty({ example: 1 })
  partCount: number;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: Date;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class InitiateUploadResponseDto {
  @ApiProperty({ type: VideoResponseDto })
  video: VideoResponseDto;

  @ApiProperty({ type: UploadSessionDto })
  upload: UploadSessionDto;
}
