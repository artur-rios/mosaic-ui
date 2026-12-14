import { DropboxPortTakenError, type Keeping, type ServerCheck } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { PlatformKind } from '../platform/detect';
import {
  createKeepingStore,
  type FirstOpenDropbox,
  type RemoteFolderChoice,
  type RemoteFolderPicker,
  type VaultFolderChoice,
  type VaultFolderPicker,
} from './keeping-store';

const HOSTED = 'https://mosaic-api.example.com';

function picker(overrides: Partial<VaultFolderPicker> = {}): VaultFolderPicker {
  return {
    defaultFolder: () => Promise.resolve('/home/ada/Documents/Mosaic'),
    useDefault: () => Promise.resolve({ kind: 'chosen', folder: '/home/ada/Documents/Mosaic' }),
    choose: () => Promise.resolve({ kind: 'chosen', folder: '/home/ada/Obsidian' }),
    current: () => Promise.resolve('/home/ada/Documents/Mosaic'),
    ...overrides,
  };
}

function remotePicker(choice: RemoteFolderChoice = { kind: 'chosen', folder: '/home/ada/Sync', contents: 'empty' }) {
  const choose = vi.fn((): Promise<RemoteFolderChoice> => Promise.resolve(choice));
  const picker: RemoteFolderPicker = { choose };
  return { picker, choose };
}

interface Setup {
  platform?: PlatformKind;
  serverUrl?: string | null;
  check?: (address: string) => Promise<ServerCheck>;
  folders?: VaultFolderPicker | null;
  remoteFolders?: RemoteFolderPicker | null;
  dropbox?: FirstOpenDropbox | null;
  dropboxProblem?: string | null;
}

function setup({
  platform = 'web',
  serverUrl = HOSTED,
  check = (address: string): Promise<ServerCheck> =>
    Promise.resolve({ outcome: 'mosaic', url: address, version: '1.0.0' }),
  folders = null,
  remoteFolders = null,
  dropbox = null,
  dropboxProblem = null,
}: Setup = {}) {
  const kept: Keeping[] = [];
  const checkServer = vi.fn(check);
  const store = createKeepingStore({
    platform,
    serverUrl,
    checkServer,
    folders,
    remoteFolders,
    dropbox,
    dropboxProblem,
    onKept: (keeping) => kept.push(keeping),
  });
  return { store, kept, checkServer };
}

describe('keeping store: the question (UC-54 step 1)', () => {
  it('given the Windows or Linux app, when asked, then lists a folder on this computer among the ways', () => {
    // Act
    const { store } = setup({ platform: 'desktop', folders: picker() });

    // Assert
    expect(store.getState().options).toEqual(['device', 'folder', 'dropbox', 'onedrive', 'server']);
  });

  it.each(['web', 'android'] as const)(
    'given the %s version, when asked, then lists no folder (FR-RM-02)',
    (platform) => {
      // Act
      const { store } = setup({ platform });

      // Assert
      expect(store.getState().options).toEqual(['device', 'dropbox', 'onedrive', 'server']);
    },
  );

  it("given the build's server, when asked, then the address is the hosted one by default", () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().address).toBe(HOSTED);
  });

  it.each(['dropbox', 'onedrive'] as const)(
    'given %s, which this build does not offer, when picked, then it is not chosen',
    (option) => {
      // Arrange
      const { store } = setup({ platform: 'desktop', folders: picker() });

      // Act
      store.getState().select(option);

      // Assert
      expect(store.getState().option).toBeNull();
    },
  );

  it('given nothing picked, when answered, then asks to choose one', async () => {
    // Arrange
    const { store, kept } = setup();

    // Act
    await store.getState().submit();

    // Assert
    expect(store.getState().problem).toBe('choose-one');
    expect(kept).toEqual([]);
  });
});

