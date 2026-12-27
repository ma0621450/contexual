import { createHash, randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';

@Injectable()
export class ApprovalTokenService {
  mint(): { plaintext: string; hash: string } {
    const plaintext = randomBytes(32).toString('base64url');
    return { plaintext, hash: this.hash(plaintext) };
  }

  hash(plaintext: string): string {
    return createHash('sha256').update(plaintext, 'utf8').digest('hex');
  }

  matches(plaintext: string, expectedHash: string | null | undefined): boolean {
    if (!expectedHash) return false;
    const actual = this.hash(plaintext);
    if (actual.length !== expectedHash.length) return false;
    let mismatch = 0;
    for (let i = 0; i < actual.length; i += 1) {
      mismatch |= actual.charCodeAt(i) ^ expectedHash.charCodeAt(i);
    }
    return mismatch === 0;
  }

  payloadHash(toolName: string, args: Record<string, unknown>): string {
    const canonical = JSON.stringify({
      toolName,
      args: sortDeep(args),
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
  }

  idempotencyKey(input: {
    toolName: string;
    args: Record<string, unknown>;
    keys: string[];
    conversationId?: string | null;
    turnId?: string | null;
  }): string {
    const subset: Record<string, unknown> = {};
    for (const key of input.keys) {
      if (key in input.args) subset[key] = input.args[key];
    }
    const canonical = JSON.stringify({
      toolName: input.toolName,
      args: sortDeep(subset),
      conversationId: input.conversationId ?? null,
      turnId: input.turnId ?? null,
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
  }
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) out[k] = sortDeep(v);
    return out;
  }
  return value;
}
