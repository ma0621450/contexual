import {
  emailHost,
  hostsMatch,
  normalizeOrganizationDomain,
  txtRecordMatches,
} from './domain-name';

describe('normalizeOrganizationDomain', () => {
  it('accepts a company domain and ignores case and a trailing dot', () => {
    const result = normalizeOrganizationDomain(' Company.COM. ');
    expect(result).toEqual({ ok: true, domain: 'company.com' });
  });

  it('stores international domains in punycode', () => {
    const result = normalizeOrganizationDomain('münchen.de');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.domain).toBe('xn--mnchen-3ya.de');
  });

  it.each([
    ['', 'Enter a company domain.'],
    ['person@company.com', 'without an email'],
    ['company.com/path', 'without an email'],
    ['10.1.2.3', 'IP address'],
    ['www.company.com', 'instead of www'],
    ['gmail.com', 'Public email'],
    ['localhost', 'cannot be used'],
    ['foo.test', 'cannot be used'],
    ['example.com', 'cannot be used'],
    ['company', 'full domain'],
  ])('rejects %s', (input, message) => {
    const result = normalizeOrganizationDomain(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });
});

describe('email host matching', () => {
  it('matches only the exact host after @', () => {
    expect(emailHost('Person@Eng.Company.com')).toBe('eng.company.com');
    expect(hostsMatch('person@eng.company.com', 'company.com')).toBe(false);
    expect(hostsMatch('person@company.com', 'company.com')).toBe(true);
    expect(emailHost('not-an-email')).toBeNull();
  });
});

describe('txtRecordMatches', () => {
  it('requires the full record and ignores a different length', () => {
    expect(
      txtRecordMatches(['promplex-verify=abc'], 'promplex-verify=abc'),
    ).toBe(true);
    expect(
      txtRecordMatches(['promplex-verify=abcd'], 'promplex-verify=abc'),
    ).toBe(false);
    expect(txtRecordMatches(['other'], 'promplex-verify=abc')).toBe(false);
  });
});
