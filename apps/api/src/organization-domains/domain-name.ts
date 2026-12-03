import { timingSafeEqual } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { PUBLIC_EMAIL_DOMAINS } from './public-email-domains';

export type DomainNameResult =
  | { ok: true; domain: string }
  | { ok: false; message: string };

const SPECIAL_USE = new Set([
  'localhost',
  'local',
  'invalid',
  'test',
  'example',
  'onion',
]);

const EXAMPLE_APEX = new Set(['example.com', 'example.net', 'example.org']);

export function normalizeOrganizationDomain(input: string): DomainNameResult {
  const hostname = normalizeHostname(input);
  if (!hostname.ok) return hostname;
  const domain = hostname.domain;

  if (isIpLiteral(domain)) {
    return { ok: false, message: 'Enter a domain name, not an IP address.' };
  }
  if (domain.startsWith('www.')) {
    return {
      ok: false,
      message: 'Use the email domain, such as company.com, instead of www.',
    };
  }
  if (isSpecialUse(domain)) {
    return {
      ok: false,
      message: 'That domain cannot be used for organization access.',
    };
  }
  if (domain.split('.').length < 2) {
    return { ok: false, message: 'Enter a full domain such as company.com.' };
  }
  if (PUBLIC_EMAIL_DOMAINS.has(domain)) {
    return {
      ok: false,
      message:
        'Public email providers cannot be used as an organization domain.',
    };
  }
  return { ok: true, domain };
}

/** Host after @, without the public-provider rejection used when claiming a domain. */
export function emailHost(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at !== email.indexOf('@') || at === email.length - 1) {
    return null;
  }
  const hostname = normalizeHostname(email.slice(at + 1));
  return hostname.ok ? hostname.domain : null;
}

export function hostsMatch(email: string, domain: string): boolean {
  return emailHost(email) === domain;
}

export function txtRecordMatches(records: string[], expected: string): boolean {
  const expectedBytes = Buffer.from(expected);
  return records.some((record) => {
    const actual = Buffer.from(record);
    if (actual.length !== expectedBytes.length) return false;
    return timingSafeEqual(actual, expectedBytes);
  });
}

function normalizeHostname(
  input: string,
): { ok: true; domain: string } | { ok: false; message: string } {
  let value = input.trim().toLowerCase();
  if (value.endsWith('.')) value = value.slice(0, -1);
  if (!value) return { ok: false, message: 'Enter a company domain.' };
  if (/[\s/@:\\*?#]/.test(value) || value.includes('..')) {
    return {
      ok: false,
      message:
        'Enter a domain such as company.com, without an email address or path.',
    };
  }

  const ascii = domainToASCII(value);
  if (!ascii || ascii.includes('..') || ascii.startsWith('.')) {
    return { ok: false, message: 'Enter a valid domain.' };
  }
  if (ascii.length > 253) {
    return { ok: false, message: 'That domain is too long.' };
  }

  const labels = ascii.split('.');
  if (labels.some((label) => !isHostnameLabel(label))) {
    return { ok: false, message: 'Enter a valid domain.' };
  }
  return { ok: true, domain: ascii };
}

function isHostnameLabel(label: string): boolean {
  if (label.length < 1 || label.length > 63) return false;
  if (label.startsWith('-') || label.endsWith('-')) return false;
  return /^[a-z0-9-]+$/.test(label);
}

function isIpLiteral(domain: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(domain)) return true;
  return domain.includes(':');
}

function isSpecialUse(domain: string): boolean {
  if (SPECIAL_USE.has(domain) || EXAMPLE_APEX.has(domain)) return true;
  const labels = domain.split('.');
  const tld = labels[labels.length - 1] ?? '';
  if (SPECIAL_USE.has(tld)) return true;
  return [...SPECIAL_USE].some((name) => domain.endsWith(`.${name}`));
}