describe('keeping store: on this device only (step 5, AF-01)', () => {
  it('given the web version, when this device is chosen, then the vault is kept in the browser, which it warns about', async () => {
    // Arrange
    const { store, kept, checkServer } = setup();
    store.getState().select('device');

    // Act
    await store.getState().submit();

    // Assert
    expect(store.getState().inBrowser).toBe(true);
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(store.getState().step).toBe('kept');
    expect(checkServer).not.toHaveBeenCalled();
  });

  it('given an installed app, when this device is chosen, then the vault folder is asked next, the default offered', async () => {
    // Arrange
    const { store, kept } = setup({ platform: 'desktop', folders: picker() });
    store.getState().select('device');

    // Act
    await store.getState().submit();

    // Assert
    expect(store.getState().step).toBe('folder');
    expect(store.getState().defaultFolder).toBe('/home/ada/Documents/Mosaic');
    expect(store.getState().inBrowser).toBe(false);
    expect(kept).toEqual([]);
  });
});

describe('keeping store: a Mosaic server (steps 4-5, AF-03)', () => {
  it('given an address answering as a Mosaic server, when chosen, then the server at that address keeps the vault', async () => {
    // Arrange
    const { store, kept, checkServer } = setup({ platform: 'desktop', folders: null });
    store.getState().select('server');
    store.getState().setAddress('https://self-hosted.example.org');

    // Act
    await store.getState().submit();

    // Assert
    expect(checkServer).toHaveBeenCalledWith('https://self-hosted.example.org');
    expect(kept).toEqual([{ kind: 'server', url: 'https://self-hosted.example.org' }]);
  });

  it.each([['no-answer'], ['not-mosaic'], ['invalid-address']] as const)(
    'given an address whose check says %s, when chosen, then says so and keeps the choice open',
    async (outcome) => {
      // Arrange
      const { store, kept } = setup({
        check: (address) => Promise.resolve({ outcome, url: address } as ServerCheck),
      });
      store.getState().select('server');

      // Act
      await store.getState().submit();

      // Assert
      expect(store.getState()).toMatchObject({
        step: 'question',
        option: 'server',
        problem: outcome,
        problemAddress: HOSTED,
        checking: false,
      });
      expect(kept).toEqual([]);
    },
  );

  it('given a problem said, when the address is changed, then the problem is forgotten', async () => {
    // Arrange
    const { store } = setup({
      platform: 'android',
      check: (address) => Promise.resolve({ outcome: 'no-answer', url: address }),
    });
    store.getState().select('server');
    await store.getState().submit();

    // Act
    store.getState().setAddress('https://other.example.org');

    // Assert
    expect(store.getState().problem).toBeNull();
    expect(store.getState().address).toBe('https://other.example.org');
  });

  it('given the web version, when the address is changed, then it stays the one it is served with', () => {
    // Arrange
    const { store } = setup();

    // Act
    store.getState().setAddress('https://other.example.org');

    // Assert
    expect(store.getState().addressEditable).toBe(false);
    expect(store.getState().address).toBe(HOSTED);
  });

  it('given a build without a server, when asked, then the address is empty to type', () => {
    // Act
    const { store } = setup({ platform: 'desktop', serverUrl: null });

    // Assert
    expect(store.getState().address).toBe('');
  });
});

