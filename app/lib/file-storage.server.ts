import { randomBytes } from 'node:crypto';
import { mkdir, open, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { signedAddress, signedHeaders, type S3Key } from '~/domain/s3-signature';

import { uploadSignature } from './file-address.server';
import { offInDemo } from './public-demo.server';

/**
 * Where the pictures of tasks are kept: a folder on this machine or any
 * S3-compatible service, behind the few things the app asks of either. With
 * neither set up `fileStorage()` is null and nothing about files is shown.
 *
 * A key is made by `storageKey` from ids of our own database. Nothing that came
 * from outside is ever part of one.
 */
export type FileStorage = {
  readonly kind: 'folder' | 's3';
  /** how many bytes an object has; null when there is none */
  size(key: string): Promise<number | null>;
  /** bytes `start` to `end` (excluded); throws when the object is shorter */
  read(key: string, start: number, end: number): Promise<Uint8Array>;
  /** the whole object as a stream; null when there is none */
  stream(key: string): Promise<ReadableStream<Uint8Array> | null>;
  write(key: string, bytes: Uint8Array, type: string): Promise<void>;
  /** no error when there is nothing to remove */
  remove(key: string): Promise<void>;
  /** where the browser sends an upload of exactly this many bytes, with PUT */
  uploadAddress(upload: { id: string; bytes: number }, now: Date): string;
};

/** How long an address for an upload can be used to start it. */
export const UPLOAD_ADDRESS_SECONDS = 15 * 60;

const KEY = /^[a-z0-9]+(\/[a-z0-9]+)+$/i;

function checkKey(key: string): string {
  if (!KEY.test(key)) throw new Error('Not a storage key');
  return key;
}

export const storageKey = {
  file: (file: { projectId: string; id: string }) => checkKey(`files/${file.projectId}/${file.id}`),
  upload: (upload: { id: string }) => checkKey(`incoming/${upload.id}`),
};

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Files in a folder of this machine. The app is what uploads go to. */
export class FolderStorage implements FileStorage {
  readonly kind = 'folder';

  constructor(private readonly root: string) {}

  private at(key: string): string {
    return path.join(this.root, ...checkKey(key).split('/'));
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.at(key))).size;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async read(key: string, start: number, end: number): Promise<Uint8Array> {
    const file = await open(this.at(key), 'r');
    try {
      const bytes = new Uint8Array(end - start);
      let done = 0;
      while (done < bytes.length) {
        const { bytesRead } = await file.read(bytes, done, bytes.length - done, start + done);
        if (bytesRead === 0) throw new Error('The file is shorter than expected');
        done += bytesRead;
      }
      return bytes;
    } finally {
      await file.close();
    }
  }

  async stream(key: string): Promise<ReadableStream<Uint8Array> | null> {
    if ((await this.size(key)) === null) return null;
    const at = this.at(key);
    let file: FileHandle | undefined;
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          // opened by the first read: an answer to HEAD is never read, and so never closed
          file ??= await open(at, 'r');
          const chunk = new Uint8Array(64 * 1024);
          try {
            const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
            if (bytesRead > 0) return controller.enqueue(chunk.subarray(0, bytesRead));
          } catch (error) {
            await file.close();
            throw error;
          }
          await file.close();
          controller.close();
        },
        // the browser went away
        cancel: () => file?.close(),
      },
      { highWaterMark: 0 },
    );
  }

  /** Written under another name first, so a half-written file never has the right one. */
  private async place(key: string, fill: (partial: string) => Promise<boolean>): Promise<boolean> {
    const target = this.at(key);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const partial = `${target}.${randomBytes(6).toString('hex')}.partial`;
    try {
      const full = await fill(partial);
      if (full) await rename(partial, target);
      return full;
    } finally {
      await rm(partial, { force: true });
    }
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    await this.place(key, async (partial) => {
      await writeFile(partial, bytes, { mode: 0o600 });
      return true;
    });
  }

  async remove(key: string): Promise<void> {
    await rm(this.at(key), { force: true });
  }

  uploadAddress(upload: { id: string; bytes: number }, now: Date): string {
    const until = Math.floor(now.getTime() / 1000) + UPLOAD_ADDRESS_SECONDS;
    return `/uploads/${upload.id}?until=${until}&sig=${uploadSignature(upload.id, until)}`;
  }

  /** Takes an upload in: exactly the announced bytes, or false and nothing is kept. */
  receive(key: string, body: ReadableStream<Uint8Array>, bytes: number): Promise<boolean> {
    return this.place(key, async (partial) => {
      const file = await open(partial, 'wx', 0o600);
      const reader = body.getReader();
      try {
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return size === bytes;
          size += value.length;
          if (size > bytes) {
            await reader.cancel();
            return false;
          }
          await file.writeFile(value);
        }
      } finally {
        await file.close();
      }
    });
  }
}

export type S3Settings = S3Key & {
  endpoint: string;
  bucket: string;
  /** `https://bucket.host/key` instead of `https://host/bucket/key` */
  bucketInHost: boolean;
};

/** How long one request to the service may take, its body included. */
const S3_TIMEOUT_MS = 120_000;

