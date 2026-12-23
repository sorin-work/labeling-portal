import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { signedAddress, signedHeaders } from '~/domain/s3-signature';

/**
 * As much of an S3 service as the app uses, in memory: PUT, GET with a range,
 * HEAD and DELETE under `/bucket/key`. It works every signature out again from
 * the request as it arrived, and answers 403 for one that does not fit, for an
 * address that ran out and for a body of another length than was signed. It is
 * no real service: what one does beyond this is not tested here.
 */
export async function startS3() {
  const key = { accessKeyId: 'test-key', secretAccessKey: 'test-secret', region: 'eu-test-1' };
  const objects = new Map<string, { bytes: Buffer; type: string }>();
  const log: string[] = [];

  const refusal = (request: IncomingMessage, url: URL, body: Buffer): string | null => {
    const query = url.searchParams;
    if (query.has('X-Amz-Signature')) {
      const signed = query.get('X-Amz-SignedHeaders')!.split(';');
      const date = query
        .get('X-Amz-Date')!
        .replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z');
      const seconds = Number(query.get('X-Amz-Expires'));
      if (Date.now() > new Date(date).getTime() + seconds * 1000) return 'AccessDenied';
      const again = signedAddress(
        key,
        {
          method: request.method!,
          url: new URL(url.pathname, url),
          headers: Object.fromEntries(
            signed.filter((h) => h !== 'host').map((h) => [h, String(request.headers[h] ?? '')]),
          ),
          seconds,
        },
        new Date(date),
      );
      return again === url.toString() ? null : 'SignatureDoesNotMatch';
    }
    const given = request.headers.authorization ?? '';
    const signed = /SignedHeaders=([^,]+)/.exec(given)?.[1].split(';') ?? [];
    const own = ['host', 'x-amz-date', 'x-amz-content-sha256'];
    const date = String(request.headers['x-amz-date'] ?? '').replace(
      /^(....)(..)(..)T(..)(..)(..)Z$/,
      '$1-$2-$3T$4:$5:$6Z',
    );
    if (!date) return 'AccessDenied';
    const again = signedHeaders(
      key,
      {
        method: request.method!,
        url,
        headers: Object.fromEntries(
          signed.filter((h) => !own.includes(h)).map((h) => [h, String(request.headers[h])]),
        ),
        body,
      },
      new Date(date),
    );
    return again.authorization === given ? null : 'SignatureDoesNotMatch';
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url!, `http://${request.headers.host}`);
      log.push(`${request.method} ${url.pathname}`);
      const code = refusal(request, url, body);
      if (code) {
        response.writeHead(403, { 'Content-Type': 'application/xml' });
        return response.end(`<Error><Code>${code}</Code></Error>`);
      }
      if (request.method === 'PUT') {
        const type = String(request.headers['content-type'] ?? '');
        objects.set(url.pathname, { bytes: body, type });
        return response.writeHead(200).end();
      }
      if (request.method === 'DELETE') {
        objects.delete(url.pathname);
        return response.writeHead(204).end();
      }
      const object = objects.get(url.pathname);
      if (!object) return response.writeHead(404).end();
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range ?? ''));
      const part = range
        ? object.bytes.subarray(Number(range[1]), Number(range[2]) + 1)
        : object.bytes;
      response.writeHead(range ? 206 : 200, { 'Content-Length': part.length });
      response.end(request.method === 'HEAD' ? undefined : part);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    objects,
    log,
    env: {
      S3_ENDPOINT: endpoint,
      S3_BUCKET: 'pictures',
      S3_REGION: key.region,
      S3_ACCESS_KEY_ID: key.accessKeyId,
      S3_SECRET_ACCESS_KEY: key.secretAccessKey,
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
