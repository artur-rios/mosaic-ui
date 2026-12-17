import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import {
  ItemTooLargeError,
  QuotaExceededError,
  RemoteBadResponseError,
  RemoteConflictError,
  RemoteContentKeyUnknownError,
  RemoteItemDeletedError,
  RemoteItemNotTrashedError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  PaymentOverdueError,
  SubscriptionRequiredError,
} from '../errors';
import type { ItemUpload } from '../remote';
import { ServerClient } from './server-client';
import { ServerRemote } from './server-remote';

const ITEM = '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90';
const KEY = 'a1111111-0000-4000-8000-000000000000';
const DEVICE = 'c3333333-0000-4000-8000-000000000000';
const SIGNATURE = new Uint8Array(64).fill(7);

interface Sent {
  method: string;
  url: string;
  headers: Headers;
  body: Uint8Array | null;
}

function remoteAnswering(...answers: (() => Response)[]): { remote: ServerRemote; sent: Sent[]; renewed: string[] } {
  const sent: Sent[] = [];
  const renewed: string[] = [];
  let token = 'access-token';
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve(token),
    renewAccessToken: (refused) => {
      renewed.push(refused);
      token = 'renewed-token';
      return Promise.resolve(token);
    },
    fetch: (url, init) => {
      sent.push({
        method: init.method ?? 'GET',
        url,
        headers: new Headers(init.headers),
        body: init.body instanceof Uint8Array ? init.body : null,
      });
      const answer = answers.shift();
      if (answer === undefined) {
        throw new Error('No answer left.');
      }
      return Promise.resolve(answer());
    },
  });
  return { remote: new ServerRemote(client), sent, renewed };
}

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });

const UPLOAD: ItemUpload = {
  itemId: ITEM,
  baseRevision: '4',
  contentKeyId: KEY,
  deviceId: DEVICE,
  trashedAt: new Date('2026-12-05T10:00:00.000Z'),
  signature: SIGNATURE,
  content: new Uint8Array([1, 2, 3]),
};

