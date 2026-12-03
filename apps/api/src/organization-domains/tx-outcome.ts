import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@contexual/database';

export type AuditIntent = {
  action: string;
  details: Prisma.InputJsonValue;
};

export type TxOutcome<T> =
  | { ok: true; value: T; audit?: AuditIntent }
  | {
      ok: false;
      httpStatus: 400 | 403 | 404 | 409;
      message: string;
      audit?: AuditIntent;
    };

export function settle<T = never>(result: TxOutcome<T>): T {
  if (result.ok) return result.value;
  if (result.httpStatus === 400) throw new BadRequestException(result.message);
  if (result.httpStatus === 403) throw new ForbiddenException(result.message);
  if (result.httpStatus === 404) throw new NotFoundException(result.message);
  throw new ConflictException(result.message);
}
