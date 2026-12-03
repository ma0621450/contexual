import { Injectable } from '@nestjs/common';
import { promises as dns } from 'node:dns';

export interface DomainDnsLookup {
  resolveTxt(hostname: string): Promise<string[]>;
}

const LOOKUP_TIMEOUT_MS = 5_000;

@Injectable()
export class NodeDomainDnsLookup implements DomainDnsLookup {
  async resolveTxt(hostname: string): Promise<string[]> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const records = await Promise.race([
        dns.resolveTxt(hostname),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error('DNS lookup timed out');
            (error as { code?: string }).code = 'ETIMEOUT';
            reject(error);
          }, LOOKUP_TIMEOUT_MS);
        }),
      ]);
      return records.map((chunks) => chunks.join(''));
    } catch {
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
