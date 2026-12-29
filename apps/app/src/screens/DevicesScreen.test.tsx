import type { AccountDevice, DeviceList } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DevicesState, DevicesStatus } from '../stores/devices-store';
import { createHistoryStore, type HistoryState } from '../stores/history-store';
import type { SignOutState } from '../stores/sign-out-store';
import { DevicesScreen } from './DevicesScreen';
import { DEVICES_PATH, KEY_REPLACEMENT_PATH } from './paths';

function device(id: string, overrides: Partial<AccountDevice> = {}): AccountDevice {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-01T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: new Uint8Array(32),
    ...overrides,
  };
}

const LAPTOP = device('laptop', { name: 'Laptop', current: true });
const PHONE = device('phone', { name: 'Phone', platform: 'Android' });
const AGENT = device('agent', { name: 'Claude', client: 'Cli', kind: 'Agent', projects: ['project-1'] });

function listed(change: Partial<Extract<DevicesStatus, { state: 'listed' }>> = {}, list?: DeviceList): DevicesStatus {
  return {
    state: 'listed',
    list: list ?? {
      devices: [LAPTOP, PHONE, AGENT],
      keysDue: { vaultKey: false, contentKeyIds: [] },
      removedSigners: [],
    },
    confirming: null,
    removing: false,
    removal: null,
    problem: null,
    choices: null,
    changing: null,
    projectsChanged: null,
    ...change,
  };
}

