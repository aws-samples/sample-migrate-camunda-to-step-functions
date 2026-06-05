import { getFileExtension, classifyMediaType } from '../../stepfunctions-lambdas/shared/media-classifier';

describe('getFileExtension', () => {
  describe('happy path', () => {
    it('extracts extension from simple filename', () => {
      expect(getFileExtension('video.mp4')).toBe('mp4');
    });

    it('extracts extension from path with directories', () => {
      expect(getFileExtension('uploads/2024/video.mp4')).toBe('mp4');
    });

    it('normalizes extension to lowercase', () => {
      expect(getFileExtension('VIDEO.MP4')).toBe('mp4');
      expect(getFileExtension('audio.FLAC')).toBe('flac');
    });

    it('handles multiple dots in filename', () => {
      expect(getFileExtension('my.video.file.mp4')).toBe('mp4');
    });

    it('handles archive-style extensions', () => {
      expect(getFileExtension('archive.tar.gz')).toBe('gz');
    });
  });

  describe('edge cases', () => {
    it('returns empty string for empty input', () => {
      expect(getFileExtension('')).toBe('');
    });

    it('returns empty string for null-like input', () => {
      expect(getFileExtension(null as unknown as string)).toBe('');
      expect(getFileExtension(undefined as unknown as string)).toBe('');
    });

    it('returns empty string for filename without extension', () => {
      expect(getFileExtension('Makefile')).toBe('');
    });

    it('returns empty string for filename ending with dot', () => {
      expect(getFileExtension('file.')).toBe('');
    });

    it('handles hidden files (dot prefix)', () => {
      expect(getFileExtension('.gitignore')).toBe('gitignore');
    });

    it('handles hidden files with extension', () => {
      expect(getFileExtension('.env.local')).toBe('local');
    });
  });
});

describe('classifyMediaType', () => {
  describe('video formats', () => {
    it.each(['mp4', 'avi', 'mov', 'mkv', 'wmv', 'flv', 'webm'])(
      'classifies %s as video',
      (format) => {
        expect(classifyMediaType(format)).toBe('video');
      }
    );

    it('handles uppercase video formats', () => {
      expect(classifyMediaType('MP4')).toBe('video');
      expect(classifyMediaType('AVI')).toBe('video');
    });
  });

  describe('audio formats', () => {
    it.each(['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'])(
      'classifies %s as audio',
      (format) => {
        expect(classifyMediaType(format)).toBe('audio');
      }
    );

    it('handles uppercase audio formats', () => {
      expect(classifyMediaType('MP3')).toBe('audio');
      expect(classifyMediaType('FLAC')).toBe('audio');
    });
  });

  describe('unsupported formats', () => {
    it.each(['pdf', 'docx', 'txt', 'png', 'jpg', 'exe', 'zip'])(
      'classifies %s as unsupported',
      (format) => {
        expect(classifyMediaType(format)).toBe('unsupported');
      }
    );
  });

  describe('edge cases', () => {
    it('returns unsupported for empty string', () => {
      expect(classifyMediaType('')).toBe('unsupported');
    });

    it('returns unsupported for whitespace', () => {
      expect(classifyMediaType('   ')).toBe('unsupported');
    });

    it('handles mixed case', () => {
      expect(classifyMediaType('Mp4')).toBe('video');
      expect(classifyMediaType('fLaC')).toBe('audio');
    });
  });
});
