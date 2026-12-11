import { createReadStream, createWriteStream, promises as fs } from 'fs';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

@Injectable()
export class StorageService {
  private readonly bucket: string | null;
  private readonly localRoot: string;
  private readonly s3: S3Client | null;

  constructor(config: ConfigService) {
    this.bucket = config.get<string>('S3_BUCKET') || null;
    this.localRoot =
      config.get<string>('LOCAL_UPLOAD_DIR') || join(process.cwd(), '.uploads');
    this.s3 = this.bucket
      ? new S3Client({
          region: config.get<string>('S3_REGION') || 'auto',
          endpoint: config.get<string>('S3_ENDPOINT') || undefined,
          forcePathStyle: config.get<string>('S3_FORCE_PATH_STYLE') === 'true',
          credentials:
            config.get<string>('S3_ACCESS_KEY_ID') &&
            config.get<string>('S3_SECRET_ACCESS_KEY')
              ? {
                  accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY_ID'),
                  secretAccessKey: config.getOrThrow<string>(
                    'S3_SECRET_ACCESS_KEY',
                  ),
                }
              : undefined,
        })
      : null;
  }

  async checkReady(): Promise<void> {
    if (this.s3 && this.bucket) return;
    await fs.mkdir(this.localRoot, { recursive: true });
    await fs.access(this.localRoot);
  }

  async put(key: string, body: Buffer, contentType: string) {
    if (this.s3 && this.bucket) {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
      return;
    }

    const path = join(this.localRoot, key);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, body);
  }

  async putQuarantine(
    organizationId: string,
    objectId: string,
    body: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = `quarantine/${organizationId}/${objectId}`;
    await this.put(key, body, contentType);
    return key;
  }

  async putClientQuarantine(
    organizationId: string,
    clientId: string,
    objectId: string,
    body: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = `quarantine/${organizationId}/clients/${clientId}/${objectId}`;
    await this.put(key, body, contentType);
    return key;
  }

  async promote(
    sourceKey: string,
    organizationId: string,
    objectId: string,
    contentType: string,
  ): Promise<string> {
    const clientMatch = sourceKey.match(/\/clients\/([^/]+)\//);
    const destinationKey = clientMatch
      ? `clean/${organizationId}/clients/${clientMatch[1]}/${objectId}`
      : `clean/${organizationId}/${objectId}`;
    if (sourceKey === destinationKey) return destinationKey;

    if (this.s3 && this.bucket) {
      await this.s3.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          CopySource: encodeURIComponent(`${this.bucket}/${sourceKey}`).replace(
            /%2F/g,
            '/',
          ),
          Key: destinationKey,
          ContentType: contentType,
          MetadataDirective: 'REPLACE',
        }),
      );
      return destinationKey;
    }

    const sourcePath = join(this.localRoot, sourceKey);
    const destinationPath = join(this.localRoot, destinationKey);
    await fs.mkdir(dirname(destinationPath), { recursive: true });
    await fs.copyFile(sourcePath, destinationPath);
    return destinationKey;
  }

  async get(key: string): Promise<Buffer> {
    if (this.s3 && this.bucket) {
      const response = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (!response.Body) return Buffer.alloc(0);
      return Buffer.from(await response.Body.transformToByteArray());
    }

    return fs.readFile(join(this.localRoot, key));
  }

  async remove(key: string) {
    if (this.s3 && this.bucket) {
      await this.s3.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return;
    }

    await fs.rm(join(this.localRoot, key), { force: true });
  }

  /**
   * Streams an object. Callers that export large files must use this instead
   * of `get`, which buffers the whole object.
   */
  async openRead(key: string): Promise<Readable> {
    if (this.s3 && this.bucket) {
      const response = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      const body = response.Body;
      if (!body || typeof (body as { pipe?: unknown }).pipe !== 'function') {
        throw Object.assign(new Error('Storage object is unreadable'), {
          code: 'ENOENT',
        });
      }
      return body as Readable;
    }

    return createReadStream(this.localPath(key));
  }

  /** Private write. No public ACL is set for either backend. */
  async putStream(
    key: string,
    body: Readable,
    contentType: string,
  ): Promise<number> {
    if (this.s3 && this.bucket) {
      return this.putS3Stream(key, body, contentType);
    }

    const path = this.localPath(key);
    await fs.mkdir(dirname(path), { recursive: true });
    const tempPath = `${path}.partial`;
    let bytes = 0;
    try {
      await pipeline(
        body,
        countingTransform((count) => {
          bytes += count;
        }),
        createWriteStream(tempPath),
      );
      await fs.rename(tempPath, path);
      return bytes;
    } catch (error) {
      await fs.rm(tempPath, { force: true });
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    if (this.s3 && this.bucket) {
      try {
        await this.s3.send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        );
        return true;
      } catch (error) {
        if (isMissingObject(error)) return false;
        throw error;
      }
    }

    try {
      await fs.access(this.localPath(key));
      return true;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT') return false;
      throw error;
    }
  }

  private async putS3Stream(
    key: string,
    body: Readable,
    contentType: string,
  ): Promise<number> {
    if (!this.s3 || !this.bucket) {
      throw new Error('Object storage is not configured');
    }
    let bytes = 0;
    const counted = body.pipe(
      countingTransform((count) => {
        bytes += count;
      }),
    );
    const upload = new Upload({
      client: this.s3,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: counted,
        ContentType: contentType,
      },
    });
    try {
      await upload.done();
      return bytes;
    } catch (error) {
      await upload.abort().catch(() => undefined);
      throw error;
    }
  }

  private localPath(key: string): string {
    if (
      key.length === 0 ||
      key.length > 1024 ||
      key.startsWith('/') ||
      key.includes('\\') ||
      key
        .split('/')
        .some((part) => part === '' || part === '.' || part === '..')
    ) {
      throw new Error('Invalid storage key');
    }
    const root = resolve(this.localRoot);
    const full = resolve(root, key);
    const relativePath = relative(root, full);
    if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
      throw new Error('Invalid storage key');
    }
    return full;
  }
}

function countingTransform(onByte: (count: number) => void) {
  return new Transform({
    transform(chunk, _encoding, callback) {
      const size = Buffer.isBuffer(chunk)
        ? chunk.length
        : typeof chunk === 'string'
          ? Buffer.byteLength(chunk)
          : 0;
      onByte(size);
      callback(null, chunk as Buffer);
    },
  });
}

function isMissingObject(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const record = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    record.name === 'NotFound' ||
    record.name === 'NoSuchKey' ||
    record.$metadata?.httpStatusCode === 404
  );
}
