import { BadRequestException } from '@nestjs/common';

export const RETENTION_DAY_OPTIONS = [30, 60, 90, 180, 365] as const;

export type RetentionDays = (typeof RETENTION_DAY_OPTIONS)[number] | null;

const DAY_MS = 24 * 60 * 60 * 1000;

export function assertRetentionDays(
  value: number | null,
  label: string,
): asserts value is RetentionDays {
  if (value === null) return;
  if (
    !Number.isInteger(value) ||
    !RETENTION_DAY_OPTIONS.includes(
      value as (typeof RETENTION_DAY_OPTIONS)[number],
    )
  ) {
    throw new BadRequestException(
      `${label} must be never or one of 30, 60, 90, 180, or 365 days`,
    );
  }
}

export function retentionCutoff(
  days: number | null,
  now = new Date(),
): Date | null {
  if (days === null) return null;
  return new Date(now.getTime() - days * DAY_MS);
}

/** A shorter number, or a number replacing "never", deletes data sooner. */
export function isStricterRetention(
  current: number | null,
  next: number | null,
): boolean {
  if (next === null) return false;
  if (current === null) return true;
  return next < current;
}

export function parseRetentionQuery(
  value: unknown,
  label: string,
): RetentionDays | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === 'null' || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  assertRetentionDays(parsed, label);
  return parsed;
}

export function retentionBackoffMs(attempt: number): number {
  return Math.min(60 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}
