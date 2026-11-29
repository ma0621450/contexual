import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Readable } from 'stream';
import { fromBuffer, type Entry } from 'yauzl';
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../files/storage.service';
import { writeOrganizationArchive } from './export-archive';
import { ExportFailure, exportObjectKey, safeFileName } from './export-key';
import type { OrganizationExportReader } from './organization-export.source';
import { sanitizeDetails } from './organization-export.source';

describe('organization export archive', () => {
  it('streams organization data and omits secrets, user memories, and unreadied files', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'contexual-export-'));
    const storage = localStorage(dir);
    const source = fixtureSource();
    const byteSize = await writeOrganizationArchive(
      storage,
      'org-a',
      'job-1',
      source,
    );
    const key = exportObjectKey('org-a', 'job-1');
    const zip = await storage.get(key);
    expect(zip.length).toBe(byteSize);

    const entries = await unzip(zip);
    expect(entries.get('README.txt')).toContain('User-scoped memories');
    expect(JSON.parse(entries.get('organization.json') ?? '{}')).toMatchObject({
      name: 'Acme',
      slug: 'acme',
    });
    const conversation = JSON.parse(
      entries.get('conversations/chat-1.json') ?? '{}',
    ) as {
      conversation: { isShared: boolean };
      messages: Array<{ id: string; parentId: string | null; content: string }>;
    };
    expect(conversation.conversation.isShared).toBe(true);
    expect(conversation.messages.map((message) => message.parentId)).toEqual([
      null,
      'message-1',
    ]);
    expect(entries.get('memories/organization-memories.json')).toContain(
      'ORG_MEMORY',
    );
    expect(entries.get('memories/organization-memories.json')).not.toContain(
      'SECRET_USER_MEMORY',
    );
    expect(entries.get('files/objects/file-1/brief.txt')).toBe('file-bytes');
    const files = JSON.parse(entries.get('files/index.json') ?? '{}') as {
      included: Array<{ id: string }>;
      skipped: Array<{ id: string; reason: string }>;
    };
    expect(files.included.map((file) => file.id)).toEqual(['file-1']);
    expect(files.skipped).toEqual([
      expect.objectContaining({ id: 'file-2', reason: 'not_ready' }),
    ]);
    expect(entries.get('usage/logs.jsonl')).toContain('"promptTokens":3');
    expect(entries.get('audit/logs.jsonl')).toContain('visible-audit');
    const packed = [...entries.values()].join('\n');
    expect(packed).not.toContain('SECRET_CIPHERTEXT');
    expect(packed).not.toContain('SECRET_INVITE_TOKEN');
    expect(packed).not.toContain('SECRET_SHARE_TOKEN');
    expect(packed).not.toContain('SECRET_AUDIT_TOKEN');
    expect(packed).not.toContain('clean/org-a');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('removes a partial archive when a source file cannot be read', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'contexual-export-fail-'));
    const storage = localStorage(dir);
    const source = fixtureSource();
    source.openFile = () =>
      Promise.reject(new ExportFailure('source_file_missing'));
    await expect(
      writeOrganizationArchive(storage, 'org-a', 'job-1', source),
    ).rejects.toBeInstanceOf(ExportFailure);
    await expect(
      storage.exists(exportObjectKey('org-a', 'job-1')),
    ).resolves.toBe(false);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('rejects unsafe filenames and secret audit keys', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('..')).toBe('file');
    expect(
      sanitizeDetails({
        kept: 'visible-audit',
        shareToken: 'SECRET_AUDIT_TOKEN',
        nested: { apiKeyCiphertext: 'SECRET_CIPHERTEXT' },
      }),
    ).toEqual({ kept: 'visible-audit', nested: {} });
  });
});

function localStorage(dir: string) {
  return new StorageService({
    get: (key: string) => (key === 'LOCAL_UPLOAD_DIR' ? dir : undefined),
  } as ConfigService);
}

