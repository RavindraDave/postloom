import { AppError } from '@postloom/core';
import Papa from 'papaparse';
import readXlsxFile from 'read-excel-file/node';
import { repack, unpackSafely } from './safe-zip';
import { sheetExtent } from './sheet-extent';

/** One sheet of a spreadsheet: every cell as text, exactly as people see it. */
export interface SheetTable {
  name: string;
  rows: string[][];
}

/** Spreadsheets larger than this are refused before reading. */
export const MAX_SPREADSHEET_BYTES = 25 * 1024 * 1024;
/** More rows than this can't be sent in one go (and would freeze a preview). */
export const MAX_ROWS = 20_000;
/** No mail merge needs more columns, and every row gets all of them. */
export const MAX_COLUMNS = 500;
/** What an Excel file may unpack to, and how many places its cells may span. */
const XLSX_LIMITS = { maxTotalBytes: 300 * 1024 * 1024, maxPartBytes: 150 * 1024 * 1024 };
const MAX_XLSX_PLACES = 12_000_000;

/**
 * Reads an Excel (.xlsx) or CSV file into sheets of text cells. Numbers keep
 * the digits people typed (no 1.1000000001, leading zeros stay), dates
 * become YYYY-MM-DD, and times and durations HH:MM.
 */
export async function readSpreadsheet(bytes: Uint8Array, fileName: string): Promise<SheetTable[]> {
  if (bytes.byteLength > MAX_SPREADSHEET_BYTES) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetTooBig' });
  }
  const kind = spreadsheetKind(bytes, fileName);
  if (kind === 'xls') {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetOldExcel' });
  }
  if (kind === 'xlsx') return readXlsx(bytes);
  if (kind === 'csv') return [{ name: sheetNameFor(fileName), rows: readCsv(bytes) }];
  throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetType' });
}

function spreadsheetKind(bytes: Uint8Array, fileName: string): 'xlsx' | 'xls' | 'csv' | null {
  // .xlsx files are zip archives: "PK\x03\x04".
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return 'xlsx';
  }
  // Old binary .xls starts with the OLE signature; it isn't supported, but
  // it is common enough to say exactly how to fix it.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return 'xls';
  return /\.(csv|txt|tsv)$/i.test(fileName) ? 'csv' : null;
}

async function readXlsx(bytes: Uint8Array): Promise<SheetTable[]> {
  try {
    const files = unpackSafely(bytes, XLSX_LIMITS);
    checkSheets(files);
    const sheets = await readXlsxFile(Buffer.from(repack(files)), { parseNumber: (text) => text });
    return sheets.map((sheet) => ({
      name: sheet.sheet,
      rows: limitRows(sheet.data.map((row) => row.map(cellText))),
    }));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      { code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetUnreadable' },
      { cause: error },
    );
  }
}

/** Refuses sheets that are too long or wide before the reader builds them. */
function checkSheets(files: Record<string, Uint8Array>): void {
  let places = 0;
  // Every part, whatever its name: the file itself says which ones are sheets.
  for (const content of Object.values(files)) {
    const xml = new TextDecoder().decode(content);
    if (!xml.includes('sheetData')) continue;
    const extent = sheetExtent(xml);
    if (!extent) throw new Error('A cell is outside the sheet');
    checkRowCount(extent.rows);
    checkColumnCount(extent.columns);
    places += extent.places;
    if (places > MAX_XLSX_PLACES) tooManyColumns();
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return timeText(value) ?? value.toISOString().slice(0, 10);
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  return '';
}

/** The day Excel counts from. A time on its own is a part of this day. */
const EXCEL_DAY_ZERO = Date.UTC(1899, 11, 31);
/** Up to here a cell with a time of day is a duration, not a date (1,440 hours). */
const EXCEL_LAST_DURATION = Date.UTC(1900, 1, 29);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The text of a cell that holds a time or a duration ("06:00", "30:15:20"),
 * or null for a date. Excel stores both as days, and the reader gives both as
 * a Date, so what tells them apart is that nobody means the first weeks of
 * 1900. A duration of exactly one or more whole days still reads as a date.
 */
function timeText(value: Date): string | null {
  // Whole seconds: a third of a day is stored as 0.333333.
  const ms = Math.round((value.getTime() - EXCEL_DAY_ZERO) / 1000) * 1000;
  if (ms < 0 || value.getTime() > EXCEL_LAST_DURATION) return null;
  if (ms >= DAY_MS && ms % DAY_MS === 0) return null;
  const seconds = ms / 1000;
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  // Seconds only when there are any, as people write times.
  return (parts[2] === 0 ? parts.slice(0, 2) : parts)
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function readCsv(bytes: Uint8Array): string[][] {
  const text = decodeText(bytes);
  const rows: string[][] = [];
  Papa.parse<string[]>(text, {
    skipEmptyLines: 'greedy',
    // Row by row, so a file with far too many is given up on early.
    step: ({ data }, parser) => {
      rows.push(data.map((cell) => cell.trim()));
      if (rows.length > MAX_ROWS + 50) parser.abort();
    },
  });
  return limitRows(rows);
}

/** CSV files come as UTF-8 (with or without BOM) or UTF-16 from Excel's "Unicode text". */
function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return utf8.startsWith('﻿') ? utf8.slice(1) : utf8;
}

function limitRows(rows: string[][]): string[][] {
  checkRowCount(rows.length);
  let width = 0;
  for (const row of rows) width = Math.max(width, row.findLastIndex((cell) => cell !== '') + 1);
  checkColumnCount(width);
  // Empty cells past the last filled column (a row of stray commas) are dropped.
  return rows.map((row) => (row.length > width ? row.slice(0, width) : row));
}

function checkColumnCount(columns: number): void {
  if (columns > MAX_COLUMNS) tooManyColumns();
}

function tooManyColumns(): never {
  throw new AppError({
    code: 'VALIDATION_FAILED',
    messageKey: 'errors.spreadsheetTooManyColumns',
    details: { max: MAX_COLUMNS },
  });
}

function checkRowCount(rows: number): void {
  if (rows > MAX_ROWS + 50) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      messageKey: 'errors.spreadsheetTooManyRows',
      details: { max: MAX_ROWS },
    });
  }
}

function sheetNameFor(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '') || 'Sheet 1';
}
