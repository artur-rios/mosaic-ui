import { DropboxPortTakenError, type Keeping, type ServerCheck } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { PlatformKind } from '../platform/detect';
import {
  createKeepingStore,
  type FirstOpenDropbox,
  type RemoteFolderPicker,
  type VaultFolderPicker,
} from '../stores/keeping-store';
import { BROWSER_WARNING, FirstOpenScreen, WEB_SERVER_HINT } from './FirstOpenScreen';

const HOSTED = 'https://mosaic-api.example.com';

interface Setup {
  platform?: PlatformKind;
  serverUrl?: string | null;
  check?: (address: string) => Promise<ServerCheck>;
  folders?: VaultFolderPicker | null;
  remoteFolders?: RemoteFolderPicker | null;
  dropbox?: FirstOpenDropbox | null;
}

function show({
  platform = 'web',
  check = (address: string): Promise<ServerCheck> =>
    Promise.resolve({ outcome: 'mosaic', url: address, version: '1.0.0' }),
  folders = null,
  remoteFolders = null,
  dropbox = null,
}: Setup = {}) {
  const kept: Keeping[] = [];
  const store = createKeepingStore({
    platform,
    serverUrl: HOSTED,
    checkServer: check,
    folders,
    remoteFolders,
    dropbox,
    onKept: (keeping) => kept.push(keeping),
  });
  render(<FirstOpenScreen store={store} />);
  return { kept, user: userEvent.setup() };
}

const desktopFolders: VaultFolderPicker = {
  defaultFolder: () => Promise.resolve('/home/ada/Documents/Mosaic'),
  useDefault: () => Promise.resolve({ kind: 'chosen', folder: '/home/ada/Documents/Mosaic' }),
  choose: () => Promise.resolve({ kind: 'unusable', folder: '/mnt/cdrom' }),
  current: () => Promise.resolve('/home/ada/Documents/Mosaic'),
};

