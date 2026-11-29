import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

/**
 * `prisma generate` never connects. A placeholder lets `npm install` finish
 * before a local `.env` exists. Migrate, push, and status still require
 * DATABASE_URL and fail with Prisma's missing-variable error when it is unset.
 */
function databaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return env('DATABASE_URL');
  }

  if (process.argv.includes('generate')) {
    return 'postgresql://postgres:postgres@127.0.0.1:5432/contexual_dev';
  }

  return env('DATABASE_URL');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: databaseUrl(),
  },
});
