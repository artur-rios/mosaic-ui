import { describe, expect, it, vi } from 'vitest';

import { dropboxFetch, dropboxTestApi } from './dropbox-test-api';

describe('dropboxTestApi', () => {
  it.each([
    ['http://127.0.0.1:4180', 'http://127.0.0.1:4180'],
    ['http://localhost:4180/', 'http://localhost:4180'],
    [' http://127.0.0.1:4180 ', 'http://127.0.0.1:4180'],
  ])('given %s, a plain http address on this computer, when read, then it is honoured', (raw, expected) => {
    // Act
    const api = dropboxTestApi(raw);

    // Assert
    expect(api).toBe(expected);
  });

  it.each([
    [undefined],
    [''],
    ['https://127.0.0.1:4180'],
    ['http://192.168.1.10:4180'],
    ['http://example.com'],
    ['http://127.0.0.1.example.com:4180'],
    ['http://localhost:4180/elsewhere'],
    ['http://user:secret@127.0.0.1:4180'],
    ['not an address'],
  ])('given %s, when read, then it is ignored and Dropbox itself is reached', (raw) => {
    // Act
    const api = dropboxTestApi(raw);

    // Assert
    expect(api).toBeNull();
  });
});

describe('dropboxFetch', () => {
  it("given no test address, when the SDK fetches, then the platform's fetch is used as it is", () => {
    // Arrange
    const fetch = vi.fn();

    // Act
    const used = dropboxFetch(fetch, null);

    // Assert
    expect(used).toBe(fetch);
  });

  it.each([
    ['https://api.dropboxapi.com/2/files/list_folder', 'http://127.0.0.1:4180/api/2/files/list_folder'],
    ['https://content.dropboxapi.com/2/files/upload', 'http://127.0.0.1:4180/content/2/files/upload'],
    [
      'https://notify.dropboxapi.com/2/files/list_folder/longpoll',
      'http://127.0.0.1:4180/notify/2/files/list_folder/longpoll',
    ],
    [
      'https://api.dropboxapi.com/oauth2/token?grant_type=refresh_token',
      'http://127.0.0.1:4180/api/oauth2/token?grant_type=refresh_token',
    ],
    ['https://elsewhere.example/2/x', 'https://elsewhere.example/2/x'],
  ])('given a test address, when the SDK fetches %s, then it reaches %s', async (url, expected) => {
    // Arrange
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response('null')),
    );

    // Act
    await dropboxFetch(fetch, 'http://127.0.0.1:4180')(url, { method: 'POST' });

    // Assert
    expect(fetch).toHaveBeenCalledWith(expected, { method: 'POST' });
  });
});
