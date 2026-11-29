export class ExportFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ExportFailure';
  }
}

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;

export function assertIdentifier(value: string): void {
  if (!IDENTIFIER.test(value)) {
    throw new ExportFailure('invalid_storage_key');
  }
}

export function exportObjectKey(organizationId: string, jobId: string): string {
  assertIdentifier(organizationId);
  assertIdentifier(jobId);
  return `exports/${organizationId}/${jobId}.zip`;
}

export function assertExportObjectKey(
  key: string,
  organizationId: string,
  jobId: string,
): void {
  if (key !== exportObjectKey(organizationId, jobId)) {
    throw new ExportFailure('invalid_storage_key');
  }
}

export function assertOwnedFileKey(key: string, organizationId: string): void {
  assertIdentifier(organizationId);
  const prefixes = [
    `clean/${organizationId}/`,
    `quarantine/${organizationId}/`,
  ];
  if (!prefixes.some((prefix) => key.startsWith(prefix))) {
    throw new ExportFailure('invalid_storage_key');
  }
  if (
    key.includes('\\') ||
    key.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new ExportFailure('invalid_storage_key');
  }
}

export function safeFileName(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/^\.+/g, '')
    .slice(0, 120);
  return cleaned || 'file';
}

export function archiveFilePath(fileId: string, filename: string): string {
  assertIdentifier(fileId);
  return `files/objects/${fileId}/${safeFileName(filename)}`;
}

export function exportDownloadHeaders(
  byteSize: bigint | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="organization-export.zip"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (byteSize !== null && byteSize <= BigInt(Number.MAX_SAFE_INTEGER)) {
    headers['Content-Length'] = byteSize.toString();
  }
  return headers;
}

export const EXPORT_README = `Promplex organization export
This archive contains organization-owned records for one workspace.

Included:
- Organization profile, members, and invites
- Provider configuration without API keys
- Sharing and retention settings
- Every conversation in the organization, including messages
- Organization-scoped memories
- Original files whose processing status is READY
- Usage logs and organization audit logs

Excluded:
- Passwords, session tokens, invitation tokens, and email proof hashes
- Provider API keys, ciphertext, and encryption material
- Conversation share tokens
- User-scoped memories. Those can contain a member's personal context and are not included until a separate privacy decision is made.
- Files that are not READY. Each skipped file is listed in files/index.json with a reason.
- Storage keys, embeddings, extracted text, and internal processing errors
- In-flight usage reservations, email outbox messages, and platform staff records

The archive is private and expires.
`;
