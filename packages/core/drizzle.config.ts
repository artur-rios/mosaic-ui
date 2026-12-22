// drizzle-kit: `npm run db:generate --workspace @mosaic/core` writes a migration for each schema change into
// src/storage/migrations, which the record store bundles and applies at start (src/storage/migrations.ts).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/storage/schema.ts',
  out: './src/storage/migrations',
});
