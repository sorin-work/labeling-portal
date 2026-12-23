import { randomBytes } from 'node:crypto';
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import path from 'node:path';

import { signedAddress, signedHeaders, type S3Key } from '~/domain/s3-signature';

import { uploadSignature } from './file-address.server';
import { offInDemo } from './public-demo.server';
import { logError } from './log.server';

/**
 * Where the pictures of tasks and the files of scheduled exports are kept: a
 * folder on this machine or any S3-compatible service, behind the few things
 * the app asks of either. With neither set up `fileStorage()` is null and
 * nothing about files is shown.
 *
 * A key is made by `storageKey` from ids of our own database. Nothing that came
 * from outside is ever part of one, but for the project's name in the name of
 * an export, of which only letters and digits are left. Exports lie under a
 * prefix of their own that no picture can have.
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
  /**
   * Brings a file of any length there piece by piece. Nothing has the key, or
   * what had it stays, until `place` is called; `drop` takes back the pieces of
   * one that is not wanted after all. Throws when a piece cannot be written,
   * and then nothing is left to drop.
   */
  prepare(
    key: string,
    chunks: AsyncIterable<string | Uint8Array>,
    type: string,
  ): Promise<PreparedFile>;
  /** no error when there is nothing to remove */
  remove(key: string): Promise<void>;
  /** where the browser sends an upload of exactly this many bytes, with PUT */
  uploadAddress(upload: { id: string; bytes: number }, now: Date): string;
};

export type PreparedFile = {
  bytes: number;
  place(): Promise<void>;
  /** no error when there is nothing to take back */
  drop(): Promise<void>;
};

/** Something the storage refused, in words that hold no address, no path and no key. */
export class StorageProblem extends Error {}

/** What went wrong with the storage, for people; null for an error that is about something else. */
export function storageProblem(error: unknown): string | null {
  if (error instanceof StorageProblem) return error.message;
  if (!(error instanceof Error)) return null;
  const code = 'code' in error ? String(error.code) : '';
  switch (code) {
    case 'ENOSPC':
    case 'EDQUOT':
      return 'The folder for files is full';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'The app may not write to the folder for files';
    case 'ENOENT':
    case 'ENOTDIR':
    case 'EIO':
      return 'The folder for files could not be written to';
  }
  // what `fetch` throws when there was no answer: its cause names the host
  if (error.name === 'TimeoutError') return 'The file storage did not answer in time';
  if (error instanceof TypeError && error.message === 'fetch failed') {
    return 'The file storage could not be reached';
  }
  return null;
}

/** Puts small pieces together into pieces of `size` bytes. The last one is shorter, or the only one empty. */
async function* pieces(
  chunks: AsyncIterable<string | Uint8Array>,
  size: number,
): AsyncGenerator<Buffer> {
  let held: Uint8Array[] = [];
  let length = 0;
  let sent = false;
  for await (const chunk of chunks) {
    let bytes: Uint8Array = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    while (length + bytes.length >= size) {
      const cut = size - length;
      yield Buffer.concat([...held, bytes.subarray(0, cut)]);
      sent = true;
      bytes = bytes.subarray(cut);
      held = [];
      length = 0;
    }
    if (bytes.length > 0) {
      held.push(bytes);
      length += bytes.length;
    }
  }
  if (length > 0 || !sent) yield Buffer.concat(held);
}

/** How long an address for an upload can be used to start it. */
export const UPLOAD_ADDRESS_SECONDS = 15 * 60;

/**
 * Ids and nothing else, but for the files of exports: only those have a name, in
 * which a dot, a dash or a line stands between letters or digits. So there is no
 * `..` and nothing hidden.
 */
const KEY =
  /^(?:(?!exports\/)[a-z0-9]+(?:\/[a-z0-9]+)+|exports\/[a-z0-9]+\/[a-z0-9]+\/[a-z0-9]+(?:[._-][a-z0-9]+)*)$/i;

function checkKey(key: string): string {
  if (!KEY.test(key)) throw new Error('Not a storage key');
  return key;
}

