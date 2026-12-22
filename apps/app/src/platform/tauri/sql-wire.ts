import { fromBase64, toBase64, type SqlResult } from '@mosaic/core';

// How SQL values cross Tauri's IPC to Mosaic's SQL commands (src-tauri/crates/mosaic-sql), which is JSON: numbers
// and text as they are, and what JSON cannot carry as objects, the same on both sides. Rows are arrays in the
// order the query selects them, as Drizzle's proxy driver expects.

export type WireValue = null | number | string | { blob: string } | { bigint: string };
export type WireResult = null | WireValue[] | WireValue[][];

export function encodeParam(value: unknown): WireValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'bigint') {
    return { bigint: value.toString() };
  }
  if (value instanceof Uint8Array) {
    return { blob: toBase64(value) };
  }
  throw new TypeError('A SQL parameter must be null, a number, a bigint, text, a boolean or bytes.');
}

export function decodeValue(value: WireValue): unknown {
  if (value === null || typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  return 'blob' in value ? fromBase64(value.blob) : BigInt(value.bigint);
}

export function decodeResult(result: WireResult): SqlResult {
  if (result === null) {
    return undefined;
  }
  return result.map((item) => (Array.isArray(item) ? item.map(decodeValue) : decodeValue(item)));
}
