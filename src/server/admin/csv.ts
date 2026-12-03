// CSV export helpers. Every text cell is neutralized against spreadsheet formula injection
// (OWASP: a cell starting with = + - @ or a tab / carriage return is prefixed with a single quote)
// and then quoted per RFC 4180.

const FORMULA_START = /^[=+\-@\t\r]/;

export type CsvCell = string | number | boolean | null | undefined;

/** Neutralize and escape one cell. Numbers are written as-is (they cannot start a formula we did not write). */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s) || s !== s.trim()) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Build a CSV document (CRLF line endings, UTF-8 BOM so spreadsheet apps read accents correctly). */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  const lines = [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}
