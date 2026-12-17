import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { S3_MAX_UPLOAD_PARTS } from '../videos.constants';

export class UploadedPartDto {
  @ApiProperty({ example: 1, minimum: 1, maximum: S3_MAX_UPLOAD_PARTS })
  @IsInt()
  @Min(1)
  @Max(S3_MAX_UPLOAD_PARTS)
  partNumber: number;

  @ApiProperty({
    example: '"9b2cf535f27731c974343645a3985328"',
    description: 'ETag response header returned by the part PUT',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  etag: string;
}

export class CompleteUploadDto {
  @ApiProperty({ type: [UploadedPartDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(S3_MAX_UPLOAD_PARTS)
  @ValidateNested({ each: true })
  @Type(() => UploadedPartDto)
  parts: UploadedPartDto[];
}
