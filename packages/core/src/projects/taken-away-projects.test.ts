import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import type { RecordStore } from '../storage/record-store';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { Projects } from './projects';
import { agentProjectTakenAway, takenAwayText, TakenAwayProjectsRecord } from './taken-away-projects';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function record(): Promise<{ store: RecordStore; taken: TakenAwayProjectsRecord }> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return { store, taken: new TakenAwayProjectsRecord(() => Promise.resolve(store)) };
}

const BETA = { id: 'p-beta', key: 'BET', name: 'Beta' };

/** Projects over no items, with the projects `taken` taken from the device. */
function projectsWith(taken: TakenAwayProjectsRecord): Projects {
  return new Projects({
    items: () => Promise.resolve({ ofKind: () => Promise.resolve([]), get: () => Promise.resolve(null) }),
    sync: {
      save: () => Promise.reject(new Error('Not saved here.')),
      setTrashed: () => Promise.resolve(null),
      deletePermanently: () => Promise.resolve(null),
    },
    keys: { create: () => Promise.reject(new Error('No key made here.')), requireFullDevice: () => Promise.resolve() },
    takenAway: () => taken.list(),
  });
}

describe('TakenAwayProjectsRecord (UC-60 step 5)', () => {
  it('given projects dropped, when the notice is taken twice, then it is said once and the projects stay known', async () => {
    // Arrange
    const { taken } = await record();
    await taken.add({ projects: [BETA], unsentChanges: 2 });

    // Act
    const first = await taken.takeNotice();
    const second = await taken.takeNotice();

    // Assert
    expect(first).toEqual({ projects: [BETA], unsentChanges: 2 });
    expect(second).toBeNull();
    expect(await taken.list()).toEqual([BETA]);
  });

  it.each([['BET'], ['bet'], ['p-beta']])(
    'given a project taken from the agent device, when it is asked for as %s, then it is refused saying why',
    async (asked) => {
      // Arrange
      const { taken } = await record();
      await taken.add({ projects: [BETA], unsentChanges: 0 });

      // Act
      const act = projectsWith(taken).get(asked);

      // Assert
      await expect(act).rejects.toThrow(AgentDeviceRefusedError);
      await expect(act).rejects.toThrow(agentProjectTakenAway('Beta'));
    },
  );

  it('given no project taken, when an unknown project is asked for, then it is not found', async () => {
    // Arrange
    const { taken } = await record();

    // Act
    const found = await projectsWith(taken).get('NOPE');

    // Assert
    expect(found).toBeNull();
  });

  it.each([
    [
      { projects: [BETA], unsentChanges: 0 },
      'The project “Beta” was taken from this agent device by a full device: its items are no longer on it.',
    ],
    [
      { projects: [BETA, { id: 'p2', key: 'GAM', name: 'Gamma' }], unsentChanges: 1 },
      'The projects “Beta”, “Gamma” were taken from this agent device by a full device: their items are no longer on it. 1 change not uploaded yet was lost with them.',
    ],
  ])('given what was dropped, when said, then it names the projects and the changes lost', (taken, text) => {
    // Act
    const said = takenAwayText(taken);

    // Assert
    expect(said).toBe(text);
  });
});
