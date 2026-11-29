import { BadRequestException } from '@nestjs/common';
import {
  RETENTION_DAY_OPTIONS,
  assertRetentionDays,
  isStricterRetention,
  parseRetentionQuery,
  retentionBackoffMs,
  retentionCutoff,
} from './retention.policy';

describe('retention policy', () => {
  const now = new Date('2026-11-23T00:00:00.000Z');

  it('accepts only the supported periods and never', () => {
    expect(() =>
      assertRetentionDays(null, 'Conversation retention'),
    ).not.toThrow();
    for (const days of RETENTION_DAY_OPTIONS) {
      expect(() => assertRetentionDays(days, 'File retention')).not.toThrow();
      expect(retentionCutoff(days, now)?.toISOString()).toBe(
        new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString(),
      );
    }
    expect(retentionCutoff(null, now)).toBeNull();
    expect(() => assertRetentionDays(15, 'Conversation retention')).toThrow(
      BadRequestException,
    );
    expect(() => assertRetentionDays(1.5, 'File retention')).toThrow(
      BadRequestException,
    );
  });

  it('parses preview query values', () => {
    expect(
      parseRetentionQuery(undefined, 'Conversation retention'),
    ).toBeUndefined();
    expect(parseRetentionQuery('null', 'Conversation retention')).toBeNull();
    expect(parseRetentionQuery('30', 'File retention')).toBe(30);
    expect(() => parseRetentionQuery('10', 'File retention')).toThrow(
      BadRequestException,
    );
  });

  it('detects a shorter retention period', () => {
    expect(isStricterRetention(null, null)).toBe(false);
    expect(isStricterRetention(30, null)).toBe(false);
    expect(isStricterRetention(null, 365)).toBe(true);
    expect(isStricterRetention(90, 30)).toBe(true);
    expect(isStricterRetention(30, 90)).toBe(false);
  });

  it('backs off and stays within one hour', () => {
    expect(retentionBackoffMs(1)).toBe(5_000);
    expect(retentionBackoffMs(2)).toBe(10_000);
    expect(retentionBackoffMs(20)).toBe(60 * 60_000);
  });
});
