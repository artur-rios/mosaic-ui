import type { SqlExecutor, SqlQuery, SqlResult, SqlRow } from '@mosaic/core';

import type { SqlFailure, SqlRequest, SqlResponse } from './sqlite-engine';

/** The worker that holds the database, as the page talks to it. */
export interface SqlWorkerPort {
  postMessage(request: SqlRequest): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<SqlResponse>) => void): void;
}

/** A failure SQLite reported in the worker, with its name and message. */
export class WorkerSqlError extends Error {
  constructor({ name, message }: SqlFailure) {
    super(message);
    this.name = name;
  }
}

/**
 * The web version's SqlExecutor: each call is a request to the SQLite worker (sqlite.worker.ts), answered by its
 * engine. The worker runs one request at a time, and a batch whole, so a batch is one transaction.
 */
export class WebSqlExecutor implements SqlExecutor {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();

  constructor(private readonly port: SqlWorkerPort) {
    port.addEventListener('message', ({ data }) => {
      const waiting = this.pending.get(data.id);
      if (waiting === undefined) {
        return;
      }
      this.pending.delete(data.id);
      if (data.ok) {
        waiting.resolve(data.result);
      } else {
        waiting.reject(new WorkerSqlError(data.error));
      }
    });
  }

  async run(sql: string, params: readonly unknown[]): Promise<void> {
    await this.query({ sql, params, method: 'run' });
  }

  async all(sql: string, params: readonly unknown[]): Promise<SqlRow[]> {
    return (await this.query({ sql, params, method: 'all' })) as SqlRow[];
  }

  async get(sql: string, params: readonly unknown[]): Promise<SqlRow | undefined> {
    return this.query({ sql, params, method: 'get' });
  }

  async values(sql: string, params: readonly unknown[]): Promise<SqlRow[]> {
    return (await this.query({ sql, params, method: 'values' })) as SqlRow[];
  }

  batch(queries: readonly SqlQuery[]): Promise<SqlResult[]> {
    return this.send<SqlResult[]>((id) => ({ id, kind: 'batch', queries }));
  }

  private query(query: SqlQuery): Promise<SqlResult> {
    return this.send<SqlResult>((id) => ({ id, kind: 'query', query }));
  }

  private send<T>(request: (id: number) => SqlRequest): Promise<T> {
    const id = this.next;
    this.next += 1;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.port.postMessage(request(id));
    });
  }
}
