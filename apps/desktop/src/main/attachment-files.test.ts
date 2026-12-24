import { describe, expect, it } from 'vitest';
import { createAttachmentResolver, type FileSystem } from './attachment-files';

/** A pretend disk: paths to sizes, plus shortcuts. */
function fakeDisk(files: Record<string, number>, links: Record<string, string> = {}): FileSystem {
  return {
    realpath: (path) => {
      const target = links[path] ?? path;
      if (!(target in files) && !Object.keys(files).some((f) => f.startsWith(`${target}/`))) {
        throw new Error('ENOENT');
      }
      return target;
    },
    size: (path) => files[path] ?? null,
    shortcut: (path) => links[path] ?? null,
  };
}

const disk = fakeDisk(
  {
    '/lists/invoices/INV-1.pdf': 1200,
    '/lists/terms.pdf': 300,
    '/elsewhere/brochure.pdf': 5000,
    '/home/asha/.ssh/id_rsa': 400,
  },
  { '/lists/innocent.pdf': '/home/asha/.ssh/id_rsa' },
);

describe('finding attachment files', () => {
  it('finds files next to the list, by relative or absolute path', () => {
    const resolve = createAttachmentResolver('/lists', [], disk);
    expect(resolve('invoices/INV-1.pdf')).toEqual({
      typed: 'invoices/INV-1.pdf',
      path: '/lists/invoices/INV-1.pdf',
      name: 'INV-1.pdf',
      size: 1200,
      problem: null,
      outsideFolder: null,
    });
    expect(resolve('/lists/terms.pdf')).toMatchObject({ size: 300, problem: null });
  });

  it('no longer approves a folder replaced by a shortcut', () => {
    const swapped = fakeDisk({ '/private/tax.pdf': 10 }, { '/approved': '/private' });
    for (const [list, trusted] of [
      ['/approved', []],
      ['/lists', ['/approved']],
    ] as const) {
      expect(
        createAttachmentResolver(list, [...trusted], swapped)('/private/tax.pdf'),
      ).toMatchObject({ outsideFolder: '/private' });
    }
  });

  it('reports missing files', () => {
    const resolve = createAttachmentResolver('/lists', [], disk);
    expect(resolve('nope.pdf')).toMatchObject({ problem: 'missing', path: null, name: 'nope.pdf' });
    // A relative path needs the list's folder to mean anything.
    expect(createAttachmentResolver(null, [], disk)('terms.pdf').problem).toBe('missing');
  });

  it('blocks key files, including through a shortcut', () => {
    const resolve = createAttachmentResolver('/lists', [], disk);
    expect(resolve('/home/asha/.ssh/id_rsa')).toMatchObject({ problem: 'blocked', path: null });
    expect(resolve('innocent.pdf')).toMatchObject({ problem: 'blocked', path: null });
  });

  it('flags files outside the list’s folder until that folder is approved', () => {
    expect(createAttachmentResolver('/lists', [], disk)('/elsewhere/brochure.pdf')).toMatchObject({
      problem: null,
      outsideFolder: '/elsewhere',
    });
    expect(
      createAttachmentResolver('/lists', ['/elsewhere'], disk)('/elsewhere/brochure.pdf')
        .outsideFolder,
    ).toBeNull();
  });
});

