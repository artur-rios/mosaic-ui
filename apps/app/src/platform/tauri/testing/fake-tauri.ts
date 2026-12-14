/* eslint-disable @typescript-eslint/only-throw-error, @typescript-eslint/prefer-promise-reject-errors --
   Tauri's invoke rejects with the command's serialized error, a string: the fakes do the same. */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { fromBase64, toBase64, VaultFileNotFoundError, VaultPathTakenError } from '@mosaic/core';
import { MemoryVaultStore } from '@mosaic/core/testing';

import { decodeValue, type WireResult, type WireValue } from '../sql-wire';
import type { Invoke } from '../invoke';

// Stand-ins for the Rust side of Tauri's IPC, for tests: each answers a command as Mosaic's commands do.

function encodeValue(value: unknown): WireValue {
  // node:sqlite's bytes come from Node.js's realm, not the test environment's: compare by shape.
  if (ArrayBuffer.isView(value)) {
    return { blob: toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
  }
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : { bigint: value.toString() };
  }
  return value as WireValue;
}

interface WireQuery {
  sql: string;
  params: WireValue[];
  method: 'run' | 'all' | 'get' | 'values';
}

/** Mosaic's SQL commands (sql_execute, sql_batch), on SQLite in memory through node:sqlite. */
export function fakeSqlCommands(): { invoke: Invoke; loaded: string[] } {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  const loaded: string[] = [];
  const execute = ({ sql, params, method }: WireQuery): WireResult => {
    const statement = database.prepare(sql);
    statement.setReturnArrays(true);
    statement.setReadBigInts(true);
    const values = params.map(decodeValue) as SQLInputValue[];
    switch (method) {
      case 'run':
        statement.run(...values);
        return null;
      case 'get': {
        const row = statement.get(...values) as unknown[] | undefined;
        return row === undefined ? null : row.map(encodeValue);
      }
      case 'all':
      case 'values':
        return (statement.all(...values) as unknown as unknown[][]).map((row) => row.map(encodeValue));
    }
  };
  const invoke: Invoke = (command, args) => {
    try {
      switch (command) {
        case 'plugin:sql|load':
          loaded.push(String(args?.db));
          return Promise.resolve(args?.db);
        case 'sql_execute':
          return Promise.resolve(execute(args?.query as WireQuery));
        case 'sql_batch': {
          database.exec('BEGIN');
          try {
            const results = (args?.queries as WireQuery[]).map(execute);
            database.exec('COMMIT');
            return Promise.resolve(results);
          } catch (error) {
            database.exec('ROLLBACK');
            throw error;
          }
        }
        default:
          return Promise.reject(new Error(`No command ${command}.`));
      }
    } catch (error) {
      // Tauri rejects with the command's error, serialized: Mosaic's SQL commands send its message.
      return Promise.reject(error instanceof Error ? error.message : String(error));
    }
  };
  return { invoke, loaded };
}

/** Mosaic's keychain commands (secure_get, secure_set, secure_delete) over a map, or failing with `failure`. */
export function fakeKeychainCommands(failure?: string): Invoke {
  const secrets = new Map<string, string>();
  return (command, args) => {
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    const name = String(args?.name);
    switch (command) {
      case 'secure_get':
        return Promise.resolve(secrets.get(name) ?? null);
      case 'secure_set':
        secrets.set(name, String(args?.secret));
        return Promise.resolve(null);
      case 'secure_delete':
        return Promise.resolve(secrets.delete(name));
      default:
        return Promise.reject(new Error(`No command ${command}.`));
    }
  };
}

/**
 * The Android Storage Access Framework plugin (`plugin:mosaic-vault|…`) over the core's in-memory vault store, for
 * one folder: answering and failing as the Kotlin plugin does.
 */
