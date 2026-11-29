import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Readable } from 'stream';
import { ConfigService } from '@nestjs/config';
import { StorageService } from './storage.service';

describe('StorageService local deletion', () => {
  it('removes a local object and ignores an object that is already gone', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'contexual-retention-'));
    const storage = new StorageService({
      get: (key: string) => (key === 'LOCAL_UPLOAD_DIR' ? dir : undefined),
    } as ConfigService);
    const key = 'clean/org-1/file-1';
    await storage.put(key, Buffer.from('brief'), 'text/plain');
    expect(await fs.readFile(join(dir, key), 'utf8')).toBe('brief');

    await storage.remove(key);
    await expect(fs.access(join(dir, key))).rejects.toThrow();
    await expect(storage.remove(key)).resolves.toBeUndefined();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('streams a private local object and rejects keys that leave the root', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'contexual-export-storage-'));
    const storage = new StorageService({
      get: (key: string) => (key === 'LOCAL_UPLOAD_DIR' ? dir : undefined),
    } as ConfigService);
    const key = 'exports/org-1/job-1.zip';
    const byteSize = await storage.putStream(
      key,
      Readable.from([Buffer.from('zip-bytes')]),
      'application/zip',
    );
    expect(byteSize).toBe(9);
    const stream = await storage.openRead(key);
    const streamed = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
    expect(streamed.toString('utf8')).toBe('zip-bytes');
    await expect(storage.exists(key)).resolves.toBe(true);
    await expect(
      storage.putStream(
        'exports/../outside.zip',
        Readable.from([Buffer.from('nope')]),
        'application/zip',
      ),
    ).rejects.toThrow('Invalid storage key');
    await expect(fs.access(join(dir, '..', 'outside.zip'))).rejects.toThrow();
    await fs.rm(dir, { recursive: true, force: true });
  });
});
