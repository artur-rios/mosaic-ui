import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  PROJECT_KIND,
  SessionEndedError,
  writeProjectRecord,
} from '@mosaic/core';
import { keyReplacementWorld, LIGHT, PROJECT_A, PROJECT_B, type World, type WorldDevice } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { AgentProjectsCancelledError, deviceProjects, formatDeviceProjects, listDevices } from './devices';
import { syncNow } from './sync';
import { listTasks } from './task';

// UC-60 from the CLI, on both sides, on a vault on a server (the in-memory remote answering as one), with real keys: the
// CLI as the full device changing an agent device's projects, and the CLI as the agent device that loses one.

const TEXT = new TextEncoder();
let world: World | null = null;

afterEach(() => {
  world?.close();
  world = null;
});

const noTerminal: Terminal = {
  interactive: false,
  ask: () => Promise.reject(new Error('Not asked.')),
  readStdin: () => Promise.resolve(''),
};

function answering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

/** The CLI as `device` of the world's server vault: its keychain, its data folder and the remote. */
async function cliOf(w: World, device: WorldDevice, terminal: Terminal = noTerminal) {
  await new DeviceSessionStore(device.storage).save({
    accountId: 'account',
    deviceId: device.id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  return createFakeServices({
    terminal,
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => defined(w.memory).as(device.id),
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage: device.storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: device.store,
        vault: device.vaultFiles,
        trash: device.trash,
        migration: { applied: 0, schemaVersion: 2 },
        close: () => undefined,
      }),
  });
}

function project(device: WorldDevice, keyId: string, name: string, key: string) {
  return device.engine.save({
    kind: PROJECT_KIND,
    name,
    contentKeyId: keyId,
    body: writeProjectRecord({ kind: 'Normal', name, key, contentKeyId: keyId, inbox: false, createdAt: 1 }, 1),
  });
}

/** A server vault with the CLI (a full device), a phone, projects Website (A) and API (B), and an agent device. */
async function vault(agentOf = [PROJECT_A]) {
  world = await keyReplacementWorld('server');
  const cli = await world.device('Mosaic CLI on Linux');
  const phone = await world.device('Phone');
  const agent = await world.device('Agent', { agentOf });
  await project(phone, PROJECT_A, 'Website', 'WEB');
  await project(phone, PROJECT_B, 'API', 'API');
  const older = await phone.engine.save({
    kind: 'note',
    name: 'older',
    body: TEXT.encode('older'),
    contentKeyId: PROJECT_B,
  });
  await phone.engine.sync();
  await cli.engine.sync();
  await agent.engine.sync();
  return { w: world, cli, phone, agent, older };
}

const warn = () => undefined;

