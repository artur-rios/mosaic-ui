import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { PROJECT_KIND, writeProjectRecord } from '../projects/project-records';
import { KeyReplacementHeldError, RemoteUnavailableError } from '../remotes/errors';
import type { Remote } from '../remotes/remote';
import type { SyncReport } from '../sync/sync-engine';
import {
  keyReplacementWorld,
  PROJECT_A,
  PROJECT_B,
  type Backend,
  type World,
  type WorldDevice,
} from '../testing/key-replacement-world';
import { AgentKeyStore } from '../vault/agent-keys';
import { KeyReplacer } from '../vault/replace-keys';
import { AgentProjects, namedProjects, type AgentProjectsProgress } from './agent-projects';
import { AgentLastProjectError } from './errors';

// UC-60, changing an agent device's projects, on the three kinds of remote: the in-memory remote answering as a Mosaic
// server does, a folder (UC-56) and Dropbox through the fake (UC-57). Real keys, seals, signatures and sync throughout.

const TEXT = new TextEncoder();
let world: World | null = null;

afterEach(() => {
  world?.close();
  world = null;
});

async function setUp(backend: Backend): Promise<World> {
  world = await keyReplacementWorld(backend);
  return world;
}

async function synced(device: WorldDevice): Promise<SyncReport> {
  const report = await device.engine.sync();
  expect(report.state.status).toBe('synced');
  return report;
}

function note(device: WorldDevice, keyId: string, text: string) {
  return device.engine.save({ kind: 'note', name: text, body: TEXT.encode(text), contentKeyId: keyId });
}

/** The record of the project whose key is `keyId`, named `name`, as a full device makes it. */
function project(device: WorldDevice, keyId: string, name: string) {
  return device.engine.save({
    kind: PROJECT_KIND,
    name,
    contentKeyId: keyId,
    body: writeProjectRecord(
      { kind: 'Normal', name, key: name.slice(0, 3).toUpperCase(), contentKeyId: keyId, inbox: false, createdAt: 1 },
      1,
    ),
  });
}