describe('paths to other computers (Windows)', () => {
  /** A Windows disk that records every path looked at. */
  const windowsDisk = (...files: string[]) => {
    const touched: string[] = [];
    const fs: FileSystem = {
      realpath: (path) => {
        touched.push(path);
        return path;
      },
      size: (path) => (files.includes(path) ? 10 : null),
      shortcut: (path) => {
        if (path.startsWith('\\\\')) touched.push(path);
        return null;
      },
    };
    return { fs, touched };
  };

  it.each([
    '\\\\evil.example\\share\\invoice.pdf',
    '//evil.example/share/invoice.pdf',
    '/\\evil.example\\share\\invoice.pdf',
    '\\\\evil.example@SSL\\share\\invoice.pdf',
    '\\\\?\\UNC\\evil.example\\share\\invoice.pdf',
    '\\\\.\\UNC\\evil.example\\share\\invoice.pdf',
    '\\??\\UNC\\evil.example\\share\\invoice.pdf',
    '\\\\evil.example',
  ])('never looks for %s', (typed) => {
    const { fs, touched } = windowsDisk(typed);
    const resolve = createAttachmentResolver('C:\\Lists', [], fs, 'win32');
    touched.length = 0;
    expect(resolve(typed)).toMatchObject({ problem: 'network', path: null });
    expect(createAttachmentResolver(null, [], fs, 'win32')(typed).problem).toBe('network');
    expect(touched).toEqual([]);
  });

  it('still finds files on the share the list is on, or one already approved', () => {
    const office = '\\\\office\\sales\\brochures\\a.pdf';
    const { fs, touched } = windowsDisk(office);
    const onShare = createAttachmentResolver('\\\\Office\\Sales\\lists', [], fs, 'win32');
    expect(onShare(office)).toMatchObject({ problem: null, path: office });
    expect(onShare('..\\brochures\\a.pdf').problem).not.toBe('network');
    const approved = createAttachmentResolver('C:\\Lists', ['\\\\office\\sales'], fs, 'win32');
    expect(approved(office)).toMatchObject({ problem: null, outsideFolder: null });

    touched.length = 0;
    expect(onShare('\\\\evil\\sales\\a.pdf').problem).toBe('network');
    expect(onShare('\\\\office\\other\\a.pdf').problem).toBe('network');
    expect(touched).toEqual([]);
  });

  it('does not let a list opened by its long path open every server', () => {
    const { fs } = windowsDisk();
    const resolve = createAttachmentResolver('\\\\?\\UNC\\office\\sales', [], fs, 'win32');
    expect(resolve('\\\\?\\UNC\\evil\\s\\a.pdf').problem).toBe('network');
  });

  it('treats the long way to write a path as the same place', () => {
    const office = '\\\\?\\UNC\\office\\sales\\a.pdf';
    const { fs, touched } = windowsDisk(office, '\\\\?\\C:\\Lists\\b.pdf');
    for (const list of ['\\\\office\\sales\\lists', '\\\\?\\UNC\\Office\\Sales']) {
      const onShare = createAttachmentResolver(list, [], fs, 'win32');
      expect(onShare(office).problem).toBeNull();
      touched.length = 0;
      for (const typed of [
        '\\\\?\\UNC\\evil\\sales\\a.pdf',
        '\\\\?\\UNC\\office\\other\\a.pdf',
        '\\\\?\\UNC\\office\\sales\\..\\..\\evil\\s\\a.pdf',
        '\\\\?\\C:\\..\\..\\UNC\\evil\\s\\a.pdf',
        '\\\\?\\GLOBALROOT\\Device\\Mup\\evil\\s\\a.pdf',
        '\\\\.\\C:\\a.pdf',
      ]) {
        expect(onShare(typed).problem, typed).toBe('network');
      }
      expect(touched).toEqual([]);
    }
    const local = createAttachmentResolver('C:\\Lists', [], fs, 'win32');
    expect(local('\\\\?\\C:\\Lists\\b.pdf').problem).toBeNull();
  });

  it('finds ordinary Windows files as before', () => {
    const { fs } = windowsDisk('C:\\Lists\\invoices\\1.pdf', 'D:\\x.pdf');
    const resolve = createAttachmentResolver('C:\\Lists', [], fs, 'win32');
    expect(resolve('invoices/1.pdf')).toMatchObject({ problem: null, outsideFolder: null });
    expect(resolve('D:\\x.pdf')).toMatchObject({ problem: null, outsideFolder: 'D:\\' });
  });

  it('never follows a shortcut to another computer', () => {
    const followed: string[] = [];
    const links: Record<string, string> = {
      'C:\\Lists\\docs': '\\\\evil\\share',
      'C:\\Lists\\one': 'C:\\Other\\two',
      'C:\\Other\\two': '..\\Lists\\docs',
      'C:\\Lists\\round': 'C:\\Lists\\round',
      'C:\\Lists\\local': 'D:\\Papers',
      'C:\\Trusted': '\\\\evil\\share',
    };
    const fs: FileSystem = {
      realpath: (path) => {
        followed.push(path);
        return path.replace('C:\\Lists\\local', 'D:\\Papers');
      },
      size: () => 10,
      shortcut: (path) => links[path] ?? null,
    };
    const resolve = createAttachmentResolver('C:\\Lists', ['C:\\Trusted'], fs, 'win32');
    for (const typed of [
      'docs\\a.pdf',
      'one/a.pdf',
      'round\\a.pdf',
      'C:\\Trusted\\a.pdf',
      '\\\\evil\\share\\a.pdf',
    ]) {
      expect(resolve(typed).problem, typed).toBe('network');
    }
    expect(followed).toEqual([]);
    expect(resolve('local\\a.pdf')).toMatchObject({ problem: null, outsideFolder: 'D:\\Papers' });
  });
});