/** A bucket of an S3-compatible service. Uploads go straight to it. */
export class S3Storage implements FileStorage {
  readonly kind = 's3';

  constructor(private readonly settings: S3Settings) {}

  private url(key: string): URL {
    const { endpoint, bucket, bucketInHost } = this.settings;
    const url = new URL(endpoint);
    const base = url.pathname.replace(/\/+$/, '');
    if (bucketInHost) url.host = `${bucket}.${url.host}`;
    url.pathname = `${base}/${bucketInHost ? '' : `${bucket}/`}${checkKey(key)}`;
    return url;
  }

  private async send(
    method: 'GET' | 'HEAD' | 'PUT' | 'DELETE',
    key: string,
    more: { headers?: Record<string, string>; body?: Uint8Array } = {},
  ): Promise<Response> {
    const url = this.url(key);
    const response = await fetch(url, {
      method,
      headers: signedHeaders(this.settings, { method, url, ...more }, new Date()),
      body: more.body as BodyInit | undefined,
      // a signature is only good for this address
      redirect: 'error',
      signal: AbortSignal.timeout(S3_TIMEOUT_MS),
    });
    if (response.ok || response.status === 404) return response;
    // the service says what is wrong in a line of XML; the key and the signature are not in it
    const text = await response.text().catch(() => '');
    const code = /<Code>([A-Za-z0-9]{1,60})<\/Code>/.exec(text)?.[1];
    throw new Error(`The file storage answered ${response.status}${code ? ` (${code})` : ''}`);
  }

  async size(key: string): Promise<number | null> {
    const response = await this.send('HEAD', key);
    if (response.status === 404) return null;
    const length = response.headers.get('content-length');
    if (length === null) throw new Error('The file storage did not say how large a file is');
    return Number(length);
  }

  async read(key: string, start: number, end: number): Promise<Uint8Array> {
    if (end <= start) return new Uint8Array(0);
    const response = await this.send('GET', key, {
      headers: { range: `bytes=${start}-${end - 1}` },
    });
    // a service that ignores the range would send all of it
    const whole = response.status === 200 && start === 0;
    const length = Number(response.headers.get('content-length'));
    if ((response.status !== 206 && !whole) || length !== end - start) {
      await response.body?.cancel();
      throw new Error('The file storage did not send the part that was asked for');
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async stream(key: string): Promise<ReadableStream<Uint8Array> | null> {
    const response = await this.send('GET', key);
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    return response.body;
  }

  async write(key: string, bytes: Uint8Array, type: string): Promise<void> {
    const response = await this.send('PUT', key, {
      headers: { 'content-type': type },
      body: bytes,
    });
    if (response.status === 404) throw new Error('The file storage has no such bucket');
    await response.body?.cancel();
  }

  async remove(key: string): Promise<void> {
    const response = await this.send('DELETE', key);
    await response.body?.cancel();
  }

  uploadAddress(upload: { id: string; bytes: number }, now: Date): string {
    return signedAddress(
      this.settings,
      {
        method: 'PUT',
        url: this.url(storageKey.upload(upload)),
        // the browser sends the length by itself; another one does not fit the signature
        headers: { 'content-length': String(upload.bytes) },
        seconds: UPLOAD_ADDRESS_SECONDS,
      },
      now,
    );
  }
}

const S3_NEEDS = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;

/**
 * The storage this installation is set up with, or null. `FILES_DIR` names a
 * folder, the `S3_` variables a bucket. Half a setup is an error that says what
 * is missing: the server asks once when it starts, so nobody finds out by a
 * picture that is not there.
 */
export function fileStorage(env: NodeJS.ProcessEnv = process.env): FileStorage | null {
  if (offInDemo('files')) return null;
  const value = (name: string) => env[name]?.trim() || null;
  const dir = value('FILES_DIR');
  const given = S3_NEEDS.filter((name) => value(name) !== null);
  if (dir && given.length) {
    throw new Error('Set either FILES_DIR or the S3_ variables, not both: files are in one place.');
  }
  if (dir) return new FolderStorage(path.resolve(dir));
  if (given.length === 0) return null;
  const missing = S3_NEEDS.filter((name) => value(name) === null);
  if (missing.length) throw new Error(`The file storage also needs ${missing.join(', ')}.`);
  const endpoint = value('S3_ENDPOINT')!;
  if (!/^https?:\/\/[^\s?#@]+$/i.test(endpoint) || !URL.canParse(endpoint)) {
    throw new Error('S3_ENDPOINT has to be an address such as https://s3.example.com');
  }
  const bucket = value('S3_BUCKET')!;
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(bucket)) {
    throw new Error('S3_BUCKET is not the name of a bucket');
  }
  return new S3Storage({
    endpoint,
    bucket,
    region: value('S3_REGION') ?? 'us-east-1',
    accessKeyId: value('S3_ACCESS_KEY_ID')!,
    secretAccessKey: value('S3_SECRET_ACCESS_KEY')!,
    bucketInHost: value('S3_BUCKET_IN_HOST') === 'true',
  });
}
