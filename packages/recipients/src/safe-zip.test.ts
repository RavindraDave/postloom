import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MAX_COLUMNS, readSpreadsheet } from './parse';
import { repack, unpackSafely, UnsafeZipError } from './safe-zip';
import { sheetExtent } from './sheet-extent';

const limits = { maxTotalBytes: 1_000_000, maxPartBytes: 100_000 };
const reasonOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof UnsafeZipError ? error.reason : String(error);
  }
  return 'no error';
};

describe('unpacking safely', () => {
  it('gives back what was packed, stored or compressed', () => {
    const files = { 'a.xml': strToU8('<a/>'), 'dir/b.bin': new Uint8Array(5_000).fill(7) };
    for (const level of [0, 9] as const) {
      const out = unpackSafely(zipSync(files, { level }), limits);
      expect(Object.keys(out)).toEqual(['a.xml', 'dir/b.bin']);
      expect([...(out['dir/b.bin'] ?? [])]).toEqual([...files['dir/b.bin']]);
      expect(Object.keys(unpackSafely(repack(out), limits))).toHaveLength(2);
    }
  });

  it('stops at the limits, whatever size the file claims', () => {
    const big = zipSync({ 'a.xml': new Uint8Array(200_000) });
    expect(reasonOf(() => unpackSafely(big, limits))).toBe('tooBig');
    expect(
      reasonOf(() => unpackSafely(zipSync({ 'a.png': new Uint8Array(200_000) }), limits)),
    ).toBe('tooBig');
    const total = zipSync(
      Object.fromEntries(
        Array.from({ length: 11 }, (_, n) => [`${String(n)}.bin`, new Uint8Array(95_000)]),
      ),
    );
    expect(reasonOf(() => unpackSafely(total, limits))).toBe('tooBig');

    const lying = big.slice();
    const view = new DataView(lying.buffer);
    for (let at = 0; at < lying.length - 4; at += 1) {
      if (view.getUint32(at, true) === 200_000) view.setUint32(at, 10, true);
    }
    expect(reasonOf(() => unpackSafely(lying, limits))).toBe('tooBig');
  });

  it('refuses damaged archives', () => {
    const good = zipSync({ 'a.xml': strToU8('<a/>') });
    expect(reasonOf(() => unpackSafely(good.slice(0, 40), limits))).toBe('unreadable');
    expect(reasonOf(() => unpackSafely(new Uint8Array(3), limits))).toBe('unreadable');
    const outside = good.slice();
    new DataView(outside.buffer).setUint32(outside.length - 6, 0xffff_fff0, true);
    expect(reasonOf(() => unpackSafely(outside, limits))).toBe('unreadable');
  });
});

describe('how far a sheet reaches', () => {
  it('counts values and the places before them', () => {
    const xml =
      '<x:worksheet><x:sheetData><x:row r="2"><x:c r="C2"><x:v>1</x:v></x:c><x:c r="Z2" s="1"/></x:row>' +
      '<x:row><x:c t="inlineStr"><x:is><x:t>a</x:t></x:is></x:c></x:row></x:sheetData></x:worksheet>';
    expect(sheetExtent(xml)).toEqual({ rows: 3, columns: 3, places: 27 });
  });

  it('refuses positions Excel cannot have, however they are written', () => {
    expect(sheetExtent('<row r="99999999"/>')).toBeNull();
    expect(sheetExtent('<row r="1"><c r="ZZZZ1"/></row>')).toBeNull();
    expect(sheetExtent('<row r="1"><c s=">" r="ZZZ1"/></row>')).toBeNull();
    expect(sheetExtent('<row r="&#49;"/>')).toBeNull();
    expect(sheetExtent('<row r="1"')).toBeNull();
  });
});

describe('harmful spreadsheets', () => {
  const book = (sheet: string) =>
    zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'xl/workbook.xml': strToU8(
        '<workbook><sheets><sheet name="People" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    });
  const read = (sheet: string) => readSpreadsheet(book(sheet), 'list.xlsx');
  const cell = (at: string) => `<c r="${at}" t="inlineStr"><is><t>x</t></is></c>`;

  it('cannot be fooled by comments, or by what a part is called', async () => {
    const far = `<row r="1048576">${cell('A1048576')}</row>`;
    await expect(read(`<!-- " -->${far}<!-- " -->`)).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetTooManyRows',
    });
    await expect(read(`<![CDATA[ " ]]><?a " ?>${far}`)).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetTooManyRows',
    });
    await expect(read(`<!ELEMENT " >${far}<!ELEMENT " >`)).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetUnreadable',
    });
    // What only a comment holds isn't there.
    expect(await read(`<!-- ${far} --><row r="1">${cell('A1')}</row>`)).toEqual([
      { name: 'People', rows: [['x']] },
    ]);

    const files = unzipSync(book(far));
    const renamed = Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name.replace('sheet1.xml', 'sheet1.bin'),
        strToU8(strFromU8(content).replace('sheet1.xml', 'sheet1.bin')),
      ]),
    );
    await expect(readSpreadsheet(zipSync(renamed), 'list.xlsx')).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetTooManyRows',
    });
  });

  it('still reads an ordinary one', async () => {
    expect(await read(`<row r="1">${cell('A1')}${cell('C1')}</row>`)).toEqual([
      { name: 'People', rows: [['x', '', 'x']] },
    ]);
  });

  it.each([
    ['a cell a billion rows down', `<row r="999999999">${cell('A999999999')}</row>`, 'Unreadable'],
    ['a value on the last row', `<row r="1048576">${cell('A1048576')}</row>`, 'TooManyRows'],
    ['a value in the last column', `<row r="1">${cell('XFD1')}</row>`, 'TooManyColumns'],
    [
      'thousands of very wide empty rows',
      Array.from(
        { length: 800 },
        (_, n) => `<row r="${String(n + 1)}"><c r="XFD${String(n + 1)}"/></row>`,
      ).join(''),
      'TooManyColumns',
    ],
  ])('refuses %s quickly', async (_, sheet, problem) => {
    await expect(read(sheet)).rejects.toMatchObject({ messageKey: `errors.spreadsheet${problem}` });
  });

  it('refuses a CSV with too many columns, but not stray commas at the end', async () => {
    const csv = (line: string) => readSpreadsheet(new TextEncoder().encode(line), 'list.csv');
    await expect(
      csv(
        Array(MAX_COLUMNS + 1)
          .fill('x')
          .join(','),
      ),
    ).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetTooManyColumns',
    });
    expect((await csv(`Name,Email${','.repeat(5_000)}\nA,a@example.com`))[0]?.rows[0]).toEqual([
      'Name',
      'Email',
    ]);
  });
});