describe('keeping store: the vault folder (step 2, AF-02)', () => {
  async function atFolder(folders: VaultFolderPicker) {
    const setupDone = setup({ platform: 'desktop', folders });
    setupDone.store.getState().select('device');
    await setupDone.store.getState().submit();
    return setupDone;
  }

  it('given the default folder, when used, then the answer is kept', async () => {
    // Arrange
    const { store, kept } = await atFolder(picker());

    // Act
    await store.getState().keepDefaultFolder();

    // Assert
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(store.getState().step).toBe('kept');
  });

  it('given another folder chosen, when it can be read and written, then the answer is kept', async () => {
    // Arrange
    const { store, kept } = await atFolder(picker());

    // Act
    await store.getState().chooseFolder();

    // Assert
    expect(kept).toEqual([{ kind: 'device' }]);
  });

  it('given a folder that cannot be read or written, when chosen, then says so and asks for another (AF-02)', async () => {
    // Arrange
    const choose = vi.fn((): Promise<VaultFolderChoice> =>
      Promise.resolve({ kind: 'unusable', folder: '/mnt/read-only' }),
    );
    const { store, kept } = await atFolder(picker({ choose }));

    // Act
    await store.getState().chooseFolder();

    // Assert
    expect(store.getState()).toMatchObject({ step: 'folder', unusableFolder: '/mnt/read-only', pickingFolder: false });
    expect(kept).toEqual([]);
  });

  it('given a picker that fails, when a folder is chosen, then it is said unusable, the folder unnamed (AF-02)', async () => {
    // Arrange
    const { store } = await atFolder(picker({ choose: () => Promise.reject(new Error('no dialog')) }));

    // Act
    await store.getState().chooseFolder();

    // Assert
    expect(store.getState().unusableFolder).toBe('');
  });

  it('given the picker cancelled, when a folder is chosen, then nothing changes', async () => {
    // Arrange
    const { store, kept } = await atFolder(picker({ choose: () => Promise.resolve({ kind: 'cancelled' }) }));

    // Act
    await store.getState().chooseFolder();

    // Assert
    expect(store.getState()).toMatchObject({ step: 'folder', unusableFolder: null, pickingFolder: false });
    expect(kept).toEqual([]);
  });

  it('given an unusable folder said, when another is chosen, then the answer is kept', async () => {
    // Arrange
    const choose = vi
      .fn<() => Promise<VaultFolderChoice>>()
      .mockResolvedValueOnce({ kind: 'unusable', folder: '/mnt/read-only' })
      .mockResolvedValueOnce({ kind: 'chosen', folder: '/home/ada/Notes' });
    const { store, kept } = await atFolder(picker({ choose }));
    await store.getState().chooseFolder();

    // Act
    await store.getState().chooseFolder();

    // Assert
    expect(store.getState().unusableFolder).toBeNull();
    expect(kept).toEqual([{ kind: 'device' }]);
  });
});

describe('keeping store: a folder on this computer (UC-56 step 1)', () => {
  async function atRemoteFolder(remoteFolders: RemoteFolderPicker) {
    const setupDone = setup({ platform: 'desktop', folders: picker(), remoteFolders });
    setupDone.store.getState().select('folder');
    await setupDone.store.getState().submit();
    await setupDone.store.getState().keepDefaultFolder();
    return setupDone;
  }

  it('given the Windows or Linux app, when the folder is answered, then the vault folder comes first, then the folder to sync through', async () => {
    // Arrange
    const { store, kept } = setup({ platform: 'desktop', folders: picker(), remoteFolders: remotePicker().picker });
    store.getState().select('folder');
    await store.getState().submit();

    // Act
    await store.getState().keepDefaultFolder();

    // Assert
    expect(store.getState().step).toBe('remote');
    expect(kept).toEqual([]);
  });

  it.each(['empty', 'vault'] as const)(
    'given a folder that is usable and %s, when chosen, then the vault is kept through it',
    async (contents) => {
      // Arrange
      const { picker: remoteFolders } = remotePicker({ kind: 'chosen', folder: '/home/ada/Sync', contents });
      const { store, kept } = await atRemoteFolder(remoteFolders);

      // Act
      await store.getState().chooseRemoteFolder();

      // Assert
      expect(kept).toEqual([{ kind: 'folder', path: '/home/ada/Sync' }]);
      expect(store.getState()).toMatchObject({ step: 'kept', remoteContents: contents });
    },
  );

  it.each([
    [{ kind: 'overlaps', folder: '/home/ada/Documents' }, 'overlaps'],
    [{ kind: 'not-empty', folder: '/home/ada/Downloads' }, 'not-empty'],
    [{ kind: 'unusable', folder: '/mnt/read-only' }, 'unusable'],
  ] as const)('given %o, when chosen, then says why and asks for another', async (choice, problem) => {
    // Arrange
    const { store, kept } = await atRemoteFolder(remotePicker(choice).picker);

    // Act
    await store.getState().chooseRemoteFolder();

    // Assert
    expect(store.getState()).toMatchObject({
      step: 'remote',
      remoteProblem: problem,
      remoteProblemFolder: choice.folder,
      pickingFolder: false,
    });
    expect(kept).toEqual([]);
  });

  it('given the picker cancelled or failing, when a folder is chosen, then nothing is kept', async () => {
    // Arrange
    const choose = vi
      .fn<() => Promise<RemoteFolderChoice>>()
      .mockResolvedValueOnce({ kind: 'cancelled' })
      .mockRejectedValueOnce(new Error('no dialog'));
    const { store, kept } = await atRemoteFolder({ choose });

    // Act
    await store.getState().chooseRemoteFolder();
    const afterCancel = store.getState().remoteProblem;
    await store.getState().chooseRemoteFolder();

    // Assert
    expect(afterCancel).toBeNull();
    expect(store.getState()).toMatchObject({ step: 'remote', remoteProblem: 'unusable', remoteProblemFolder: null });
    expect(kept).toEqual([]);
  });

  it('given an app with no folder picker, when the folder is picked, then it is not chosen', () => {
    // Arrange
    const { store } = setup({ platform: 'desktop', folders: picker() });

    // Act
    store.getState().select('folder');

    // Assert
    expect(store.getState().option).toBeNull();
  });
});

