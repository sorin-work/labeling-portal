import { describe, expect, it } from 'vitest';

import { signedAddress, signedHeaders } from '~/domain/s3-signature';

/**
 * The worked examples of the Amazon S3 API reference ("Signature Calculations
 * for the Authorization Header" and "Authenticating Requests: Using Query
 * Parameters"), with the example credentials printed there.
 */
const key = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
};
const now = new Date('2013-05-24T00:00:00Z');
const at = (path: string) => new URL(`https://examplebucket.s3.amazonaws.com${path}`);
const signature = (headers: Record<string, string>) => headers.authorization.split('Signature=')[1];

describe('Signature Version 4, against the examples of Amazon', () => {
  it('signs a GET with a range', () => {
    const headers = signedHeaders(
      key,
      { method: 'GET', url: at('/test.txt'), headers: { range: 'bytes=0-9' } },
      now,
    );
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
    expect(headers['x-amz-date']).toBe('20130524T000000Z');
  });

  it('signs a PUT with a body and a name that needs encoding', () => {
    const headers = signedHeaders(
      key,
      {
        method: 'PUT',
        url: at('/test$file.text'),
        headers: {
          date: 'Fri, 24 May 2013 00:00:00 GMT',
          'x-amz-storage-class': 'REDUCED_REDUNDANCY',
        },
        body: new TextEncoder().encode('Welcome to Amazon S3.'),
      },
      now,
    );
    expect(signature(headers)).toBe(
      '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  it('signs a query without a value, and several in order', () => {
    expect(signature(signedHeaders(key, { method: 'GET', url: at('/?lifecycle') }, now))).toBe(
      'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543',
    );
    const list = { method: 'GET', url: at('/?prefix=J&max-keys=2') };
    expect(signature(signedHeaders(key, list, now))).toBe(
      '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
  });

  it('signs an address', () => {
    const address = signedAddress(
      key,
      { method: 'GET', url: at('/test.txt'), seconds: 86_400 },
      now,
    );
    expect(address).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });

  it('ties an address to the length of the body', () => {
    const put = (length: string) =>
      new URL(
        signedAddress(
          key,
          {
            method: 'PUT',
            url: at('/incoming/a'),
            headers: { 'content-length': length },
            seconds: 60,
          },
          now,
        ),
      ).searchParams;
    expect(put('5').get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(put('5').get('X-Amz-Signature')).not.toBe(put('6').get('X-Amz-Signature'));
  });
});
