import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { makeDocx, makeWordFile } from '../../e2e/docx';
import { makePng } from '../../e2e/png';
import { importDocumentFile, pictureFilePath } from './document-import';
import type { CodecImage, ImageCodec } from './images';

function fakeImage(width: number, height: number): CodecImage {
  return {
    getSize: () => ({ width, height }),
    resize: ({ width: newWidth }: { width: number }) =>
      fakeImage(newWidth, Math.round((height * newWidth) / width)),
    toPNG: () => makePng(width, 1, [1, 2, 3]),
    toJPEG: () => new Uint8Array(500).fill(2),
  };
}
const codec: ImageCodec = { decode: () => fakeImage(200, 100) };

let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let folder: string;

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  folder = mkdtempSync(join(tmpdir(), 'postloom-import-'));
});
afterEach(async () => {
  await opened.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('importing a Word document', () => {
  it('turns text, tables and pictures into HTML with stored pictures', async () => {
    const file = join(folder, 'Invoice letter.docx');
    writeFileSync(file, makeDocx());

    const imported = await importDocumentFile(file, { repos, codec });

    expect(imported.name).toBe('Invoice letter.docx');
    expect(imported.kind).toBe('docx');
    expect(imported.assetIds).toHaveLength(1);
    const id = imported.assetIds[0] ?? '';
    expect(imported.html).toContain(`data-asset="${id}"`);
    expect(imported.html).toContain('alt="Company logo"');
    expect(imported.html).toContain('Dear «First Name»,');
    expect(imported.html).toContain('<table>');
    expect((await repos.assets.read(id))?.mime).toBe('image/png');
  });

  it('refuses one that unpacks to far more than a letter', async () => {
    const file = join(folder, 'bomb.docx');
    writeFileSync(file, zipSync({ 'word/document.xml': new Uint8Array(40 * 1024 * 1024) }));
    await expect(importDocumentFile(file, { repos, codec })).rejects.toMatchObject({
      messageKey: 'errors.wordTooBig',
    });
  });

  it('ignores conversion rules that come with the document', async () => {
    const file = join(folder, 'rules.docx');
    writeFileSync(
      file,
      makeWordFile('<w:p><w:r><w:t>Dear Asha</w:t></w:r></w:p>', {
        'mammoth/style-map': 'p => h1.evil',
      }),
    );
    expect((await importDocumentFile(file, { repos, codec })).html).toBe('<p>Dear Asha</p>');
  });

  it('explains that old .doc files need saving as .docx', async () => {
    const file = join(folder, 'old.doc');
    writeFileSync(file, 'x');
    await expect(importDocumentFile(file, { repos, codec })).rejects.toMatchObject({
      messageKey: 'errors.wordOldFormat',
    });
  });
});

describe('importing an HTML email', () => {
  it('keeps embedded pictures and pictures in its folder, and nothing outside it', async () => {
    const png = makePng(4, 4, [200, 0, 0]);
    mkdirSync(join(folder, 'email', 'images'), { recursive: true });
    writeFileSync(join(folder, 'email', 'images', 'logo.png'), png);
    writeFileSync(join(folder, 'secret.png'), makePng(4, 4, [0, 200, 0]));
    const file = join(folder, 'email', 'news.html');
    writeFileSync(
      file,
      `<p><img src="data:image/png;base64,${png.toString('base64')}" alt="Inline"></p>
       <p><img src="images/logo.png" alt='Our "logo"'></p>
       <p><img src="../secret.png"></p>
       <p><img src="https://example.org/web.png"></p>`,
    );

    const imported = await importDocumentFile(file, { repos, codec });

    expect(imported.kind).toBe('html');
    // The inline picture and the file are the same bytes, so they're stored once.
    expect(imported.assetIds).toHaveLength(1);
    expect(imported.html.match(/data-asset=/g)).toHaveLength(2);
    expect(imported.html).toContain('alt="Our &quot;logo&quot;"');
    expect(imported.html).toContain('src="../secret.png"');
    expect(imported.html).toContain('src="https://example.org/web.png"');
  });

  it('never follows a shortcut that came with the email', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'postloom-elsewhere-'));
    try {
      const mail = join(folder, 'mail');
      mkdirSync(mail);
      writeFileSync(join(elsewhere, 'a.png'), makePng(20, 10, [1, 2, 3]));
      writeFileSync(join(mail, 'real.png'), makePng(20, 10, [1, 2, 3]));
      symlinkSync(elsewhere, join(mail, 'images'), 'junction');
      const file = join(mail, 'mail.html');
      writeFileSync(file, '<img src="images/a.png"><img src="real.png">');
      const imported = await importDocumentFile(file, { repos, codec });
      expect(imported.html).toContain('src="images/a.png"');
      expect(imported.assetIds).toHaveLength(1);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('tries only so many pictures, and is quick on unfinished tags', async () => {
    let decoded = 0;
    const broken: ImageCodec = {
      decode: () => {
        decoded += 1;
        return null;
      },
    };
    writeFileSync(join(folder, 'a.png'), makePng(2, 2, [1, 2, 3]));
    const file = join(folder, 'many.html');
    const tags = Array.from({ length: 1_000 }, (_, n) => `<img src="a.png?${String(n)}">`);
    writeFileSync(file, tags.join(''));
    await importDocumentFile(file, { repos, codec: broken });
    expect(decoded).toBe(200);

    writeFileSync(file, '<img'.repeat(400_000));
    const started = performance.now();
    await importDocumentFile(file, { repos, codec });
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('refuses very big HTML files', async () => {
    const file = join(folder, 'big.html');
    writeFileSync(file, 'x'.repeat(3 * 1024 * 1024));
    await expect(importDocumentFile(file, { repos, codec })).rejects.toMatchObject({
      messageKey: 'errors.htmlTooBig',
    });
  });
});

describe('where a picture named in an HTML email may be', () => {
  const root = 'C:\\Users\\asha\\Downloads';

  it.each([
    '\\\\evil\\s\\a.png',
    '//evil/s/a.png',
    '%5C%5Cevil%5Cs%5Ca.png',
    '%2F%2Fevil/s/a.png',
    '%2f%5cevil/s/a.png',
    '%5C%3F%3F%5CUNC%5Cevil%5Cs%5Ca.png',
    'images/%5C..%5C..%5C..%5C..%5C..%5C..%5Cx.png',
    'file%3A//evil/s/a.png',
    'D%3A%5Ca.png',
    '%5Ca.png',
    '%2e%2e%2fa.png',
    '%zz.png',
  ])('refuses %s without looking', (src) => {
    expect(pictureFilePath(src, root, win32)).toBeNull();
  });

  it('allows pictures inside the folder, with spaces and accents', () => {
    expect(pictureFilePath('images/my%20logo.png?v=2', root, win32)).toBe(
      `${root}\\images\\my logo.png`,
    );
    expect(pictureFilePath('images/caf%C3%A9.jpg', '/mail', posix)).toBe('/mail/images/café.jpg');
    expect(pictureFilePath('%2Fetc%2Fa.png', '/mail', posix)).toBeNull();
  });
});