/** `remote` failing, once, the first call of `method`, before it reaches the remote. */
function failingOnce(remote: Remote, method: keyof Remote): Remote {
  let failed = false;
  return new Proxy(remote, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') {
        return value;
      }
      return (...args: unknown[]) => {
        if (property === method && !failed) {
          failed = true;
          return Promise.reject(new RemoteUnavailableError());
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

function projectsOf(device: WorldDevice, remote: Remote = device.remote): AgentProjects {
  return new AgentProjects({
    remote: () => remote,
    storage: () => Promise.resolve(device.storage),
    replacement: new KeyReplacer({
      remote: () => remote,
      storage: () => Promise.resolve(device.storage),
      keys: device.contentKeys,
      sync: device.engine,
      limits: { opsLimit: 1, memLimit: 8192 },
      renewalMs: 0,
    }),
  });
}

async function projectsListed(device: WorldDevice, of: WorldDevice): Promise<string[] | null> {
  return (await device.remote.listDevices()).devices.find((each) => each.id === of.id)?.projects ?? null;
}

describe.each<Backend>(['server', 'folder', 'dropbox'])('AgentProjects on a %s (UC-60)', (backend) => {
  it('given a project with items older than the agent device has synced, when a full device gives it the project, then its next sync holds them all', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
    const older = await note(laptop, PROJECT_B, 'older');
    await note(laptop, PROJECT_A, 'own');
    await synced(laptop);
    await synced(agent);
    expect(await agent.items.get(older.itemId)).toBeNull();

    // Act
    const result = await projectsOf(laptop).change(agent.id, { add: [PROJECT_B] });
    await synced(agent);

    // Assert
    expect(result).toEqual({ deviceId: agent.id, added: [PROJECT_B], removed: [], replacements: [] });
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_A, PROJECT_B].sort());
    expect((await agent.items.get(older.itemId))?.body).toEqual(TEXT.encode('older'));
    expect((await new AgentKeyStore(agent.storage).load())?.catchingUp).toBeUndefined();
    expect((await laptop.remote.listDevices()).keysDue?.claim ?? null).toBeNull();
  });

  it('given an agent device with two projects, when one is taken, then its key is replaced for the devices that keep it, and the agent drops its items and says what it lost', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A, PROJECT_B] });
    const keeper = await w.device('Keeper', { agentOf: [PROJECT_B] });
    await project(laptop, PROJECT_B, 'Beta');
    const task = await note(laptop, PROJECT_B, 'task');
    const kept = await note(laptop, PROJECT_A, 'kept');
    await synced(laptop);
    await synced(agent);
    await synced(keeper);
    await agent.engine.save({ itemId: task.itemId, kind: 'note', name: 'task', body: TEXT.encode('unsent') });
    const progress: AgentProjectsProgress[] = [];

    // Act
    const result = await projectsOf(laptop).change(agent.id, { remove: [PROJECT_B] }, (step) => progress.push(step));
    const report = await synced(agent);

    // Assert
    expect(result).toMatchObject({ removed: [PROJECT_B], replacements: [{ keyId: PROJECT_B, state: 'replaced' }] });
    expect(progress[0]).toMatchObject({ removal: 1, removals: 1, keyId: PROJECT_B });
    const successor = (await laptop.remote.listContentKeys()).find((key) => key.replaces === PROJECT_B);
    expect(successor).toBeDefined();
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_A]);
    expect(await projectsListed(laptop, keeper)).toEqual([successor?.keyId]);
    expect(report.takenAway).toEqual({
      projects: [{ id: expect.any(String) as string, key: 'BET', name: 'Beta' }],
      unsentChanges: 1,
    });
    expect(await agent.items.get(task.itemId)).toBeNull();
    expect(await agent.items.get(kept.itemId)).not.toBeNull();
    const keys = await new AgentKeyStore(agent.storage).load();
    expect([...(keys?.contentKeys.keys() ?? [])]).toEqual([PROJECT_A]);
    expect(keys?.lost).toBeUndefined();
    // Synced again, nothing more is said: the loss is told once.
    expect((await synced(agent)).takenAway).toBeUndefined();
    await synced(keeper);
    expect((await keeper.items.get(task.itemId))?.contentKeyId).toBe(successor?.keyId);
  });

  it('given its only project, when it is taken, then it is refused before anything changes (AF-01)', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });

    // Act
    const act = projectsOf(laptop).change(agent.id, { remove: [PROJECT_A] });

    // Assert
    await expect(act).rejects.toThrow(AgentLastProjectError);
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_A]);
    expect((await laptop.remote.listDevices()).keysDue?.contentKeyIds).toEqual([]);
  });

  it('given its only project taken while another is given, when changed at once, then both are done in order', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });

    // Act
    const result = await projectsOf(laptop).change(agent.id, { add: [PROJECT_B], remove: [PROJECT_A] });

    // Assert
    expect(result).toMatchObject({ added: [PROJECT_B], removed: [PROJECT_A] });
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_B]);
  });

  it('given an agent device offline while a project is taken, when it syncs later, then it catches up and drops it (AF-02)', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A, PROJECT_B] });
    const task = await note(laptop, PROJECT_B, 'task');
    await synced(laptop);
    await synced(agent);
    await projectsOf(laptop).change(agent.id, { remove: [PROJECT_B] });
    await note(laptop, PROJECT_A, 'later');
    await synced(laptop);

    // Act
    await synced(agent);

    // Assert
    expect(await agent.items.get(task.itemId)).toBeNull();
    expect((await agent.items.all()).map((item) => item.name)).toEqual(['later']);
  });

  it('given a replacement interrupted after the project was taken, when the full device runs again, then it resumes and finishes (UC-59 AF-01)', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A, PROJECT_B] });
    await note(laptop, PROJECT_B, 'task');
    await synced(laptop);
    const interrupted = failingOnce(laptop.remote, 'retireContentKey');

    // Act
    const result = await projectsOf(laptop, interrupted).change(agent.id, { remove: [PROJECT_B] });
    const resumed = await laptop.replacer.run();

    // Assert
    expect(result.replacements).toEqual([{ keyId: PROJECT_B, state: 'deferred' }]);
    expect(resumed).toMatchObject({ state: 'replaced' });
    expect((await laptop.remote.listContentKeys()).map((key) => key.keyId)).not.toContain(PROJECT_B);
    expect((await laptop.remote.listDevices()).keysDue).toMatchObject({ contentKeyIds: [], retiringKeyIds: [] });
  });

  it('given the remote unreachable, when the projects are changed, then it fails and nothing changes', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });

    // Act
    const act = projectsOf(laptop, failingOnce(laptop.remote, 'listDevices')).change(agent.id, { add: [PROJECT_B] });

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_A]);
  });

  it('given an agent device, when it changes another agent device’s projects, then it is refused (FR-CL-12)', async () => {
    // Arrange
    const w = await setUp(backend);
    await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
    const other = await w.device('Other', { agentOf: [PROJECT_A] });

    // Act
    const act = projectsOf(agent).change(other.id, { add: [PROJECT_B] });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });

  it('given another full device replacing the keys, when a project is given or taken, then it is refused and nothing changes', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const phone = await w.device('Phone');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A, PROJECT_B] });
    const other = await w.device('Other', { agentOf: [PROJECT_A] });
    await phone.remote.claimKeyReplacement();

    // Act
    const give = projectsOf(laptop).change(other.id, { add: [PROJECT_B] });
    const take = projectsOf(laptop).change(agent.id, { remove: [PROJECT_B] });

    // Assert
    await expect(give).rejects.toThrow(KeyReplacementHeldError);
    await expect(take).rejects.toThrow(KeyReplacementHeldError);
    expect(await projectsListed(laptop, other)).toEqual([PROJECT_A]);
    expect(await projectsListed(laptop, agent)).toEqual([PROJECT_A, PROJECT_B].sort());
  });

  it('given an agent device that keeps a project through its replacement, with a change unsent under the old key retired meanwhile, when it syncs, then the change goes up under the successor', async () => {
    // Arrange: the agent keeps A; A is taken from the other agent, and replaced while the agent is away.
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
    const other = await w.device('Other', { agentOf: [PROJECT_A, PROJECT_B] });
    const task = await note(laptop, PROJECT_A, 'task');
    await synced(laptop);
    await synced(agent);
    await synced(other);
    await agent.engine.save({ itemId: task.itemId, kind: 'note', name: 'task', body: TEXT.encode('agent edit') });

    // Act
    const result = await projectsOf(laptop).change(other.id, { remove: [PROJECT_A] });
    const report = await synced(agent);
    await synced(laptop);

    // Assert
    expect(result.replacements).toEqual([{ keyId: PROJECT_A, state: 'replaced' }]);
    const successor = (await laptop.remote.listContentKeys()).find((key) => key.replaces === PROJECT_A);
    expect((await laptop.remote.listContentKeys()).map((key) => key.keyId)).not.toContain(PROJECT_A);
    expect(report.takenAway).toBeUndefined();
    expect(report.pending).toBe(0);
    const mine = await agent.items.get(task.itemId);
    expect(mine?.contentKeyId).toBe(successor?.keyId);
    expect(mine?.body).toEqual(TEXT.encode('agent edit'));
    expect((await laptop.items.get(task.itemId))?.body).toEqual(TEXT.encode('agent edit'));
  });
});

