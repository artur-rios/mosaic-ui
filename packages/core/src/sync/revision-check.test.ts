import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import type { ItemRevision } from '../remotes/remote';
import { checkRevision } from './revision-check';
import { signRevision } from './revision-signature';

const PROJECT_KEY = 'a1111111-0000-4000-8000-000000000000';
const PERSONAL_KEY = 'b2222222-0000-4000-8000-000000000000';

async function device(kind: 'Full' | 'Agent', projects: string[] | null = null) {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const listed: AccountDevice = {
    id: crypto.randomUUID(),
    name: 'Device',
    platform: 'Linux',
    client: kind === 'Agent' ? 'Cli' : 'App',
    kind,
    projects,
    signedInAt: new Date(),
    lastActiveAt: new Date(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: keys.publicKey,
  };
  return { listed, privateKey: keys.privateKey };
}

async function revision(
  signer: { listed: AccountDevice; privateKey: Uint8Array },
  fields: Partial<ItemRevision> = {},
): Promise<ItemRevision> {
  const unsigned = {
    itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
    revision: '4',
    baseRevision: '3',
    contentKeyId: PERSONAL_KEY,
    deviceId: signer.listed.id,
    trashedAt: null,
    content: new Uint8Array([1, 2, 3]),
    ...fields,
  };
  return { ...unsigned, signature: fields.signature ?? (await signRevision(signer.privateKey, unsigned)) };
}

describe('checkRevision (AF-08)', () => {
  it('given a revision a full device of the vault signed, when checked, then it is accepted', async () => {
    const laptop = await device('Full');

    expect(await checkRevision(await revision(laptop), [laptop.listed], false)).toBeNull();
  });

  it('given a revision from a device the list does not hold, such as a removed one, when checked, then it is rejected', async () => {
    const removed = await device('Full');
    const laptop = await device('Full');

    expect(await checkRevision(await revision(removed), [laptop.listed], false)).toBe('unknown-device');
  });

  it('given a revision whose signature is missing or not its device’s, when checked, then it is rejected', async () => {
    const laptop = await device('Full');
    const other = await device('Full');
    const signed = await revision(laptop);

    expect(await checkRevision({ ...signed, signature: new Uint8Array() }, [laptop.listed], false)).toBe(
      'bad-signature',
    );
    expect(await checkRevision({ ...signed, deviceId: other.listed.id }, [laptop.listed, other.listed], false)).toBe(
      'bad-signature',
    );
    expect(await checkRevision({ ...signed, content: new Uint8Array([9]) }, [laptop.listed], false)).toBe(
      'bad-signature',
    );
  });

  it("given an agent device's revision, when it is outside its projects, then it is rejected", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);

    expect(await checkRevision(await revision(agent, { contentKeyId: PROJECT_KEY }), [agent.listed], false)).toBeNull();
    expect(await checkRevision(await revision(agent, { contentKeyId: PERSONAL_KEY }), [agent.listed], false)).toBe(
      'agent-outside-projects',
    );
  });

  it("given an agent device's revision, when it puts an item in the Trash or takes it out, then it is rejected", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);

    expect(
      await checkRevision(
        await revision(agent, { contentKeyId: PROJECT_KEY, trashedAt: new Date() }),
        [agent.listed],
        false,
      ),
    ).toBe('agent-deletion');
    expect(await checkRevision(await revision(agent, { contentKeyId: PROJECT_KEY }), [agent.listed], true)).toBe(
      'agent-deletion',
    );
    expect(
      await checkRevision(
        await revision(agent, { contentKeyId: PROJECT_KEY, trashedAt: new Date(), baseRevision: null }),
        [agent.listed],
        null,
      ),
    ).toBe('agent-deletion');
  });

  it("given another agent device's revision whose projects the list hides, when checked, then only its signature is", async () => {
    const agent = await device('Agent', null);

    expect(await checkRevision(await revision(agent, { contentKeyId: PROJECT_KEY }), [agent.listed], false)).toBeNull();
  });
});
