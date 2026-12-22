import { MigrationMissingError } from './errors';
import journal from './migrations/meta/_journal.json';

// drizzle-kit writes each migration as a SQL file listed in meta/_journal.json. They are bundled into the build
// as data, not read from disk at start: the web version has no disk, and the CLI's single executable carries
// only its own bundle. Vite (the app, the CLI's bundle, Vitest) inlines the files below at build time.
const files = import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true });

export interface BundledMigration {
  /** drizzle-kit's name for it, such as `0000_app_setting`. */
  tag: string;
  /** The journal's `when`: when drizzle-kit made it, in milliseconds. Orders the migrations. */
  createdAt: number;
  /** The file's text, whose SHA-256 the migrations table records, as Drizzle's own migrator does. */
  sql: string;
  /** The file split at drizzle-kit's statement breakpoints, run one by one. */
  statements: string[];
}

interface Journal {
  entries: readonly { when: number; tag: string }[];
}

const BREAKPOINT = '--> statement-breakpoint';

/** The journal's migrations, each with its SQL from `sqlFiles` (keyed `./migrations/<tag>.sql`). */
export function readMigrations(source: Journal, sqlFiles: Readonly<Record<string, string>>): BundledMigration[] {
  return source.entries.map(({ when, tag }) => {
    const sql = sqlFiles[`./migrations/${tag}.sql`];
    if (sql === undefined) {
      throw new MigrationMissingError(tag);
    }
    return { tag, createdAt: when, sql, statements: sql.split(BREAKPOINT) };
  });
}

export const bundledMigrations: readonly BundledMigration[] = readMigrations(journal, files);