export function fakeSafPlugin(
  folder: string,
  pickedFolder: string | null = folder,
  store = new MemoryVaultStore(),
): Invoke & { calls: { command: string; args: Record<string, unknown> }[] } {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const answer = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
    calls.push({ command, args });
    if (command === 'plugin:mosaic-vault|pick_folder') {
      return { folder: pickedFolder };
    }
    if (command === 'plugin:mosaic-vault|folder_state') {
      return { state: args.folder === folder ? await store.folderState() : 'no-permission' };
    }
    if (args.folder !== folder) {
      throw new PluginRejection('No permission for this folder.', 'no-permission');
    }
    const path = String(args.path);
    switch (command) {
      case 'plugin:mosaic-vault|read_chunk': {
        const bytes = await store.read(path);
        const offset = Number(args.offset);
        return { content: toBase64(bytes.slice(offset, offset + Number(args.length))) };
      }
      case 'plugin:mosaic-vault|folders':
        return { folders: await store.folders() };
      case 'plugin:mosaic-vault|read':
        return { content: toBase64(await store.read(path)) };
      case 'plugin:mosaic-vault|write':
        await store.write(path, fromBase64(String(args.content)));
        return null;
      case 'plugin:mosaic-vault|list': {
        const entries = await store.list(args.path === undefined ? undefined : path);
        return { entries: entries.map((entry) => ({ ...entry, modifiedAt: entry.modifiedAt.getTime() })) };
      }
      case 'plugin:mosaic-vault|stat': {
        const entry = await store.stat(path);
        return { entry: entry === null ? null : { ...entry, modifiedAt: entry.modifiedAt.getTime() } };
      }
      case 'plugin:mosaic-vault|delete':
        return { deleted: await store.delete(path) };
      case 'plugin:mosaic-vault|move':
        await store.move(String(args.from), String(args.to));
        return null;
      default:
        throw new Error(`No command ${command}.`);
    }
  };
  const invoke: Invoke = async (command, args = {}) => {
    try {
      return await answer(command, args);
    } catch (error) {
      if (error instanceof PluginRejection) {
        throw { message: error.message, code: error.code };
      }
      // A Kotlin plugin's invoke.reject(message, code) reaches the page as { message, code }.
      if (error instanceof VaultFileNotFoundError) {
        throw { message: 'No file at this path.', code: 'not-found' };
      }
      if (error instanceof VaultPathTakenError) {
        throw { message: 'Something is already at this path.', code: 'path-taken' };
      }
      throw { message: error instanceof Error ? error.message : String(error) };
    }
  };
  return Object.assign(invoke, { calls });
}

/** A rejection the Kotlin plugin names with a code. */
class PluginRejection extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * The desktop shell's vault folder commands (vault_folder, choose_vault_folder, forget_vault_folder) in front of
 * `next`: the folder kept is `kept`, and the dialog answers `picked`.
 */
export function fakeVaultFolderCommands(
  next: Invoke,
  { kept = null, picked = { kind: 'cancelled' } }: { kept?: string | null; picked?: Record<string, unknown> } = {},
): Invoke & { kept: () => string | null } {
  let folder = kept;
  const invoke: Invoke = (command, args) => {
    switch (command) {
      case 'vault_folder':
        return Promise.resolve(folder);
      case 'forget_vault_folder':
        folder = null;
        return Promise.resolve(null);
      case 'choose_vault_folder':
        if (picked.kind === 'chosen') {
          folder = String(picked.folder);
        }
        return Promise.resolve(picked);
      default:
        return next(command, args);
    }
  };
  return Object.assign(invoke, { kept: () => folder });
}

/**
 * The shell's remote folder commands (src-tauri/src/remote_folder.rs): the folder kept, what the dialog answers, and the
 * vault folder the page named for the overlap check.
 */
export function fakeRemoteFolderCommands(
  next: Invoke,
  { picked = { kind: 'cancelled' } }: { picked?: Record<string, unknown> } = {},
): Invoke & { kept: () => string | null; vaultNamed: () => unknown } {
  let folder: string | null = null;
  let vaultNamed: unknown = undefined;
  const invoke: Invoke = (command, args) => {
    switch (command) {
      case 'remote_folder':
        return Promise.resolve(folder);
      case 'forget_remote_folder':
        folder = null;
        return Promise.resolve(null);
      case 'choose_remote_folder':
        vaultNamed = (args as { vault?: unknown } | undefined)?.vault;
        if (picked.kind === 'chosen') {
          folder = String(picked.folder);
        }
        return Promise.resolve(picked);
      default:
        return next(command, args);
    }
  };
  return Object.assign(invoke, { kept: () => folder, vaultNamed: () => vaultNamed });
}
