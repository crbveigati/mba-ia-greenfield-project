import { InvalidMediaError } from './invalid-media.error';
import { parseProbeOutput, thumbnailTimestamp } from './media-metadata.util';

const probe = (data: unknown) => JSON.stringify(data);

describe('parseProbeOutput', () => {
  it('should extract duration and metadata from streams and format', () => {
    const result = parseProbeOutput(
      probe({
        streams: [
          { codec_type: 'video', codec_name: 'h264', width: 320, height: 240 },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
        format: {
          format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
          duration: '3.000000',
          bit_rate: '123456',
        },
      }),
    );

    expect(result).toEqual({
      durationSeconds: 3,
      metadata: {
        width: 320,
        height: 240,
        videoCodec: 'h264',
        audioCodec: 'aac',
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        bitRate: 123456,
      },
    });
  });

  it('should fall back to the stream duration and null audio codec', () => {
    const result = parseProbeOutput(
      probe({
        streams: [{ codec_type: 'video', codec_name: 'vp9', duration: '12.5' }],
        format: { format_name: 'webm' },
      }),
    );

    expect(result.durationSeconds).toBe(12.5);
    expect(result.metadata.audioCodec).toBeNull();
    expect(result.metadata.width).toBeNull();
    expect(result.metadata.bitRate).toBeNull();
  });

  it('should reject output without a video stream', () => {
    expect(() =>
      parseProbeOutput(
        probe({
          streams: [{ codec_type: 'audio' }],
          format: { duration: '3' },
        }),
      ),
    ).toThrow(InvalidMediaError);
  });

  it('should reject output without a positive duration', () => {
    expect(() =>
      parseProbeOutput(
        probe({ streams: [{ codec_type: 'video' }], format: {} }),
      ),
    ).toThrow(InvalidMediaError);
  });

  it('should reject unparseable output', () => {
    expect(() => parseProbeOutput('not json')).toThrow(InvalidMediaError);
  });
});

describe('thumbnailTimestamp', () => {
  it('should take the frame at 10% of the duration', () => {
    expect(thumbnailTimestamp(60)).toBe(6);
  });

  it('should never be negative', () => {
    expect(thumbnailTimestamp(0)).toBe(0);
  });
});