function fixtureSource(): OrganizationExportReader {
  return {
    organization: () =>
      Promise.resolve({
        profile: { name: 'Acme', slug: 'acme' },
        settings: { publicSharingPolicy: 'ENABLED' },
      }),
    members: () =>
      list([{ userId: 'user-1', email: 'owner@example.com', role: 'ADMIN' }]),
    invites: () =>
      list([
        { email: 'invite@example.com', role: 'MEMBER', status: 'PENDING' },
      ]),
    providers: () =>
      list([{ provider: 'OPENAI', connected: true, defaultModel: 'gpt-test' }]),
    folders: () =>
      list([{ id: 'folder-1', name: 'Launch', fileIds: ['file-1'] }]),
    conversations: () =>
      list([
        {
          index: { id: 'chat-1', title: 'Launch plan', isShared: true },
          detail: {
            id: 'chat-1',
            userId: 'user-2',
            title: 'Launch plan',
            provider: 'OPENAI',
            model: 'gpt-test',
            folderId: 'folder-1',
            pinnedAt: null,
            instructions: 'Be brief',
            isShared: true,
            shareExpiresAt: null,
            activeLeafId: 'message-2',
            webSearchEnabled: false,
            isArchived: false,
            lastActivityAt: '2026-11-24T00:00:00.000Z',
            createdAt: '2026-11-24T00:00:00.000Z',
            updatedAt: '2026-11-24T00:00:00.000Z',
          },
        },
      ]),
    messages: () =>
      list([
        {
          id: 'message-1',
          parentId: null,
          role: 'USER',
          content: 'Hello',
          metadata: null,
          attachmentFileIds: ['file-1'],
        },
        {
          id: 'message-2',
          parentId: 'message-1',
          role: 'ASSISTANT',
          content: 'Hi',
          metadata: { compareSlot: 0 },
          attachmentFileIds: [],
        },
      ]),
    memories: () =>
      list([{ id: 'memory-1', scope: 'ORGANIZATION', content: 'ORG_MEMORY' }]),
    files: () =>
      list([
        {
          id: 'file-1',
          filename: 'brief.txt',
          mimeType: 'text/plain',
          detectedMimeType: 'text/plain',
          sizeBytes: 10,
          createdAt: '2026-11-24T00:00:00.000Z',
          processingStatus: 'READY',
          uploadedById: 'user-1',
          includeBytes: true,
        },
        {
          id: 'file-2',
          filename: 'pending.txt',
          mimeType: 'text/plain',
          detectedMimeType: null,
          sizeBytes: 4,
          createdAt: '2026-11-24T00:00:00.000Z',
          processingStatus: 'PENDING_SCAN',
          uploadedById: 'user-1',
          includeBytes: false,
        },
      ]),
    openFile: () => Promise.resolve(Readable.from([Buffer.from('file-bytes')])),
    usageSummary: () => Promise.resolve({ logCount: 1, promptTokens: 3 }),
    usageLogs: () =>
      list([{ id: 'usage-1', promptTokens: 3, userId: 'user-1' }]),
    auditLogs: () =>
      list([
        {
          id: 'audit-1',
          action: 'member.removed',
          details: { kept: 'visible-audit' },
        },
      ]),
  };
}

async function* list<T>(values: T[]): AsyncIterable<T> {
  for (const value of values) yield await Promise.resolve(value);
}

function unzip(buffer: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zipfile) => {
      if (error || !zipfile) {
        reject(error ?? new Error('zip missing'));
        return;
      }
      const entries = new Map<string, string>();
      zipfile.on('entry', (entry: Entry) => {
        if (entry.fileName.endsWith('/')) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            reject(streamError ?? new Error('entry stream missing'));
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            zipfile.readEntry();
          });
          stream.on('error', reject);
        });
      });
      zipfile.on('end', () => resolve(entries));
      zipfile.on('error', reject);
      zipfile.readEntry();
    });
  });
}
