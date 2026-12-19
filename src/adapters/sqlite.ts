import { pathToFileURL } from "node:url";
import { pathExists } from "./shared.js";

interface SqliteStatement {
  all(): unknown[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteOpener = (location: string) => SqliteDatabase;

let sqliteOpenerPromise: Promise<SqliteOpener | null> | null = null;

// Resolve a read-only SQLite opener lazily so the CLI still loads on runtimes
// without `node:sqlite` (Bun ships `bun:sqlite` instead).
export function loadSqliteOpener(): Promise<SqliteOpener | null> {
  sqliteOpenerPromise ??= (async (): Promise<SqliteOpener | null> => {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      return (location) => new DatabaseSync(location, { readOnly: true });
    } catch {
      // Fall through to Bun.
    }
    try {
      const bunSqliteSpecifier = "bun:sqlite";
      const mod = (await import(bunSqliteSpecifier)) as {
        Database: new (location: string, flags: number) => SqliteDatabase;
      };
      // bun:sqlite reads URIs only with SQLITE_OPEN_URI, so pass the flags SQLite defines.
      const SQLITE_OPEN_READONLY = 0x01;
      const SQLITE_OPEN_URI = 0x40;
      return (location) => new mod.Database(location, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI);
    } catch {
      return null;
    }
  })();
  return sqliteOpenerPromise;
}

/**
 * Without a `-wal` or `-journal` file no write is pending, and opening the
 * database `immutable` keeps SQLite from creating `-wal` and `-shm` files that
 * a read-only connection can never remove. If the harness starts writing during
 * that read, only a checkpoint changes the main file, so a torn read is rare
 * and surfaces as a read warning. While the harness runs, its `-wal` file holds
 * recent writes, so the database opens normally. Node before 22.15 and UNC
 * paths reject the URI, and they also open normally.
 */
export async function openReadOnly(openSqlite: SqliteOpener, dbPath: string): Promise<SqliteDatabase> {
  const pending = (await pathExists(`${dbPath}-wal`)) || (await pathExists(`${dbPath}-journal`));
  if (!pending) {
    try {
      return openSqlite(`${pathToFileURL(dbPath).href}?immutable=1`);
    } catch {
      // Fall through to a plain read-only open.
    }
  }
  return openSqlite(dbPath);
}
