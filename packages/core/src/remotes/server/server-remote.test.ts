import { describe, expect, it } from 'vitest';

import { NotAvailableYetError } from '../../errors';
import { RemoteBadResponseError } from '../errors';
import type { Remote } from '../remote';
import { ServerClient } from './server-client';
import { ServerRemote } from './server-remote';

function remoteAnswering(body: unknown): { remote: ServerRemote; urls: string[] } {
  const urls: string[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  });
  return { remote: new ServerRemote(client), urls };
}

describe('ServerRemote', () => {
  it('given a server, when asked, then is of the server kind', () => {
    // Act
    const { remote } = remoteAnswering({});

    // Assert
    expect(remote.kind).toBe('server');
  });

  it('given a running server, when asked about it, then answers its version from /api/about', async () => {
    // Arrange
    const { remote, urls } = remoteAnswering({ version: '0.1.0' });

    // Act
    const about = await remote.about();

    // Assert
    expect(about).toEqual({ version: '0.1.0' });
    expect(urls).toEqual(['https://mosaic-api.example.net/api/about']);
  });

  it.each([{}, { version: 3 }, null, 'text'])(
    'given the answer %o, when asked about the server, then fails as a bad response',
    async (body) => {
      // Arrange
      const { remote } = remoteAnswering(body);

      // Act
      const act = remote.about();

      // Assert
      await expect(act).rejects.toThrow(RemoteBadResponseError);
    },
  );

  it.each<[string, (remote: Remote) => Promise<unknown>, string]>([
    ['listChanges', (remote) => remote.listChanges(null), 'UC-15'],
    ['getItem', (remote) => remote.getItem('item'), 'UC-15'],
    [
      'putItem',
      (remote) =>
        remote.putItem({
          itemId: 'item',
          baseRevision: null,
          contentKeyId: 'key',
          deviceId: 'device',
          trashedAt: null,
          signature: new Uint8Array(),
          content: new Uint8Array(),
        }),
      'UC-15',
    ],
    ['deleteItem', (remote) => remote.deleteItem('item'), 'UC-52'],
    ['getEnvelopes', (remote) => remote.getEnvelopes(), 'UC-09'],
    [
      'putEnvelopes',
      (remote) => remote.putEnvelopes({ passphrase: new Uint8Array(), recovery: new Uint8Array() }),
      'UC-09',
    ],
    ['listContentKeys', (remote) => remote.listContentKeys(), 'UC-09'],
    ['putContentKey', (remote) => remote.putContentKey({ keyId: 'key', wrappedKey: new Uint8Array() }), 'UC-09'],
    ['deleteContentKey', (remote) => remote.deleteContentKey('key'), 'UC-59'],
  ])(
    'given the server contract is not defined yet, when calling %s, then fails naming %s',
    async (_method, call, useCase) => {
      // Arrange
      const { remote, urls } = remoteAnswering({});

      // Act
      const act = call(remote);

      // Assert
      await expect(act).rejects.toThrow(NotAvailableYetError);
      await expect(act).rejects.toMatchObject({ useCase });
      expect(urls).toEqual([]);
    },
  );
});