export const storageKey = {
  file: (file: { projectId: string; id: string }) => checkKey(`files/${file.projectId}/${file.id}`),
  upload: (upload: { id: string }) => checkKey(`incoming/${upload.id}`),
  export: (file: { projectId: string; scheduleId: string; name: string }) =>
    checkKey(`exports/${file.projectId}/${file.scheduleId}/${file.name}`),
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

  /**
   * Into a file beside the target that is renamed to it at the end. What an
   * earlier try left behind when its process stopped goes first; one that is
   * still running finds its file gone.
   */
  async prepare(key: string, chunks: AsyncIterable<string | Uint8Array>): Promise<PreparedFile> {
    const target = this.at(key);
    const folder = path.dirname(target);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const own = `${path.basename(target)}.`;
    const leftover = (name: string) =>
      name.startsWith(own) && /^[0-9a-f]+\.partial$/.test(name.slice(own.length));
    for (const name of (await readdir(folder)).filter(leftover)) {
      await rm(path.join(folder, name), { force: true });
    }
    const partial = `${target}.${randomBytes(6).toString('hex')}.partial`;
    const drop = () => rm(partial, { force: true });
    let bytes = 0;
    try {
      const file = await open(partial, 'wx', 0o600);
      try {
        for await (const piece of pieces(chunks, FOLDER_PIECE)) {
          await file.writeFile(piece);
          bytes += piece.length;
        }
        // on the disk before it gets its name
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await drop();
      throw error;
    }
    return { bytes, place: () => rename(partial, target), drop };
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

const FOLDER_PIECE = 1024 * 1024;
/** A part of a long file in a bucket. At least 5 MB; 10,000 of them are the most there can be. */
export const S3_PART = 8 * 1024 * 1024;

const xmlText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fromXml = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

/** The code in an error of the service; the key and the signature are not in it. */
const errorCode = (text: string) => /<Code>([A-Za-z0-9]{1,60})<\/Code>/.exec(text)?.[1];

const NO_BUCKET = 'The file storage has no such bucket';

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
    method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE',
    key: string,
    more: {
      query?: Record<string, string>;
      headers?: Record<string, string>;
      body?: Uint8Array;
    } = {},
  ): Promise<Response> {
    const { query = {}, headers, body } = more;
    const url = this.url(key);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const response = await fetch(url, {
      method,
      headers: signedHeaders(this.settings, { method, url, headers, body }, new Date()),
      body: body as BodyInit | undefined,
      // a signature is only good for this address
      redirect: 'error',
      signal: AbortSignal.timeout(S3_TIMEOUT_MS),
    });
    if (response.ok || response.status === 404) return response;
    // the service says what is wrong in a line of XML
    const code = errorCode(await response.text().catch(() => ''));
    throw new StorageProblem(
      `The file storage answered ${response.status}${code ? ` (${code})` : ''}`,
    );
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
    if (response.status === 404) throw new StorageProblem(NO_BUCKET);
    await response.body?.cancel();
  }

  /**
   * A short file is held and sent when it is placed. A longer one goes in parts,
   * which the service only makes a file of when it is told that they are all
   * there. Parts of a process that stopped stay in the bucket unseen until a
   * lifecycle rule removes them (docs/files.md).
   */
  async prepare(
    key: string,
    chunks: AsyncIterable<string | Uint8Array>,
    type: string,
  ): Promise<PreparedFile> {
    let first: Buffer | null = null;
    let uploadId: string | null = null;
    const tags: string[] = [];
    let bytes = 0;
    const part = async (piece: Buffer) => {
      uploadId ??= await this.startParts(key, type);
      const response = await this.send('PUT', key, {
        query: { partNumber: String(tags.length + 1), uploadId },
        body: piece,
      });
      const tag = response.headers.get('etag');
      await response.body?.cancel();
      if (response.status === 404 || !tag) {
        throw new StorageProblem('The file storage did not take a part of the file');
      }
      tags.push(tag);
    };
    const drop = async () => {
      if (uploadId === null) return;
      const response = await this.send('DELETE', key, { query: { uploadId } });
      await response.body?.cancel();
    };
    try {
      for await (const piece of pieces(chunks, S3_PART)) {
        bytes += piece.length;
        if (first === null && uploadId === null && piece.length < S3_PART) first = piece;
        else await part(piece);
      }
    } catch (error) {
      await drop().catch((e: unknown) => logError('could not take back parts of a file', e));
      throw error;
    }
    const place = async () => {
      if (uploadId === null) return this.write(key, first ?? new Uint8Array(0), type);
      const list = tags.map(
        (tag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${xmlText(tag)}</ETag></Part>`,
      );
      const response = await this.send('POST', key, {
        query: { uploadId },
        body: Buffer.from(`<CompleteMultipartUpload>${list.join('')}</CompleteMultipartUpload>`),
      });
      // it can start with "200" and find out only then that it does not work
      const text = await response.text();
      if (response.status === 404 || /<Error>/.test(text)) {
        const code = errorCode(text);
        throw new StorageProblem(
          `The file storage did not put the file together${code ? ` (${code})` : ''}`,
        );
      }
    };
    return { bytes, place, drop };
  }

  private async startParts(key: string, type: string): Promise<string> {
    const response = await this.send('POST', key, {
      query: { uploads: '' },
      headers: { 'content-type': type },
    });
    if (response.status === 404) throw new StorageProblem(NO_BUCKET);
    const id = /<UploadId>([^<]+)<\/UploadId>/.exec(await response.text())?.[1];
    if (!id) throw new StorageProblem('The file storage did not start a file in parts');
    return fromXml(id);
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
