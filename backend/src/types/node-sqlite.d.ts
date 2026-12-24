// Minimal types for Node's built-in SQLite (node:sqlite, Node 22.5+). The installed
// @types/node (v20) does not include them yet.
declare module 'node:sqlite' {
  type SQLValue = string | number | bigint | null | Uint8Array;

  export interface StatementSync {
    run(...params: SQLValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    get(...params: SQLValue[]): Record<string, SQLValue> | undefined;
    all(...params: SQLValue[]): Record<string, SQLValue>[];
  }

  export class DatabaseSync {
    constructor(path: string, options?: { open?: boolean });
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
