import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  VIDEO_MAX_FILE_SIZE_BYTES,
} from '../videos.constants';

export class CreateVideoDto {
  @ApiProperty({ example: 'aula-01.mp4', minLength: 1, maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  @ApiProperty({
    example: 104857600,
    minimum: 1,
    maximum: VIDEO_MAX_FILE_SIZE_BYTES,
    description: 'File size in bytes (max 10 GiB)',
  })
  @IsInt()
  @Min(1)
  @Max(VIDEO_MAX_FILE_SIZE_BYTES)
  fileSize: number;

  @ApiProperty({ enum: ALLOWED_VIDEO_CONTENT_TYPES, example: 'video/mp4' })
  @IsIn(ALLOWED_VIDEO_CONTENT_TYPES)
  contentType: string;
}