describe('keeping store: Dropbox (UC-57 step 1)', () => {
  function connectable(contents: 'empty' | 'vault' = 'empty', connect = () => Promise.resolve()) {
    const dropbox = { connect: vi.fn(connect), contents: vi.fn(() => Promise.resolve(contents)) };
    return dropbox;
  }

  it('given a build with the Dropbox app key, when Dropbox is answered on the web, then it is connected and kept, with what the app folder holds', async () => {
    // Arrange
    const dropbox = connectable('vault');
    const { store, kept } = setup({ dropbox });
    store.getState().select('dropbox');

    // Act
    await store.getState().submit();
    const asked = store.getState().step;
    await store.getState().connectDropbox();

    // Assert
    expect(asked).toBe('dropbox');
    expect(dropbox.connect).toHaveBeenCalledOnce();
    expect(kept).toEqual([{ kind: 'dropbox' }]);
    expect(store.getState().remoteContents).toBe('vault');
  });

  it('given the Windows or Linux app, when Dropbox is connected, then the vault folder is asked next, then the answer kept', async () => {
    // Arrange
    const { store, kept } = setup({ platform: 'desktop', folders: picker(), dropbox: connectable() });
    store.getState().select('dropbox');
    await store.getState().submit();

    // Act
    await store.getState().connectDropbox();
    const step = store.getState().step;
    await store.getState().keepDefaultFolder();

    // Assert
    expect(step).toBe('folder');
    expect(kept).toEqual([{ kind: 'dropbox' }]);
  });

  it.each([
    [new DropboxPortTakenError(), new DropboxPortTakenError().message],
    [new Error('boom'), 'Dropbox could not be connected: try again.'],
  ])(
    'given connecting fails (%s), when Dropbox is connected, then it says why and stays to connect again',
    async (error, said) => {
      // Arrange
      const { store, kept } = setup({ dropbox: connectable('empty', () => Promise.reject(error)) });
      store.getState().select('dropbox');
      await store.getState().submit();

      // Act
      await store.getState().connectDropbox();

      // Assert
      expect(store.getState().dropboxProblem).toBe(said);
      expect(store.getState().step).toBe('dropbox');
      expect(kept).toEqual([]);
    },
  );

  it('given the web version back from Dropbox without it, when asked again, then Dropbox stays chosen with why', () => {
    // Act
    const { store } = setup({ dropbox: connectable(), dropboxProblem: 'Dropbox could not be connected: try again.' });

    // Assert
    expect(store.getState().step).toBe('dropbox');
    expect(store.getState().option).toBe('dropbox');
    expect(store.getState().dropboxProblem).toBe('Dropbox could not be connected: try again.');
  });

  it('given a build without the Dropbox app key, when Dropbox is connected anyway, then nothing happens', async () => {
    // Arrange
    const { store } = setup();

    // Act
    await store.getState().connectDropbox();

    // Assert
    expect(store.getState().dropboxConfigured).toBe(false);
    expect(store.getState().step).toBe('question');
  });
});
