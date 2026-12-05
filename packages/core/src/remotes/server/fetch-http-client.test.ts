import { AbortError, HttpError, TimeoutError, type AbortSignal as SignalRAbortSignal } from '@microsoft/signalr';
import { describe, expect, it } from 'vitest';

import type { FetchLike } from './server-client';
import { FetchHttpClient } from './fetch-http-client';

interface Sent {
  url: string;
  init: RequestInit;
}

function clientAnswering(answer: (init: RequestInit) => Promise<Response>): { client: FetchHttpClient; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    sent.push({ url, init });
    return answer(init);
  };
  return { client: new FetchHttpClient(fetch), sent };
}

/** SignalR's own abort signal, as its transports make it: a flag and a handler. */
function signalRAbort(): { signal: SignalRAbortSignal; abort: () => void } {
  const signal: SignalRAbortSignal = { aborted: false, onabort: null };
  return {
    signal,
    abort: () => {
      signal.aborted = true;
      signal.onabort?.();
    },
  };
}

/** An answer that never comes unless the request is aborted. */
const hanging = (init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

describe('FetchHttpClient', () => {
  it('given a request, when sent, then fetches it with its method, headers and body and answers the text', async () => {
    const { client, sent } = clientAnswering(() => Promise.resolve(new Response('{"ok":1}', { status: 200 })));

    const response = await client.post('https://mosaic-api.example.net/hubs/sync/negotiate', {
      headers: { Authorization: 'Bearer token' },
      content: 'hello',
    });

    expect(response.statusCode).toBe(200);
    expect(response.content).toBe('{"ok":1}');
    expect(sent[0]?.url).toBe('https://mosaic-api.example.net/hubs/sync/negotiate');
    expect(sent[0]?.init.method).toBe('POST');
    expect(sent[0]?.init.body).toBe('hello');
    expect(new Headers(sent[0]?.init.headers).get('authorization')).toBe('Bearer token');
  });

  it('given a binary answer asked for, when sent, then answers its bytes', async () => {
    const { client } = clientAnswering(() => Promise.resolve(new Response(new Uint8Array([1, 2]), { status: 200 })));

    const response = await client.get('https://h/x', { responseType: 'arraybuffer' });

    expect(new Uint8Array(response.content as ArrayBuffer)).toEqual(new Uint8Array([1, 2]));
  });

  it('given a refused request, when sent, then fails with its status, as SignalR expects', async () => {
    const { client } = clientAnswering(() =>
      Promise.resolve(new Response('', { status: 401, statusText: 'Unauthorized' })),
    );

    const act = client.get('https://h/x');

    await expect(act).rejects.toBeInstanceOf(HttpError);
    await expect(act).rejects.toMatchObject({ statusCode: 401 });
  });

  it('given a request SignalR aborts, when aborted, then the fetch is aborted and it fails as aborted', async () => {
    const { client, sent } = clientAnswering(hanging);
    const abort = signalRAbort();

    const act = client.get('https://h/poll', { abortSignal: abort.signal });
    abort.abort();

    await expect(act).rejects.toBeInstanceOf(AbortError);
    expect(sent[0]?.init.signal?.aborted).toBe(true);
  });

  it('given a request already aborted, when sent, then nothing is fetched', async () => {
    const { client, sent } = clientAnswering(hanging);
    const abort = signalRAbort();
    abort.abort();

    await expect(client.get('https://h/poll', { abortSignal: abort.signal })).rejects.toBeInstanceOf(AbortError);
    expect(sent).toEqual([]);
  });

  it('given a request that takes longer than its timeout, when sent, then it fails as timed out', async () => {
    const { client } = clientAnswering(hanging);

    await expect(client.get('https://h/poll', { timeout: 5 })).rejects.toBeInstanceOf(TimeoutError);
  });

  it('given no answer, when sent, then fails with the network error', async () => {
    const { client } = clientAnswering(() => Promise.reject(new TypeError('offline')));

    await expect(client.get('https://h/x')).rejects.toThrow('offline');
  });

  it('given a request without a method or URL, when sent, then fails', async () => {
    const { client } = clientAnswering(() => Promise.resolve(new Response('')));

    await expect(client.send({})).rejects.toThrow();
  });
});