describe('AgentProjects catching up (UC-60 step 2)', () => {
  it('given a sync interrupted while the agent device reads its feed again, when it syncs next, then it reads it from the start again and only then is caught up', async () => {
    // Arrange
    const w = await setUp('server');
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
    const older = await note(laptop, PROJECT_B, 'older');
    await synced(laptop);
    await synced(agent);
    await projectsOf(laptop).change(agent.id, { add: [PROJECT_B] });
    w.memory?.failNext('getItem', new RemoteUnavailableError());

    // Act
    const stopped = await agent.engine.sync();
    const marked = (await new AgentKeyStore(agent.storage).load())?.catchingUp;
    await synced(agent);

    // Assert
    expect(stopped.state.status).toBe('offline');
    expect(marked).toBe(true);
    expect(await agent.items.get(older.itemId)).not.toBeNull();
    expect((await new AgentKeyStore(agent.storage).load())?.catchingUp).toBeUndefined();
  });

  it('given a project taken and given back before the agent synced, when it syncs, then it keeps the project', async () => {
    // Arrange
    const w = await setUp('server');
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A, PROJECT_B] });
    const task = await note(laptop, PROJECT_B, 'task');
    await synced(laptop);
    await synced(agent);
    w.memory?.failNext('claimKeyReplacement', new RemoteUnavailableError());
    await projectsOf(laptop).change(agent.id, { remove: [PROJECT_B] });

    // Act
    await projectsOf(laptop).change(agent.id, { add: [PROJECT_B] });
    const report = await synced(agent);

    // Assert
    expect(report.takenAway).toBeUndefined();
    expect(await agent.items.get(task.itemId)).not.toBeNull();
  });
});

describe('namedProjects (UC-60 step 1)', () => {
  it("given an agent device's keys, a key and its successor among them, when named, then each project is listed once by name", () => {
    // Arrange
    const projects = [
      { id: 'p1', name: 'Website', contentKeyId: 'k1b' },
      { id: 'p2', name: 'API', contentKeyId: 'k2' },
    ];

    // Act
    const named = namedProjects(['k1', 'k1b', 'k2', 'k9'], projects, new Map([['k1', 'k1b']]));

    // Assert
    expect(named).toEqual([
      { keyId: 'k2', projectId: 'p2', name: 'API' },
      { keyId: 'k1b', projectId: 'p1', name: 'Website' },
      { keyId: 'k9', projectId: null, name: null },
    ]);
  });
});
