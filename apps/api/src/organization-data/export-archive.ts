import { Readable } from 'stream';
import archiver from 'archiver';
import type { Archiver } from 'archiver';
import type { StorageService } from '../files/storage.service';
import {
  EXPORT_README,
  ExportFailure,
  archiveFilePath,
  exportObjectKey,
} from './export-key';
import type { OrganizationExportReader } from './organization-export.source';

export async function writeOrganizationArchive(
  storage: StorageService,
  organizationId: string,
  jobId: string,
  source: OrganizationExportReader,
  signal?: AbortSignal,
): Promise<number> {
  const key = exportObjectKey(organizationId, jobId);
  const archive = archiver('zip', { zlib: { level: 6 } });
  const upload = storage.putStream(key, archive, 'application/zip');
  try {
    await writeEntries(archive, source, signal);
    throwIfAborted(signal);
    await archive.finalize();
    return await upload;
  } catch (error) {
    try {
      archive.abort();
      archive.destroy();
    } catch {
      // The archive stream is already closed.
    }
    await upload.catch(() => undefined);
    await storage.remove(key).catch(() => undefined);
    if (error instanceof ExportFailure) throw error;
    throw new ExportFailure('export_failed');
  }
}

async function writeEntries(
  archive: Archiver,
  source: OrganizationExportReader,
  signal?: AbortSignal,
) {
  const organization = await source.organization();
  throwIfAborted(signal);
  await addBuffer(archive, 'README.txt', Buffer.from(EXPORT_README));
  await addBuffer(
    archive,
    'organization.json',
    Buffer.from(JSON.stringify(organization.profile)),
  );
  await addJsonArray(archive, 'members.json', source.members());
  await addJsonArray(archive, 'invites.json', source.invites());
  await addBuffer(
    archive,
    'settings/providers.json',
    Buffer.from(JSON.stringify(await collect(source.providers()))),
  );
  await addBuffer(
    archive,
    'settings/sharing-and-retention.json',
    Buffer.from(JSON.stringify(organization.settings)),
  );
  await addJsonArray(archive, 'folders/folders.json', source.folders());

  const conversationIndex: unknown[] = [];
  for await (const conversation of source.conversations()) {
    throwIfAborted(signal);
    conversationIndex.push(conversation.index);
    await addStream(
      archive,
      `conversations/${conversation.detail.id}.json`,
      Readable.from(conversationDocument(conversation.detail, source)),
    );
  }
  await addBuffer(
    archive,
    'conversations/index.json',
    Buffer.from(JSON.stringify(conversationIndex)),
  );
  await addJsonArray(
    archive,
    'memories/organization-memories.json',
    source.memories(),
  );

  const included: unknown[] = [];
  const skipped: unknown[] = [];
  for await (const file of source.files()) {
    throwIfAborted(signal);
    if (!file.includeBytes) {
      skipped.push({
        id: file.id,
        filename: file.filename,
        processingStatus: file.processingStatus,
        reason: 'not_ready',
      });
      continue;
    }
    included.push({
      id: file.id,
      filename: file.filename,
      mimeType: file.mimeType,
      detectedMimeType: file.detectedMimeType,
      sizeBytes: file.sizeBytes,
      createdAt: file.createdAt,
      processingStatus: file.processingStatus,
      uploadedById: file.uploadedById,
      archivePath: archiveFilePath(file.id, file.filename),
    });
  }
  await addBuffer(
    archive,
    'files/index.json',
    Buffer.from(JSON.stringify({ included, skipped })),
  );
  for (const file of included) {
    throwIfAborted(signal);
    const entry = file as { id: string; archivePath: string };
    await addStream(
      archive,
      entry.archivePath,
      await source.openFile(entry.id),
    );
  }

  await addBuffer(
    archive,
    'usage/summary.json',
    Buffer.from(JSON.stringify(await source.usageSummary())),
  );
  await addStream(
    archive,
    'usage/logs.jsonl',
    Readable.from(jsonLines(source.usageLogs())),
  );
  await addStream(
    archive,
    'audit/logs.jsonl',
    Readable.from(jsonLines(source.auditLogs())),
  );
}

async function* conversationDocument(
  detail: { id: string },
  source: OrganizationExportReader,
) {
  yield `{"conversation":${JSON.stringify(detail)},"messages":[`;
  let first = true;
  for await (const message of source.messages(detail.id)) {
    yield `${first ? '' : ','}${JSON.stringify(message)}`;
    first = false;
  }
  yield ']}';
}

async function* jsonLines(rows: AsyncIterable<unknown>) {
  for await (const row of rows) {
    yield `${JSON.stringify(row)}\n`;
  }
}

async function addJsonArray(
  archive: Archiver,
  name: string,
  rows: AsyncIterable<unknown>,
) {
  await addStream(
    archive,
    name,
    Readable.from(
      (async function* () {
        yield '[';
        let first = true;
        for await (const row of rows) {
          yield `${first ? '' : ','}${JSON.stringify(row)}`;
          first = false;
        }
        yield ']';
      })(),
    ),
  );
}

async function collect(rows: AsyncIterable<unknown>) {
  const values: unknown[] = [];
  for await (const row of rows) values.push(row);
  return values;
}

function addBuffer(archive: Archiver, name: string, body: Buffer) {
  assertEntryName(name);
  return addStream(archive, name, Readable.from([body]));
}

function addStream(archive: Archiver, name: string, body: Readable) {
  assertEntryName(name);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: ExportFailure) => {
      if (settled) return;
      settled = true;
      archive.off('error', onArchiveError);
      archive.off('entry', onEntry);
      body.off('error', onBodyError);
      if (error) {
        body.destroy();
        reject(error);
        return;
      }
      resolve();
    };
    const onArchiveError = () => {
      finish(new ExportFailure('export_failed'));
    };
    const onBodyError = () => {
      finish(new ExportFailure('source_file_unreadable'));
    };
    const onEntry = () => finish();
    archive.once('error', onArchiveError);
    archive.once('entry', onEntry);
    body.once('error', onBodyError);
    archive.append(body, { name });
  });
}

function assertEntryName(name: string) {
  if (
    name.startsWith('/') ||
    name.includes('\\') ||
    name.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new ExportFailure('invalid_entry_name');
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new ExportFailure('export_failed');
}
