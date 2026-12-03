import { promises as dns } from 'node:dns';
import { NodeDomainDnsLookup } from './domain-dns.lookup';

jest.mock('node:dns', () => ({
  promises: {
    resolveTxt: jest.fn(),
  },
}));

const resolveTxt = dns.resolveTxt as jest.MockedFunction<typeof dns.resolveTxt>;

describe('NodeDomainDnsLookup', () => {
  it('joins TXT chunks', async () => {
    resolveTxt.mockResolvedValue([['promplex-verify=', 'token']]);
    await expect(
      new NodeDomainDnsLookup().resolveTxt('_promplex-verify.company.com'),
    ).resolves.toEqual(['promplex-verify=token']);
  });

  it('returns no records when the resolver fails', async () => {
    resolveTxt.mockRejectedValue(
      Object.assign(new Error('not found'), { code: 'ENOTFOUND' }),
    );
    await expect(
      new NodeDomainDnsLookup().resolveTxt('missing.example'),
    ).resolves.toEqual([]);
  });

  it('returns no records when the lookup times out', async () => {
    jest.useFakeTimers();
    resolveTxt.mockReturnValue(new Promise(() => undefined));
    const pending = new NodeDomainDnsLookup().resolveTxt(
      '_promplex-verify.company.com',
    );
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toEqual([]);
    jest.useRealTimers();
  });
});