const CHOICES = {
  projects: [
    { id: 'p-web', name: 'Website', contentKeyId: 'project-1' },
    { id: 'p-api', name: 'API', contentKeyId: 'project-2' },
  ],
};

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: DevicesStatus, historyStore?: StoreApi<HistoryState>) {
  const actions = {
    load: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    askToRemove: vi.fn<(device: AccountDevice) => void>(),
    confirm: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    cancel: vi.fn<() => void>(),
    dismiss: vi.fn<() => void>(),
    forget: vi.fn<() => void>(),
    changeProjects: vi.fn<(device: AccountDevice) => void>(),
    toggleProject: vi.fn<(keyId: string) => void>(),
    saveProjects: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    removeInstead: vi.fn<() => void>(),
    cancelProjects: vi.fn<() => void>(),
  };
  const store = createStore<DevicesState>()(() => ({ status, ...actions }));
  const start = vi.fn(() => Promise.resolve());
  const signOut = createStore<SignOutState>()(() => ({
    status: { state: 'idle' },
    start,
    confirm: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(),
    dismiss: vi.fn(),
  }));
  const router = createMemoryRouter(
    [
      {
        path: DEVICES_PATH,
        element: (
          <DevicesScreen store={store} signOut={signOut} {...(historyStore === undefined ? {} : { historyStore })} />
        ),
      },
      { path: KEY_REPLACEMENT_PATH, element: <h1>Replace the keys</h1> },
    ],
    { initialEntries: [DEVICES_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { router, start, ...actions };
}

function item(name: string) {
  return within(screen.getByRole('listitem', { name }));
}

describe('DevicesScreen', () => {
  it("given the history, when a device's Changes by this device is pressed, then the panel opens on its changes (UC-69)", async () => {
    // Arrange
    const deviceChanges = vi.fn(() => Promise.resolve({ entries: [], more: false }));
    const history = createHistoryStore({
      history: () => ({ deviceChanges }) as never,
      projects: null,
      sync: null,
    });
    show(listed(), history);

    // Act
    await userEvent.click(item('Claude').getByRole('button', { name: 'Changes by this device, Claude' }));

    // Assert
    expect(history.getState().subject).toEqual({ kind: 'device', id: 'agent', name: 'Claude' });
    expect(deviceChanges).toHaveBeenCalledWith('agent', { limit: 50 });
  });

  it('given no history, when shown, then no device offers its changes', () => {
    // Act
    show(listed());

    // Assert
    expect(screen.queryByRole('button', { name: /^Changes by this device/u })).toBeNull();
  });

  it('given the screen opened, when shown, then it reads the devices', () => {
    // Act
    const { load } = show({ state: 'loading' });

    // Assert
    expect(load).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Devices' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Loading the devices…');
  });

  it('given the devices, when shown, then each has its details and the device in use is marked (step 1)', () => {
    // Act
    show(listed());

    // Assert
    expect(item('Laptop').getByText('This device')).toBeTruthy();
    expect(item('Laptop').getByText('Linux · Mosaic app · Full device')).toBeTruthy();
    expect(item('Phone').getByText('Android · Mosaic app · Full device')).toBeTruthy();
    expect(item('Phone').queryByText('This device')).toBeNull();
    expect(item('Phone').getByText('December 1, 2026')).toBeTruthy();
    expect(item('Phone').getByText('December 5, 2026')).toBeTruthy();
    expect(item('Claude').getByText('Linux · Mosaic CLI · Agent device')).toBeTruthy();
  });

  it("given an agent device and the vault's projects, when shown, then its projects show by name, and a full device may change them (UC-60 step 1)", async () => {
    // Arrange
    const { changeProjects } = show(listed({ choices: CHOICES }));

    // Act
    await userEvent.click(item('Claude').getByRole('button', { name: "Change Claude's projects" }));

    // Assert
    expect(item('Claude').getByText('Website')).toBeTruthy();
    expect(item('Phone').queryByRole('button', { name: /projects/u })).toBeNull();
    expect(changeProjects).toHaveBeenCalledWith(AGENT);
  });

  it("given the vault's projects cannot be read here, when shown, then the agent device's keys show and its projects cannot be changed", () => {
    // Act
    show(listed());

    // Assert
    expect(item('Claude').getByText('project-1')).toBeTruthy();
    expect(item('Claude').queryByRole('button', { name: "Change Claude's projects" })).toBeNull();
  });

  it('given an agent device in use, when shown, then no device offers to change projects (FR-CL-12)', () => {
    // Act
    show(
      listed(
        { choices: CHOICES },
        {
          devices: [{ ...AGENT, current: true }, PHONE],
          keysDue: null,
          removedSigners: [],
        },
      ),
    );

    // Assert
    expect(screen.queryByRole('button', { name: /projects/u })).toBeNull();
  });

  it("given an agent device's projects open to change, when shown, then saving them is the one main action", () => {
    // Arrange
    const changing = { device: AGENT, chosen: ['project-1'], saving: false, progress: null, lastProject: false };

    // Act
    show(listed({ choices: CHOICES, changing }));

    // Assert
    const dialog = within(screen.getByRole('dialog', { name: "Claude's projects" }));
    expect([...dialog.getByRole('button', { name: 'Save the projects' }).classList]).toEqual(['button-primary']);
    expect([...dialog.getByRole('button', { name: 'Cancel' }).classList]).toEqual([]);
    expect(document.querySelectorAll('.button-primary, button[type="submit"]')).toHaveLength(1);
  });

  it("given the change open, when the User chooses projects and saves, then the vault's projects are offered, the device's chosen (steps 1–2)", async () => {
    // Arrange
    const changing = { device: AGENT, chosen: ['project-1'], saving: false, progress: null, lastProject: false };
    const { toggleProject, saveProjects } = show(listed({ choices: CHOICES, changing }));
    const dialog = within(screen.getByRole('dialog', { name: "Claude's projects" }));

    // Act
    await userEvent.click(dialog.getByRole('checkbox', { name: 'API' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save the projects' }));

    // Assert
    expect(dialog.getByRole('checkbox', { name: 'Website' })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: 'API' })).toHaveProperty('checked', false);
    expect(toggleProject).toHaveBeenCalledWith('project-2');
    expect(saveProjects).toHaveBeenCalled();
  });

  it('given a project being taken away, when shown, then it says which, n of m, and how far its key is replaced (step 4)', () => {
    // Act
    show(
      listed({
        choices: CHOICES,
        changing: {
          device: AGENT,
          chosen: [],
          saving: true,
          lastProject: false,
          progress: {
            removal: 1,
            removals: 2,
            keyId: 'project-2',
            step: { step: 're-encrypting', done: 3, total: 10 },
          },
        },
      }),
    );

    // Assert
    expect(screen.getByRole('status').textContent).toBe(
      'Taking API away (1 of 2): replacing its key. Re-encrypted 3 of 10 items.',
    );
    expect(screen.getByRole('button', { name: 'Saving…' })).toHaveProperty('disabled', true);
  });

  it('given its last project taken, when shown, then removing the device instead is offered, and declining changes nothing (AF-01)', async () => {
    // Arrange
    const changing = { device: AGENT, chosen: [], saving: false, progress: null, lastProject: true };
    const { removeInstead, cancelProjects } = show(listed({ choices: CHOICES, changing }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Claude keeps at least one project' }));

    // Act
    await userEvent.click(dialog.getByRole('button', { name: 'Remove the device instead' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Keep its projects' }));

    // Assert
    expect(removeInstead).toHaveBeenCalled();
    expect(cancelProjects).toHaveBeenCalled();
  });

  it('given the projects changed, when shown, then it says what was given, what was taken and what became of its key', () => {
    // Act
    show(
      listed({
        choices: CHOICES,
        projectsChanged: {
          name: 'Claude',
          result: {
            deviceId: 'agent',
            added: ['project-1'],
            removed: ['project-2'],
            replacements: [{ keyId: 'project-2', state: 'replaced' }],
          },
        },
      }),
    );

    // Assert
    const said = screen.getByRole('status').textContent;
    expect(said).toContain('Given: Website.');
    expect(said).toContain('Taken away: API.');
    expect(said).toContain('The key of API is replaced, sealed only to the devices that keep it.');
  });

  it('given the server unreachable, when the projects were to be changed, then it says so', () => {
    // Act
    show(listed({ choices: CHOICES, problem: { kind: 'offline' } }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain('needs a connection to the server');
  });

  it('given another device, when the User removes it, then its removal is asked to be confirmed (step 2)', async () => {
    // Arrange
    const { askToRemove } = show(listed());

    // Act
    await userEvent.click(item('Phone').getByRole('button', { name: 'Remove' }));

    // Assert
    expect(askToRemove).toHaveBeenCalledExactlyOnceWith(PHONE);
  });

  it('given a removal to confirm, when shown, then it says what happens, and the User confirms or cancels', async () => {
    // Arrange
    const { confirm, cancel } = show(listed({ confirming: PHONE }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Remove Phone?' }));

    // Act
    await userEvent.click(dialog.getByRole('button', { name: 'Remove the device' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(
      dialog.getByText(
        'It is signed out at once, and removes its keys and the account details it kept when it next reaches the server. The files in its vault folder stay.',
      ),
    ).toBeTruthy();
    expect(confirm).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('given the device in use was chosen, when shown, then it is refused and signing out is offered instead (AF-01)', async () => {
    // Arrange
    const { start } = show(listed({ problem: { kind: 'current-device' } }));

    // Act
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Sign out' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(
      "This is the device you are using. Sign it out instead: removing is for the account's other devices.",
    );
    expect(start).toHaveBeenCalledOnce();
  });

  it('given an agent device is in use, when shown, then no device can be removed from it (AF-04)', () => {
    // Act
    show(listed({}, { devices: [PHONE, { ...AGENT, current: true }], keysDue: null, removedSigners: [] }));

    // Assert
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByText('An agent device cannot remove devices. Use a full device.')).toBeTruthy();
  });

  it("given a full device removed, when shown, then it asks to replace the vault's keys with the passphrase, and reminds of the password (step 4, UC-59)", async () => {
    // Arrange
    const keysDue = { vaultKey: true, contentKeyIds: ['personal'], retiringKeyIds: [], claim: null };
    const { router } = show(
      listed({ removal: { name: 'Phone', replacement: { state: 'passphrase-needed', keysDue } } }),
    );
    const said = screen.getByRole('status');

    // Act
    await userEvent.click(within(said).getByRole('link', { name: 'Replace the keys' }));

    // Assert
    expect(said.textContent).toContain('Phone is removed: it is signed out.');
    expect(said.textContent).toContain(
      "The removed device held the vault's keys. Replace them now, with the vault passphrase, so that it cannot open what changes from now on.",
    );
    expect(said.textContent).toContain(
      'If the device was lost or stolen, also change your account password, so it cannot be used to sign in again.',
    );
    expect(router.state.location.pathname).toBe(KEY_REPLACEMENT_PATH);
  });

  it('given an agent device removed and its keys replaced, when shown, then it says so', () => {
    // Act
    show(listed({ removal: { name: 'Claude', replacement: { state: 'replaced' } } }));

    // Assert
    expect(screen.getByRole('status').textContent).toContain(
      'The keys it held are replaced: it cannot read what changes from now on.',
    );
  });

  it("given an agent device removed while offline, when shown, then its projects' keys are due, with the way to replace them", () => {
    // Act
    show(
      listed({
        removal: {
          name: 'Claude',
          replacement: { state: 'deferred', keysDue: { vaultKey: false, contentKeyIds: ['project-1'] } },
        },
      }),
    );

    // Assert
    expect(screen.getByRole('status').textContent).toContain(
      "The removed device held its projects' keys, which are due to be replaced.",
    );
    expect(screen.getByRole('link', { name: 'Replace the keys' })).toBeTruthy();
  });

  it('given a device removed from an account without keys due, when shown, then no replacement is spoken of', () => {
    // Act
    show(listed({ removal: { name: 'Phone', replacement: { state: 'none' } } }));

    // Assert
    expect(screen.getByRole('status').textContent).not.toContain('due to be replaced');
    expect(screen.queryByRole('link', { name: 'Replace the keys' })).toBeNull();
  });

  it.each([
    [
      { kind: 'offline' } as const,
      'Managing devices needs a connection to the server, and this device cannot reach it.',
    ],
    [
      { kind: 'not-found' } as const,
      'This account has no such device any more: it may have been removed from another device.',
    ],
    [
      { kind: 'too-many-attempts', retryAfterSeconds: 90 } as const,
      'Too many removals. Wait 90 seconds and try again.',
    ],
  ])('given the removal did nothing (%j), when shown, then it says why', (problem, text) => {
    // Act
    show(listed({ problem }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(text);
  });

  it('given the list could not be read, when the User tries again, then it is read again', async () => {
    // Arrange
    const { load } = show({ state: 'failed', problem: { kind: 'offline' } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'Managing devices needs a connection to the server, and this device cannot reach it.',
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('given nothing to show yet, when it says "Loading the devices…", then it is a state line', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Loading the devices…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });

  it('given the devices screen, when removing the device is offered, then it carries the destructive look', () => {
    // Arrange
    show(listed({ confirming: PHONE }));

    // Act
    const dialog = within(screen.getByRole('alertdialog', { name: 'Remove Phone?' }));

    // Assert
    expect([...dialog.getByRole('button', { name: 'Remove the device' }).classList]).toContain('button-danger');
    expect([...dialog.getByRole('button', { name: 'Cancel' }).classList]).not.toContain('button-danger');
  });

  it('given the devices, when shown, then Remove on a row is a quiet button', () => {
    // Act
    show(listed());

    // Assert
    expect([...item('Phone').getByRole('button', { name: 'Remove' }).classList]).toEqual(['button-quiet']);
  });
});
