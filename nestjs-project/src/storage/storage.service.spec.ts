import { buildAttachmentDisposition } from './storage.service';

describe('buildAttachmentDisposition', () => {
  it('should keep plain ASCII names in the quoted filename', () => {
    expect(buildAttachmentDisposition('aula.mp4')).toBe(
      `attachment; filename="aula.mp4"; filename*=UTF-8''aula.mp4`,
    );
  });

  it('should replace non-ASCII and quote characters in the fallback and encode filename*', () => {
    const header = buildAttachmentDisposition('vídeo "1".mp4');
    expect(header).toContain('filename="v_deo _1_.mp4"');
    expect(header).toContain("filename*=UTF-8''v%C3%ADdeo%20%221%22.mp4");
  });
});
