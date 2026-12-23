/** Excel's own largest sheet. */
const EXCEL_ROWS = 1_048_576;
const EXCEL_COLUMNS = 16_384;

export interface SheetExtent {
  /** The last row and column holding a value. */
  rows: number;
  columns: number;
  /** Every place the reader would fill, counting the empty ones before each row's last cell. */
  places: number;
}

const NOT_TAGS = [
  ['<!--', '-->'],
  ['<![CDATA[', ']]>'],
  ['<?', '?>'],
] as const;

/**
 * How far a worksheet's cells reach, read from its XML without building any
 * of it. The Excel reader fills in every empty row and cell up to the
 * position a cell claims, so two cells far apart could take gigabytes.
 * Returns null when a position isn't one Excel can have.
 */
export function sheetExtent(xml: string): SheetExtent | null {
  const extent: SheetExtent = { rows: 0, columns: 0, places: 0 };
  let row = 0;
  let column = 0;
  let widest = 0;
  const endRow = () => {
    extent.places += widest;
    widest = 0;
    column = 0;
  };

  for (let at = xml.indexOf('<'); at !== -1; at = xml.indexOf('<', at)) {
    // Not tags: what is inside them must neither count nor hide what follows.
    const closing = NOT_TAGS.find(([opening]) => xml.startsWith(opening, at))?.[1];
    if (closing) {
      const end = xml.indexOf(closing, at);
      if (end === -1) return null;
      at = end + closing.length;
      continue;
    }
    if (xml.startsWith('<!', at)) return null; // Declarations: Excel never writes them.
    const tag = readTag(xml, at + 1);
    if (!tag) return null; // Never closed.
    at = tag.end;
    if (tag.name === 'row') {
      endRow();
      const given = attribute(tag.text, 'r');
      const next = given === null ? row + 1 : /^\d{1,7}$/.test(given) ? Number(given) : NaN;
      if (!(next >= 1 && next <= EXCEL_ROWS)) return null;
      row = next;
    } else if (tag.name === 'c') {
      const given = attribute(tag.text, 'r');
      if (given === null) {
        column += 1;
      } else {
        const cell = /^([A-Z]{1,3})(\d{1,7})$/.exec(given);
        if (!cell?.[1]) return null;
        const cellRow = Number(cell[2]);
        if (cellRow < 1 || cellRow > EXCEL_ROWS) return null;
        if (cellRow !== row) endRow();
        row = cellRow;
        column = columnNumber(cell[1]);
      }
      if (column > EXCEL_COLUMNS) return null;
      widest = Math.max(widest, column);
    } else if (tag.name === 'v' || tag.name === 'is' || tag.name === 't') {
      extent.rows = Math.max(extent.rows, row);
      extent.columns = Math.max(extent.columns, column);
    }
  }
  endRow();
  return extent;
}

/** One opening tag from just after its `<`; a `>` inside quotes doesn't end it. */
function readTag(xml: string, from: number): { name: string; text: string; end: number } | null {
  let quote = '';
  for (let at = from; at < xml.length; at += 1) {
    const char = xml.charAt(at);
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      const text = xml.slice(from, at);
      const name = /^(?:[\w.-]{1,100}:)?([\w.-]{1,100})/.exec(text)?.[1] ?? '';
      return { name, text, end: at + 1 };
    }
  }
  return null;
}

function attribute(tag: string, name: string): string | null {
  for (const [, key, double, single] of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (key === name) return double ?? single ?? '';
  }
  return null;
}

const columnNumber = (letters: string) =>
  Array.from(letters).reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
