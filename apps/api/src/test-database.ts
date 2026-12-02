import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Integration tests use `contexual_test` on the same PostgreSQL server as the
 * configured development URL. Development and compose workers keep reading
 * the development database, so they cannot claim rows these tests insert.
 * Set TEST_DATABASE_URL only when that URL names a different database.
 */
export const TEST_DATABASE_NAME = 'contexual_test';

export function loadTestDatabaseUrl(): string | undefined {
  const configured = readConfiguredDatabaseUrl();
  if (!configured) return undefined;
  const explicit = process.env.TEST_DATABASE_URL?.trim();
  const testUrl =
    explicit || replaceDatabaseName(configured, TEST_DATABASE_NAME);
  const configuredName = databaseName(configured);
  const testName = databaseName(testUrl);
  if (testName === configuredName && configuredName !== TEST_DATABASE_NAME) {
    throw new Error(
      'Refusing to run integration tests against the development database',
    );
  }
  process.env.DATABASE_URL = testUrl;
  return testUrl;
}

function readConfiguredDatabaseUrl(): string | undefined {
  const fromEnv = process.env.DATABASE_URL?.trim();
  if (fromEnv && databaseName(fromEnv) !== TEST_DATABASE_NAME) return fromEnv;
  if (fromEnv) return fromEnv;
  for (const path of [
    join(__dirname, '../../../packages/database/.env'),
    join(__dirname, '../../.env'),
  ]) {
    const parsed = readDatabaseUrl(path);
    if (parsed) return parsed;
  }
  return undefined;
}

function readDatabaseUrl(path: string): string | undefined {
  try {
    const envFile = readFileSync(path, 'utf8');
    const match = envFile.match(/^DATABASE_URL="?([^"\r\n]+)"?/m);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function replaceDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

function databaseName(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}
