import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../remotes/server/server-client';
import { checkMosaicServer } from './server-check';

function answering(status: number, body: string, contentType = 'application/json'): FetchLike {
  return () => Promise.resolve(new Response(body, { status, headers: { 'Content-Type': contentType } }));
}

describe('checkMosaicServer', () => {
  it('given a server answering /api/about with its version, when checked, then it is a Mosaic server', async () => {
    // Arrange
    const asked: string[] = [];
    const fetch: FetchLike = (url, init) => {
      asked.push(`${init.method ?? 'GET'} ${url}`);
      return answering(200, '{"version":"1.4.0"}')(url, init);
    };

    // Act
    const check = await checkMosaicServer('https://mosaic.example.com/', { fetch });

    // Assert
    expect(check).toEqual({ outcome: 'mosaic', url: 'https://mosaic.example.com', version: '1.4.0' });
    expect(asked).toEqual(['GET https://mosaic.example.com/api/about']);
  });

  it('given a version with a pre-release, when checked, then it is a Mosaic server', async () => {
    // Act
    const check = await checkMosaicServer('https://mosaic.example.com', {
      fetch: answering(200, '{"version":"2.0.0-rc.1"}'),
    });

    // Assert
    expect(check.outcome).toBe('mosaic');
  });

  it.each([
    ['a page', 200, '<!doctype html><title>Hello</title>', 'text/html'],
    ['JSON without a version', 200, '{"name":"something"}', 'application/json'],
    ['a version that is not a release number', 200, '{"version":"latest"}', 'application/json'],
    ['a refusal', 404, 'Not found', 'text/plain'],
    ['an unauthorized answer', 401, '', 'text/plain'],
  ])('given %s, when checked, then it is not a Mosaic server (AF-03)', async (_, status, body, contentType) => {
    // Act
    const check = await checkMosaicServer('https://example.com', { fetch: answering(status, body, contentType) });

    // Assert
    expect(check).toEqual({ outcome: 'not-mosaic', url: 'https://example.com' });
  });

  it('given a server error, when checked, then it does not answer (AF-03)', async () => {
    // Act
    const check = await checkMosaicServer('https://mosaic.example.com', { fetch: answering(503, '') });

    // Assert
    expect(check).toEqual({ outcome: 'no-answer', url: 'https://mosaic.example.com' });
  });

  it('given no connection, when checked, then it does not answer (AF-03)', async () => {
    // Act
    const check = await checkMosaicServer('https://mosaic.example.com', {
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
    });

    // Assert
    expect(check).toEqual({ outcome: 'no-answer', url: 'https://mosaic.example.com' });
  });

  it('given a server slower than the timeout, when checked, then it does not answer (AF-03)', async () => {
    // Arrange
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });

    // Act
    const check = await checkMosaicServer('https://mosaic.example.com', { fetch, timeoutMs: 10 });

    // Assert
    expect(check).toEqual({ outcome: 'no-answer', url: 'https://mosaic.example.com' });
  });

  it.each(['http://mosaic.example.com', 'not an address', 'https://user:secret@mosaic.example.com', ''])(
    'given %j, when checked, then the address is refused before anything is sent',
    async (address) => {
      // Arrange
      let sent = false;
      const fetch: FetchLike = () => {
        sent = true;
        return Promise.reject(new Error('not expected'));
      };

      // Act
      const check = await checkMosaicServer(address, { fetch });

      // Assert
      expect(check).toEqual({ outcome: 'invalid-address', url: address.trim() });
      expect(sent).toBe(false);
    },
  );

  it('given an address with spaces around it, when checked, then it is checked without them', async () => {
    // Act
    const check = await checkMosaicServer('  https://mosaic.example.com  ', {
      fetch: answering(200, '{"version":"1.0.0"}'),
    });

    // Assert
    expect(check).toEqual({ outcome: 'mosaic', url: 'https://mosaic.example.com', version: '1.0.0' });
  });
});