describe('ServerRemote.putItem', () => {
  it('given a revision, when uploaded, then puts its ciphertext as the body and the rest in headers, and answers its number', async () => {
    const { remote, sent } = remoteAnswering(json(200, { data: { id: ITEM, revision: 5, size: 3 }, success: true }));

    const revision = await remote.putItem(UPLOAD);

    expect(revision).toBe('5');
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe('PUT');
    expect(request?.url).toBe(`https://mosaic-api.example.net/api/items/${ITEM}`);
    expect(request?.body).toEqual(new Uint8Array([1, 2, 3]));
    expect(request?.headers.get('content-type')).toBe('application/octet-stream');
    expect(request?.headers.get('authorization')).toBe('Bearer access-token');
    expect(request?.headers.get('mosaic-base-revision')).toBe('4');
    expect(request?.headers.get('mosaic-content-key')).toBe(KEY);
    expect(request?.headers.get('mosaic-signature')).toBe(btoa(String.fromCharCode(...SIGNATURE)));
    expect(request?.headers.get('mosaic-trashed-at')).toBe('2026-12-05T10:00:00.000Z');
  });

  it('given a new item outside the Trash, when uploaded, then sends no base or trash header', async () => {
    const { remote, sent } = remoteAnswering(json(200, { data: { id: ITEM, revision: 1, size: 3 } }));

    await remote.putItem({ ...UPLOAD, baseRevision: null, trashedAt: null });

    expect(sent[0]?.headers.has('mosaic-base-revision')).toBe(false);
    expect(sent[0]?.headers.has('mosaic-trashed-at')).toBe(false);
  });

  it('given a stale base, when uploaded, then fails as a conflict naming the current revision (AF-01)', async () => {
    const { remote } = remoteAnswering(json(409, { data: { id: ITEM, currentRevision: 9 }, errors: ['stale'] }));

    const act = remote.putItem(UPLOAD);

    await expect(act).rejects.toBeInstanceOf(RemoteConflictError);
    await expect(act).rejects.toMatchObject({ currentRevision: '9' });
  });

  it('given a conflict on an item the server does not have, when uploaded, then the current revision is null', async () => {
    const { remote } = remoteAnswering(json(409, { data: { id: ITEM, currentRevision: null } }));

    await expect(remote.putItem(UPLOAD)).rejects.toMatchObject({ currentRevision: null });
  });

  it('given an upload past the quota, when refused, then fails with the use and the quota (AF-04)', async () => {
    const { remote } = remoteAnswering(
      json(413, { data: { id: ITEM, size: 3, storedBytes: 90, quotaBytes: 92, paymentsEnabled: true } }),
    );

    const act = remote.putItem(UPLOAD);

    await expect(act).rejects.toBeInstanceOf(QuotaExceededError);
    await expect(act).rejects.toMatchObject({ storedBytes: 90, quotaBytes: 92, paymentsEnabled: true });
  });

  it('given an item past the item limit, when refused, then fails with the limit (AF-05)', async () => {
    const { remote } = remoteAnswering(
      json(413, { data: { id: ITEM, size: 3, itemBytes: 2, paymentsEnabled: false } }),
    );

    const act = remote.putItem(UPLOAD);

    await expect(act).rejects.toBeInstanceOf(ItemTooLargeError);
    await expect(act).rejects.toMatchObject({ itemBytes: 2, size: 3 });
  });

  it('given no active subscription, when refused, then fails as a subscription required (AF-10)', async () => {
    const { remote } = remoteAnswering(json(402, { data: { id: ITEM, paymentsEnabled: true } }));

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(SubscriptionRequiredError);
  });

  it('given a subscription suspended for a payment overdue, when refused, then fails as a payment overdue (FR-BL-15)', async () => {
    const { remote } = remoteAnswering(
      json(402, { data: { id: ITEM, paymentsEnabled: true }, errors: [SERVER_MESSAGES.paymentOverdue] }),
    );

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(PaymentOverdueError);
  });

  it('given an agent device outside its projects, when refused, then fails as an agent refusal (AF-09)', async () => {
    const { remote } = remoteAnswering(
      json(403, { data: { id: ITEM }, errors: ["An agent device changes only its projects' items."] }),
    );

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given a content key a key replacement replaced, when refused, then fails as an unknown content key (UC-59 AF-02)', async () => {
    const { remote } = remoteAnswering(json(400, { data: null, errors: ['The vault has no such content key.'] }));

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(RemoteContentKeyUnknownError);
  });

  it('given another bad request, when refused, then fails as the refusal it is', async () => {
    const { remote } = remoteAnswering(json(400, { data: null, errors: ['Something else.'] }));

    await expect(remote.putItem(UPLOAD)).rejects.toMatchObject({ serverErrors: ['Something else.'] });
  });

  it('given an item deleted permanently, when uploaded over, then fails as deleted (UC-52)', async () => {
    const { remote } = remoteAnswering(
      json(410, { data: { id: ITEM }, errors: ['The item was deleted permanently: it cannot change any more.'] }),
    );

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(RemoteItemDeletedError);
  });

  it('given a refused access token, when uploading, then renews it and sends the body again (AF-06)', async () => {
    const { remote, sent, renewed } = remoteAnswering(
      json(401, {}),
      json(200, { data: { id: ITEM, revision: 5, size: 3 } }),
    );

    expect(await remote.putItem(UPLOAD)).toBe('5');
    expect(renewed).toEqual(['access-token']);
    expect(sent.map((request) => request.headers.get('authorization'))).toEqual([
      'Bearer access-token',
      'Bearer renewed-token',
    ]);
    expect(sent[1]?.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('given a server error, when uploading, then fails as unavailable', async () => {
    const { remote } = remoteAnswering(json(503, {}));

    await expect(remote.putItem(UPLOAD)).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});

describe('ServerRemote.getItem', () => {
  const content = (headers: Record<string, string>) => () =>
    new Response(new Uint8Array([4, 5, 6]), {
      status: 200,
      headers: { 'Content-Type': 'application/octet-stream', ...headers },
    });

  it('given an item, when read, then answers its bytes with what its headers say', async () => {
    const { remote, sent } = remoteAnswering(
      content({
        'Mosaic-Revision': '5',
        'Mosaic-Base-Revision': '4',
        'Mosaic-Content-Key': KEY,
        'Mosaic-Device': DEVICE,
        'Mosaic-Signature': btoa(String.fromCharCode(...SIGNATURE)),
        'Mosaic-Trashed-At': '2026-12-05T10:00:00.0000000+00:00',
      }),
    );

    const item = await remote.getItem(ITEM);

    expect(sent[0]?.url).toBe(`https://mosaic-api.example.net/api/items/${ITEM}/content`);
    expect(sent[0]?.method).toBe('GET');
    expect(item).toEqual({
      itemId: ITEM,
      revision: '5',
      baseRevision: '4',
      contentKeyId: KEY,
      deviceId: DEVICE,
      trashedAt: new Date('2026-12-05T10:00:00.000Z'),
      signature: SIGNATURE,
      content: new Uint8Array([4, 5, 6]),
    });
  });

  it('given a first revision outside the Trash, when read, then its base and trash time are null', async () => {
    const { remote } = remoteAnswering(
      content({
        'Mosaic-Revision': '1',
        'Mosaic-Content-Key': KEY,
        'Mosaic-Device': DEVICE,
        'Mosaic-Signature': btoa(String.fromCharCode(...SIGNATURE)),
      }),
    );

    expect(await remote.getItem(ITEM)).toMatchObject({ baseRevision: null, trashedAt: null });
  });

  it('given no such item, when read, then answers null', async () => {
    const { remote } = remoteAnswering(json(404, { errors: ['The vault has no such item.'] }));

    expect(await remote.getItem(ITEM)).toBeNull();
  });

  it('given an answer without its headers, when read, then fails as a bad response', async () => {
    const { remote } = remoteAnswering(content({ 'Mosaic-Revision': '1' }));

    await expect(remote.getItem(ITEM)).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given a session refused even after renewal, when read, then fails as unauthorized', async () => {
    const { remote } = remoteAnswering(json(401, {}), json(401, {}));

    await expect(remote.getItem(ITEM)).rejects.toBeInstanceOf(RemoteUnauthorizedError);
  });
});

describe('ServerRemote.listChanges', () => {
  it('given changes, when listed from the start, then asks since 0 and answers each with the next cursor', async () => {
    const { remote, sent } = remoteAnswering(
      json(200, {
        data: {
          changes: [
            { id: ITEM, revision: 3, contentKeyId: KEY, size: 3, trashedAt: null, updatedAt: '2026-12-05T10:00:00Z' },
          ],
          cursor: 3,
          more: true,
        },
      }),
    );

    const feed = await remote.listChanges(null);

    expect(sent[0]?.url).toBe('https://mosaic-api.example.net/api/changes?since=0');
    expect(feed).toEqual({ changes: [{ itemId: ITEM, revision: '3' }], cursor: '3', more: true });
  });

  it('given an item deleted permanently, when listed, then its change says it is deleted (UC-52)', async () => {
    const { remote } = remoteAnswering(
      json(200, {
        data: {
          changes: [
            { id: ITEM, revision: 4, contentKeyId: KEY, size: 3, trashedAt: null, deletedAt: null },
            {
              id: KEY,
              revision: 5,
              contentKeyId: KEY,
              size: 0,
              trashedAt: null,
              updatedAt: '2026-12-07T10:00:00Z',
              deletedAt: '2026-12-07T10:00:00Z',
            },
          ],
          cursor: 5,
          more: false,
        },
      }),
    );

    const feed = await remote.listChanges('3');

    expect(feed.changes).toEqual([
      { itemId: ITEM, revision: '4' },
      { itemId: KEY, revision: '5', deleted: true },
    ]);
  });

  it('given a cursor, when listed, then asks since it', async () => {
    const { remote, sent } = remoteAnswering(json(200, { data: { changes: [], cursor: 12, more: false } }));

    expect(await remote.listChanges('12')).toEqual({ changes: [], cursor: '12', more: false });
    expect(sent[0]?.url).toBe('https://mosaic-api.example.net/api/changes?since=12');
  });

  it('given an answer that is not a feed, when listed, then fails as a bad response', async () => {
    const { remote } = remoteAnswering(json(200, { data: { changes: 'none' } }));

    await expect(remote.listChanges(null)).rejects.toBeInstanceOf(RemoteBadResponseError);
  });
});

describe('ServerRemote.deleteItem', () => {
  it('given an item in the Trash, when deleted, then sends DELETE and answers that there was one (UC-52 step 2)', async () => {
    const { remote, sent } = remoteAnswering(json(200, { data: { id: ITEM, revision: 9 }, success: true }));

    const deleted = await remote.deleteItem(ITEM);

    expect(deleted).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('DELETE');
    expect(sent[0]?.url).toBe(`https://mosaic-api.example.net/api/items/${ITEM}`);
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer access-token');
  });

  it('given an item the vault does not have, or no longer, when deleted, then answers that there was none (AF-02)', async () => {
    const { remote } = remoteAnswering(json(404, { data: { id: ITEM }, errors: ['The vault has no such item.'] }));

    expect(await remote.deleteItem(ITEM)).toBe(false);
  });

  it('given an item restored before the deletion arrived, when deleted, then fails as not in the Trash', async () => {
    const { remote } = remoteAnswering(
      json(409, {
        data: { id: ITEM, currentRevision: 8 },
        errors: ['Only an item in the Trash is deleted permanently.'],
      }),
    );

    const act = remote.deleteItem(ITEM);

    await expect(act).rejects.toBeInstanceOf(RemoteItemNotTrashedError);
    await expect(act).rejects.toMatchObject({ currentRevision: '8' });
  });

  it('given an agent device, when it deletes, then fails as an agent refusal (AF-03)', async () => {
    const { remote } = remoteAnswering(
      json(403, { data: { id: ITEM }, errors: ['An agent device cannot delete items or take them out of the Trash.'] }),
    );

    await expect(remote.deleteItem(ITEM)).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given a server error, when deleting, then fails as unavailable, the deletion still to do (AF-01)', async () => {
    const { remote } = remoteAnswering(() => new Response('', { status: 503 }));

    await expect(remote.deleteItem(ITEM)).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});