describe('mosaic device projects (UC-60)', () => {
  it('given an agent device, when its projects are asked for, then they are named', async () => {
    // Arrange
    const { w, cli, agent } = await vault([PROJECT_A, PROJECT_B]);

    // Act
    const report = await deviceProjects(await cliOf(w, cli), { deviceId: agent.id, input: false }, warn);
    const list = await listDevices(await cliOf(w, cli), warn);

    // Assert
    expect(report).toEqual({
      deviceId: agent.id,
      name: 'Agent',
      projects: [
        { keyId: PROJECT_B, projectId: expect.any(String) as string, name: 'API' },
        { keyId: PROJECT_A, projectId: expect.any(String) as string, name: 'Website' },
      ],
      added: [],
      removed: [],
      keyReplacements: [],
    });
    expect(formatDeviceProjects(report)).toBe("Agent's projects: API, Website.");
    expect(list.devices.find((each) => each.id === agent.id)?.projectNames).toEqual(['Website', 'API']);
  });

  it('given --add by key, when run, then the agent device holds the project and reads its older items at its next sync', async () => {
    // Arrange
    const { w, cli, agent, older } = await vault();

    // Act
    const report = await deviceProjects(await cliOf(w, cli), { deviceId: agent.id, add: ['api'], input: false }, warn);
    await syncNow(await cliOf(w, agent), warn);

    // Assert
    expect(report.added).toEqual([{ keyId: PROJECT_B, projectId: expect.any(String) as string, name: 'API' }]);
    expect(report.projects.map((each) => each.name)).toEqual(['API', 'Website']);
    expect(formatDeviceProjects(report)).toContain(
      'Given: API. It reads their items, older ones too, at its next sync.',
    );
    expect((await agent.items.get(older.itemId))?.body).toEqual(TEXT.encode('older'));
  });

  it('given --remove by name, when run, then the key is replaced, and the agent CLI says once what it lost and refuses the project from then on', async () => {
    // Arrange
    const { w, cli, agent } = await vault([PROJECT_A, PROJECT_B]);
    const progress: string[] = [];
    const said: string[] = [];

    // Act
    const report = await deviceProjects(
      await cliOf(w, cli),
      { deviceId: agent.id, remove: ['API'], input: false, limits: LIGHT },
      (code, message) => {
        if (code === 'project-key-replacement-progress') {
          progress.push(message);
        }
      },
    );
    const agentCli = await cliOf(w, agent);
    await syncNow(agentCli, (code, message) => {
      if (code === 'projects-taken-away') {
        said.push(message);
      }
    });
    await syncNow(agentCli, (code) => {
      expect(code).not.toBe('projects-taken-away');
    });
    const act = listTasks(agentCli, warn, { project: 'API' });

    // Assert
    expect(report.removed.map((each) => each.name)).toEqual(['API']);
    expect(report.keyReplacements).toEqual([{ keyId: PROJECT_B, state: 'replaced' }]);
    expect(progress).toEqual(['Taking “API” away (1 of 1): replacing its key.']);
    expect(formatDeviceProjects(report)).toContain(
      'The key of “API” is replaced, sealed only to the devices that keep it.',
    );
    expect(said).toEqual([
      'The project “API” was taken from this agent device by a full device: its items are no longer on it.',
    ]);
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('no longer has the project “API”');
    expect([...defined(await new AgentKeyStore(agent.storage).load()).contentKeys.keys()]).toEqual([PROJECT_A]);
  });

  it('given its last project, with --no-input, when removed, then it is refused, exit 8, and nothing changes (AF-01)', async () => {
    // Arrange
    const { w, cli, agent } = await vault();

    // Act
    const act = deviceProjects(await cliOf(w, cli), { deviceId: agent.id, remove: ['WEB'], input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'agent-last-project' });
    expect(exitCodeFor('agent-last-project')).toBe(8);
    expect((await defined(w.memory).listDevices()).devices.find((each) => each.id === agent.id)?.projects).toEqual([
      PROJECT_A,
    ]);
  });

  it('given its last project, at a terminal, when the person agrees, then the device is removed instead (AF-01)', async () => {
    // Arrange
    const { w, cli, agent } = await vault();
    const { terminal, ask } = answering('y');

    // Act
    const report = await deviceProjects(
      await cliOf(w, cli, terminal),
      { deviceId: agent.id, remove: ['WEB'], input: true, limits: LIGHT },
      warn,
    );

    // Assert
    expect(ask.mock.calls[0]?.[0]).toContain('Remove the device instead?');
    expect(report.deviceRemoval).toMatchObject({ removed: true, deviceId: agent.id });
    expect((await defined(w.memory).listDevices()).devices.map((each) => each.id)).not.toContain(agent.id);
  });

  it('given its last project, at a terminal, when the person declines, then nothing changes (AF-01)', async () => {
    // Arrange
    const { w, cli, agent } = await vault();
    const { terminal } = answering('n');

    // Act
    const act = deviceProjects(
      await cliOf(w, cli, terminal),
      { deviceId: agent.id, remove: ['WEB'], input: true },
      warn,
    );

    // Assert
    await expect(act).rejects.toThrow(AgentProjectsCancelledError);
    expect((await defined(w.memory).listDevices()).devices.find((each) => each.id === agent.id)?.projects).toEqual([
      PROJECT_A,
    ]);
  });

  it('given an agent CLI, when it changes a device’s projects, then it is refused (FR-CL-12)', async () => {
    // Arrange
    const { w, phone, agent } = await vault();

    // Act
    const act = deviceProjects(await cliOf(w, agent), { deviceId: phone.id, add: ['API'], input: false }, warn);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });

  it('given a project no one has, when given, then it is not found', async () => {
    // Arrange
    const { w, cli, agent } = await vault();

    // Act
    const act = deviceProjects(await cliOf(w, cli), { deviceId: agent.id, add: ['NOPE'], input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'project-not-found' });
  });
});