describe('FirstOpenScreen (UC-54)', () => {
  it('given the desktop app, when shown, then asks where to keep the data as a radio group, the later ways listed but not selectable', () => {
    // Act
    show({
      platform: 'desktop',
      folders: desktopFolders,
      remoteFolders: { choose: () => Promise.resolve({ kind: 'cancelled' }) },
    });

    // Assert
    expect(screen.getByRole('heading', { name: 'Where should Mosaic keep your data?' })).toBeTruthy();
    const group = screen.getByRole('radiogroup', { name: 'Where should Mosaic keep your data?' });
    expect(group).toBeTruthy();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('value'))).toEqual([
      'device',
      'folder',
      'dropbox',
      'onedrive',
      'server',
    ]);
    for (const name of ['Dropbox', 'OneDrive']) {
      const radio = screen.getByRole('radio', { name });
      expect(radio).toHaveProperty('disabled', true);
      expect(radio.getAttribute('aria-describedby')).not.toBeNull();
    }
    expect(screen.getByRole('radio', { name: 'A folder on this computer' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('radio', { name: 'On this device only' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('radio', { name: 'A Mosaic server' })).toHaveProperty('disabled', false);
  });

  it('given the web version, when shown, then no folder on this computer is offered (FR-RM-02)', () => {
    // Act
    show();

    // Assert
    expect(screen.queryByRole('radio', { name: 'A folder on this computer' })).toBeNull();
  });

  it('given the web version, when this device is picked, then warns that clearing the site data deletes the vault before confirming (AF-01)', async () => {
    // Arrange
    const { kept, user } = show();

    // Act
    await user.click(screen.getByRole('radio', { name: 'On this device only' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(BROWSER_WARNING);
    expect(kept).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Keep it in this browser' }));
    expect(kept).toEqual([{ kind: 'device' }]);
  });

  it('given the keyboard, when the question is answered with it, then it is answered', async () => {
    // Arrange
    const { kept, user } = show({ platform: 'android' });

    // Act
    await user.tab();
    await user.keyboard(' ');
    await user.keyboard('{Enter}');

    // Assert
    expect(kept).toEqual([{ kind: 'device' }]);
  });

  it('given the web version, when the server is picked, then its address shows read-only with why', async () => {
    // Arrange
    const { user } = show();

    // Act
    await user.click(screen.getByRole('radio', { name: 'A Mosaic server' }));

    // Assert
    const address = screen.getByRole('textbox', { name: 'Server address' });
    expect(address).toHaveProperty('value', HOSTED);
    expect(address).toHaveProperty('readOnly', true);
    expect(screen.getByText(WEB_SERVER_HINT)).toBeTruthy();
  });

  it('given the desktop app, when another server address is typed and it answers as Mosaic, then that server is kept', async () => {
    // Arrange
    const { kept, user } = show({ platform: 'android' });
    await user.click(screen.getByRole('radio', { name: 'A Mosaic server' }));
    const address = screen.getByRole('textbox', { name: 'Server address' });

    // Act
    await user.clear(address);
    await user.type(address, 'https://self-hosted.example.org');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(kept).toEqual([{ kind: 'server', url: 'https://self-hosted.example.org' }]);
  });

  it('given an address that does not answer, when the server is chosen, then says so and the question stays (AF-03)', async () => {
    // Arrange
    const { kept, user } = show({ check: (url) => Promise.resolve({ outcome: 'no-answer', url }) });
    await user.click(screen.getByRole('radio', { name: 'A Mosaic server' }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(
      `The server at ${HOSTED} does not answer. Check the address and your connection, or choose another way to keep your data.`,
    );
    expect(screen.getByRole('radio', { name: 'A Mosaic server' })).toHaveProperty('checked', true);
    expect(kept).toEqual([]);
  });

  it('given an address that is not a Mosaic server, when the server is chosen, then says so (AF-03)', async () => {
    // Arrange
    const { user } = show({ check: (url) => Promise.resolve({ outcome: 'not-mosaic', url }) });
    await user.click(screen.getByRole('radio', { name: 'A Mosaic server' }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(
      `${HOSTED} answers, but not as a Mosaic server. Check the address, or choose another way to keep your data.`,
    );
  });

  it('given nothing picked, when continued, then asks to choose', async () => {
    // Arrange
    const { user } = show();

    // Act
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('Choose where to keep your data.');
  });

  it('given the desktop app, when answered, then the vault folder is asked, the default offered, and an unusable folder said (step 2, AF-02)', async () => {
    // Arrange
    const { kept, user } = show({ platform: 'desktop', folders: desktopFolders });
    await user.click(screen.getByRole('radio', { name: 'On this device only' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const heading = await screen.findByRole('heading', { name: 'Where should the vault folder be?' });
    expect(document.activeElement).toBe(heading);

    // Act
    await user.click(screen.getByRole('button', { name: 'Choose another folder…' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'Mosaic cannot read and write /mnt/cdrom. Choose another folder.',
    );
    await user.click(screen.getByRole('button', { name: 'Use /home/ada/Documents/Mosaic' }));
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(screen.getByRole('status').textContent).toBe('Opening Mosaic…');
  });

  it('given the desktop app, when a folder on this computer is answered, then the folder to sync through is asked after the vault folder, and one inside the vault folder refused (UC-56)', async () => {
    // Arrange
    let answer = 0;
    const remoteFolders: RemoteFolderPicker = {
      choose: () => {
        answer += 1;
        return Promise.resolve(
          answer === 1
            ? { kind: 'overlaps', folder: '/home/ada/Documents/Mosaic/sync' }
            : { kind: 'chosen', folder: '/home/ada/Sync', contents: 'empty' },
        );
      },
    };
    const { kept, user } = show({ platform: 'desktop', folders: desktopFolders, remoteFolders });
    await user.click(screen.getByRole('radio', { name: 'A folder on this computer' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('button', { name: 'Use /home/ada/Documents/Mosaic' }));
    const heading = await screen.findByRole('heading', { name: 'Which folder should Mosaic sync through?' });
    expect(document.activeElement).toBe(heading);

    // Act
    await user.click(screen.getByRole('button', { name: 'Choose the folder…' }));
    const refused = screen.getByRole('alert').textContent;
    await user.click(screen.getByRole('button', { name: 'Choose the folder…' }));

    // Assert
    expect(refused).toBe(
      '/home/ada/Documents/Mosaic/sync is the vault folder, inside it or holds it. Choose a folder apart from the vault folder.',
    );
    expect(kept).toEqual([{ kind: 'folder', path: '/home/ada/Sync' }]);
  });
});

describe('FirstOpenScreen, Dropbox (UC-57)', () => {
  it('given a build without the Dropbox app key, when shown, then Dropbox is listed as not configured in this build', () => {
    // Act
    show();

    // Assert
    const radio = screen.getByRole('radio', { name: 'Dropbox' });
    expect(radio).toHaveProperty('disabled', true);
    expect(screen.getByText('Dropbox is not configured in this build of Mosaic.')).toBeTruthy();
  });

  it('given a build with the Dropbox app key, when Dropbox is chosen and connected, then the answer is kept', async () => {
    // Arrange
    const connect = vi.fn(() => Promise.resolve());
    const { kept, user } = show({ dropbox: { connect, contents: () => Promise.resolve('empty') } });

    // Act
    await user.click(screen.getByRole('radio', { name: 'Dropbox' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const heading = await screen.findByRole('heading', { name: 'Connect your Dropbox' });
    await user.click(screen.getByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    expect(heading).toBeTruthy();
    expect(connect).toHaveBeenCalledOnce();
    expect(kept).toEqual([{ kind: 'dropbox' }]);
  });

  it('given connecting Dropbox fails, when connected, then the reason is an alert', async () => {
    // Arrange
    const { user } = show({
      dropbox: { connect: () => Promise.reject(new DropboxPortTakenError()), contents: () => Promise.resolve('empty') },
    });
    await user.click(screen.getByRole('radio', { name: 'Dropbox' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(new DropboxPortTakenError().message);
  });

  it('given the browser, when keeping the data on this device is chosen, then its warning looks like one and not like an error', async () => {
    // Arrange
    const { user } = show();

    // Act
    await user.click(screen.getByRole('radio', { name: 'On this device only' }));

    // Assert
    expect([...screen.getByRole('alert').classList]).toContain('vault-warning');
  });

  it('given the question, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show();

    // Assert
    expect([...screen.getByRole('form').classList]).toEqual(expect.arrayContaining(['screen-steps', 'screen-card']));
  });

  it('given the answer kept, when it says "Opening Mosaic…", then it is a state line', async () => {
    // Arrange
    const { user } = show();

    // Act
    await user.click(screen.getByRole('radio', { name: 'On this device only' }));
    await user.click(screen.getByRole('button', { name: 'Keep it in this browser' }));

    // Assert
    const line = await screen.findByRole('status');
    expect(line.textContent).toBe('Opening Mosaic…');
    expect([...line.classList]).toContain('state-note');
  });
});
