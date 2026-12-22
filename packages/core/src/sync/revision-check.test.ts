import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { formerSigner, type AccountDevice, type RemovedSigner } from '../devices/devices';
import type { ItemRevision } from '../remotes/remote';
import { signHistoryEntry, writeHistoryEntry, type UnsignedHistoryEntry } from '../history/history-records';
import { deleteCommentRecord, editCommentRecord, writeCommentRecord } from '../projects/comment-records';
import {
  checkComment,
  checkHistoryEntry,
  checkProjectChange,
  checkRevision,
  checkViewChange,
  checkWorkItemLinks,
  checkWorkItemProject,
} from './revision-check';
import { signRevision } from './revision-signature';

const PROJECT_KEY = 'a1111111-0000-4000-8000-000000000000';
const PERSONAL_KEY = 'b2222222-0000-4000-8000-000000000000';
const OTHER_PROJECT_KEY = 'c3333333-0000-4000-8000-000000000000';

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

  describe('a removed device', () => {
    function removedSigner(signer: { listed: AccountDevice }, removedAtRevision: number): RemovedSigner {
      const { id, kind, signingPublicKey } = signer.listed;
      return { id, kind, signingPublicKey, removedAtRevision };
    }

    it.each([
      ['below', '3'],
      ['at', '4'],
    ])('given a revision it signed numbered %s its removal, when checked, then it is accepted', async (_, number) => {
      const removed = await device('Full');
      const laptop = await device('Full');

      expect(
        await checkRevision(await revision(removed, { revision: number }), [laptop.listed], false, [
          removedSigner(removed, 4),
        ]),
      ).toBeNull();
    });

    it('given a revision it signed numbered after its removal, when checked, then it is rejected', async () => {
      const removed = await device('Full');
      const laptop = await device('Full');

      expect(
        await checkRevision(await revision(removed, { revision: '5' }), [laptop.listed], false, [
          removedSigner(removed, 4),
        ]),
      ).toBe('removed-device');
    });

    it('given a folder revision it left current, when checked, then it is accepted; another of its revisions is rejected (UC-56)', async () => {
      const removed = await device('Full');
      const laptop = await device('Full');
      const signer = { ...removedSigner(removed, -1), revisions: ['3-0123456789abcdef0123456789abcdef'] };

      expect(
        await checkRevision(
          await revision(removed, { revision: '3-0123456789abcdef0123456789abcdef' }),
          [laptop.listed],
          false,
          [signer],
        ),
      ).toBeNull();
      expect(
        await checkRevision(
          await revision(removed, { revision: '4-fedcba9876543210fedcba9876543210' }),
          [laptop.listed],
          false,
          [signer],
        ),
      ).toBe('removed-device');
    });

    it('given a revision numbered before its removal whose signature is not its own, when checked, then it is rejected', async () => {
      const removed = await device('Full');
      const forger = await device('Full');
      const forged = await revision(forger, { deviceId: removed.listed.id, revision: '2' });

      expect(await checkRevision(forged, [], false, [removedSigner(removed, 4)])).toBe('bad-signature');
    });

    it('given a removed agent device that put an item in the Trash before its removal, when checked, then it is rejected', async () => {
      const agent = await device('Agent');

      expect(
        await checkRevision(await revision(agent, { revision: '2', trashedAt: new Date() }), [], false, [
          removedSigner(agent, 4),
        ]),
      ).toBe('agent-deletion');
    });

    it('given a signer neither listed nor removed, when checked, then it stays an unknown device', async () => {
      const removed = await device('Full');
      const stranger = await device('Full');

      expect(
        await checkRevision(await revision(stranger, { revision: '2' }), [], false, [removedSigner(removed, 4)]),
      ).toBe('unknown-device');
    });
  });
});

describe('checkProjectChange (UC-28 AF-04, UC-29, UC-30, the System Requirements Document §7)', () => {
  it("given an agent device's first revision of a project, when checked, then it is rejected: an agent creates no project", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

    expect(checkProjectChange(created, 'project', [agent.listed])).toBe('agent-project');
  });

  it("given a removed agent device's first revision of a project, when checked, then it is rejected too", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });
    const removed: RemovedSigner = {
      id: agent.listed.id,
      kind: 'Agent',
      signingPublicKey: agent.listed.signingPublicKey,
      removedAtRevision: 9,
    };

    expect(checkProjectChange(created, 'project', [], [removed])).toBe('agent-project');
  });

  it("given an agent device's change to its project, such as a new name or key, when checked, then it is rejected: an agent renames no project (UC-29)", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const renamed = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: '3' });

    expect(checkProjectChange(renamed, 'project', [agent.listed])).toBe('agent-project');
  });

  it.each([
    ["an agent device's new column of its project's board", null],
    ["an agent device's change to a column of its project's board, such as a new name, place or removal", '3'],
  ])('given %s, when checked, then it is rejected: an agent changes no board (UC-30)', async (_case, baseRevision) => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const changed = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision });

    expect(checkProjectChange(changed, 'board-column', [agent.listed])).toBe('agent-project');
  });

  it.each<[string, 'Full' | 'Agent', string | null, string]>([
    ["a full device's change to a column of a board", 'Full', '3', 'board-column'],
    ["a full device's new project", 'Full', null, 'project'],
    ["a full device's change to a project, such as a new name or key", 'Full', '3', 'project'],
    ["an agent device's new work item", 'Agent', null, 'work-item'],
  ])('given %s, when checked, then it is accepted', async (_case, kind, baseRevision, itemKind) => {
    const signer = await device(kind, kind === 'Agent' ? [PROJECT_KEY] : null);
    const signed = await revision(signer, { contentKeyId: PROJECT_KEY, baseRevision });

    expect(checkProjectChange(signed, itemKind, [signer.listed])).toBeNull();
  });
});

describe('checkWorkItemProject (UC-32, the System Requirements Document §7)', () => {
  it("given an agent device's work item naming a project under the revision's content key, when checked, then it is accepted", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

    expect(checkWorkItemProject(created, 'work-item', PROJECT_KEY.toUpperCase(), [agent.listed])).toBeNull();
  });

  it.each([
    ['a project under another content key, such as the Inbox it was not given', PERSONAL_KEY],
    ['a project this device does not hold', null],
  ])("given an agent device's work item naming %s, when checked, then it is rejected", async (_case, projectKey) => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

    expect(checkWorkItemProject(created, 'work-item', projectKey, [agent.listed])).toBe('agent-outside-projects');
  });

  it.each<[string, 'Full' | 'Agent', string]>([
    ["a full device's work item naming a project under another key", 'Full', 'work-item'],
    ["an agent device's other record", 'Agent', 'comment'],
  ])("given %s, when checked, then it is not this check's to refuse", async (_case, kind, itemKind) => {
    const signer = await device(kind, kind === 'Agent' ? [PROJECT_KEY] : null);
    const signed = await revision(signer, { contentKeyId: PROJECT_KEY });

    expect(checkWorkItemProject(signed, itemKind, PERSONAL_KEY, [signer.listed])).toBeNull();
  });

  it.each([
    ['naming a project under the revision’s key', PROJECT_KEY, null],
    [
      'naming a project under another key, such as the Inbox it was not given',
      OTHER_PROJECT_KEY,
      'agent-outside-projects',
    ],
    ['naming a project this device does not hold', null, 'agent-outside-projects'],
  ])(
    "given an agent device's view %s, when checked, then it is held to its projects as a work item is (UC-66, §7)",
    async (_case, projectKey, rejection) => {
      const agent = await device('Agent', [PROJECT_KEY]);
      const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

      expect(checkWorkItemProject(created, 'view', projectKey, [agent.listed])).toBe(rejection);
    },
  );
  it.each([
    ['naming a project under the revision’s key', PROJECT_KEY, null],
    ['naming a project under another key', OTHER_PROJECT_KEY, 'agent-outside-projects'],
    ['naming a project this device does not hold', null, 'agent-outside-projects'],
  ])(
    "given an agent device's milestone %s, when checked, then it is held to its projects as a work item is (UC-65)",
    async (_case, projectKey, rejection) => {
      const agent = await device('Agent', [PROJECT_KEY]);
      const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

      expect(checkWorkItemProject(created, 'milestone', projectKey, [agent.listed])).toBe(rejection);
    },
  );
});

describe('checkWorkItemLinks (UC-32 AF-06, UC-33, the System Requirements Document §7)', () => {
  const NOTE = 'd0000000-0000-4000-8000-000000000000';
  const OTHER = 'e0000000-0000-4000-8000-000000000000';
  const body = (fields: Record<string, unknown>) =>
    new TextEncoder().encode(
      JSON.stringify({
        format: 1,
        fields: Object.fromEntries(Object.entries(fields).map(([name, v]) => [name, { v, t: 1 }])),
      }),
    );

  it("given an agent device's change keeping the links of its base, when checked, then it is accepted", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const changed = await revision(agent, { contentKeyId: PROJECT_KEY });
    const base = body({ title: 'Triage', [`link:${NOTE}`]: true, [`link:${OTHER}`]: null });

    expect(
      checkWorkItemLinks(changed, 'work-item', body({ title: 'Triage the backlog', [`link:${NOTE}`]: true }), base, [
        agent.listed,
      ]),
    ).toBeNull();
  });

  it.each([
    ['a link added', { [`link:${NOTE}`]: true, [`link:${OTHER}`]: true }],
    ['a link removed', { [`link:${NOTE}`]: null }],
  ])(
    "given an agent device's change with %s, when checked against its base, then it is rejected",
    async (_case, links) => {
      const agent = await device('Agent', [PROJECT_KEY]);
      const changed = await revision(agent, { contentKeyId: PROJECT_KEY });

      expect(
        checkWorkItemLinks(changed, 'work-item', body({ title: 'T', ...links }), body({ [`link:${NOTE}`]: true }), [
          agent.listed,
        ]),
      ).toBe('agent-link');
    },
  );

  it("given an agent device's new work item linking a note, when checked, then it is rejected", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

    expect(checkWorkItemLinks(created, 'work-item', body({ [`link:${NOTE}`]: true }), null, [agent.listed])).toBe(
      'agent-link',
    );
    expect(checkWorkItemLinks(created, 'work-item', body({ title: 'T' }), null, [agent.listed])).toBeNull();
  });

  it.each<[string, 'Full' | 'Agent', string]>([
    ["a full device's change adding a link", 'Full', 'work-item'],
    ["an agent device's change whose base this device does not hold", 'Agent', 'work-item'],
    ["an agent device's other record", 'Agent', 'view'],
  ])("given %s, when checked, then it is not this check's to refuse", async (_case, kind, itemKind) => {
    const signer = await device(kind, kind === 'Agent' ? [PROJECT_KEY] : null);
    const changed = await revision(signer, { contentKeyId: PROJECT_KEY });
    const base = kind === 'Agent' && itemKind === 'work-item' ? undefined : body({});

    expect(checkWorkItemLinks(changed, itemKind, body({ [`link:${NOTE}`]: true }), base, [signer.listed])).toBeNull();
  });
});

describe('checkViewChange (UC-66 AF-04, the System Requirements Document §7)', () => {
  const body = (fields: Record<string, unknown>) =>
    new TextEncoder().encode(
      JSON.stringify({
        format: 1,
        fields: Object.fromEntries(Object.entries(fields).map(([name, v]) => [name, { v, t: 1 }])),
      }),
    );
  const view = (removedAt: number | null) =>
    body({ project: 'p', name: 'Due soon', type: 'List', position: 1, removedAt });

  it("given an agent device's change keeping a view as its base had it, when checked, then it is accepted", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const changed = await revision(agent, { contentKeyId: PROJECT_KEY });

    expect(checkViewChange(changed, 'view', view(null), view(null), [agent.listed])).toBeNull();
    expect(checkViewChange(changed, 'view', view(5), view(5), [agent.listed])).toBeNull();
  });

  it.each([
    ['deleting a view', view(null), view(9)],
    ['bringing a deleted view back', view(9), view(null)],
    ['making a view deleted', null, view(9)],
  ])("given an agent device's change %s, when checked, then it is rejected as a deletion", async (_case, base, now) => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const changed = await revision(agent, {
      contentKeyId: PROJECT_KEY,
      ...(base === null ? { baseRevision: null } : {}),
    });

    expect(checkViewChange(changed, 'view', now, base, [agent.listed])).toBe('agent-deletion');
  });

  it.each<[string, 'Full' | 'Agent', string, Uint8Array | null | undefined]>([
    ["a full device's deletion of a view", 'Full', 'view', view(null)],
    ["an agent device's change whose base this device does not hold", 'Agent', 'view', undefined],
    ["an agent device's other record", 'Agent', 'work-item', view(null)],
  ])("given %s, when checked, then it is not this check's to refuse", async (_case, kind, itemKind, base) => {
    const signer = await device(kind, kind === 'Agent' ? [PROJECT_KEY] : null);
    const changed = await revision(signer, { contentKeyId: PROJECT_KEY });

    expect(checkViewChange(changed, itemKind, view(9), base, [signer.listed])).toBeNull();
  });
});

describe('checkComment (UC-64 AF-02, FR-IS-12, FR-IS-14, the System Requirements Document §7)', () => {
  const ISSUE = 'f0000000-0000-4000-8000-000000000000';
  const comment = (writer: string) =>
    writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: writer, createdAt: 1 });

  it("given a device's first revision of a comment it wrote, when checked, then it is accepted, a full device's and an agent device's", async () => {
    const laptop = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const devices = [laptop.listed, agent.listed];

    for (const signer of [laptop, agent]) {
      const created = await revision(signer, { contentKeyId: PROJECT_KEY, baseRevision: null });
      expect(checkComment(created, 'comment', comment(signer.listed.id.toUpperCase()), null, devices)).toBeNull();
    }
  });

  it('given a first revision of a comment naming another writer than its signer, when checked, then it is rejected, whoever signed it', async () => {
    const laptop = await device('Full');
    const phone = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const devices = [laptop.listed, phone.listed, agent.listed];

    for (const signer of [laptop, agent]) {
      const created = await revision(signer, { contentKeyId: PROJECT_KEY, baseRevision: null });
      expect(checkComment(created, 'comment', comment(phone.listed.id), null, devices)).toBe('comment-writer');
    }
  });

  it('given a revision naming another writer than its base did, when checked, then it is rejected, a full device’s too', async () => {
    const laptop = await device('Full');
    const phone = await device('Full');
    const changed = await revision(laptop, { contentKeyId: PROJECT_KEY });
    const base = comment(phone.listed.id);

    expect(checkComment(changed, 'comment', comment(laptop.listed.id), base, [laptop.listed, phone.listed])).toBe(
      'comment-writer',
    );
  });

  it("given a full device's edit or deletion of another device's comment, when checked, then it is accepted", async () => {
    const laptop = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const base = comment(agent.listed.id);
    const changed = await revision(laptop, { contentKeyId: PROJECT_KEY });
    const devices = [laptop.listed, agent.listed];

    expect(checkComment(changed, 'comment', editCommentRecord(base, 'Edited', 2), base, devices)).toBeNull();
    expect(checkComment(changed, 'comment', deleteCommentRecord(base, 2), base, devices)).toBeNull();
  });

  it.each([
    ['an edit', (base: Uint8Array) => editCommentRecord(base, 'Taken over', 2)],
    ['a deletion', (base: Uint8Array) => deleteCommentRecord(base, 2)],
  ])(
    "given an agent device's %s of a comment another device wrote, when checked, then it is rejected, whether this device holds its base or not",
    async (_case, change) => {
      const laptop = await device('Full');
      const agent = await device('Agent', [PROJECT_KEY]);
      const base = comment(laptop.listed.id);
      const changed = await revision(agent, { contentKeyId: PROJECT_KEY });
      const devices = [laptop.listed, agent.listed];

      expect(checkComment(changed, 'comment', change(base), base, devices)).toBe('agent-comment');
      expect(checkComment(changed, 'comment', change(base), undefined, devices)).toBe('agent-comment');
    },
  );

  it("given an agent device's edit and deletion of its own comment, when checked, then they are accepted", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const base = comment(agent.listed.id);
    const changed = await revision(agent, { contentKeyId: PROJECT_KEY });

    expect(checkComment(changed, 'comment', editCommentRecord(base, 'Edited', 2), base, [agent.listed])).toBeNull();
    expect(checkComment(changed, 'comment', deleteCommentRecord(base, 2), base, [agent.listed])).toBeNull();
  });

  it("given another kind, or a comment of a format this version does not read, when checked, then it is not this check's to refuse", async () => {
    const agent = await device('Agent', [PROJECT_KEY]);
    const created = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });
    const newer = new TextEncoder().encode(JSON.stringify({ format: 2, fields: { device: { v: 'x', t: 1 } } }));

    expect(checkComment(created, 'work-item', comment(crypto.randomUUID()), null, [agent.listed])).toBeNull();
    expect(checkComment(created, 'comment', newer, null, [agent.listed])).toBeNull();
  });
});

describe('re-encrypted records of a moved issue (the owner’s decision of 2026-12-12, FR-SY-20, FR-SY-21)', () => {
  const ISSUE = 'f0000000-0000-4000-8000-000000000000';
  const COMMENT = 'e0000000-0000-4000-8000-000000000000';

  /** A history entry `writer` signed over its content: the issue's, or its comment's when `comment` is given. */
  async function entry(writer: { listed: AccountDevice; privateKey: Uint8Array }, comment?: string) {
    const unsigned: UnsignedHistoryEntry = {
      id: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
      item: comment ?? ISSUE,
      device: writer.listed.id,
      at: 1,
      changes: { title: { old: null, new: 'Rotate the keys' } },
      ...(comment === undefined ? {} : { workItem: ISSUE }),
    };
    return writeHistoryEntry({ ...unsigned, signature: await signHistoryEntry(writer.privateKey, unsigned) });
  }

  it("given a full device's re-encrypted revision of a comment another device wrote, when checked, then it is accepted, an agent's comment or a full device's", async () => {
    const laptop = await device('Full');
    const phone = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const devices = [laptop.listed, phone.listed, agent.listed];

    for (const writer of [phone, agent]) {
      const body = writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: writer.listed.id, createdAt: 1 });
      const rekeyed = await revision(laptop, { contentKeyId: OTHER_PROJECT_KEY });
      expect(checkComment(rekeyed, 'comment', body, body, devices)).toBeNull();
      expect(checkComment(rekeyed, 'comment', body, undefined, devices)).toBeNull();
    }
  });

  it("given an agent device's re-encrypted revision of a comment another device wrote, when checked, then it is still rejected", async () => {
    const laptop = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY, OTHER_PROJECT_KEY]);
    const body = writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: laptop.listed.id, createdAt: 1 });
    const rekeyed = await revision(agent, { contentKeyId: OTHER_PROJECT_KEY });

    expect(checkComment(rekeyed, 'comment', body, body, [laptop.listed, agent.listed])).toBe('agent-comment');
  });

  it("given a full device's re-encrypted revision of another device's history entry, when checked, then the entry's own signature still holds and it is accepted", async () => {
    const laptop = await device('Full');
    const phone = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const devices = [laptop.listed, phone.listed, agent.listed];
    const agentComment = writeCommentRecord({ workItem: ISSUE, body: 'Hi', device: agent.listed.id, createdAt: 1 });
    const held = (itemId: string) =>
      Promise.resolve(itemId === COMMENT ? { kind: 'comment', body: agentComment } : null);
    const rekeyed = await revision(laptop, { contentKeyId: OTHER_PROJECT_KEY });

    expect(await checkHistoryEntry(rekeyed, 'history-entry', await entry(phone), devices, [], held)).toBeNull();
    expect(await checkHistoryEntry(rekeyed, 'history-entry', await entry(agent), devices, [], held)).toBeNull();
    expect(
      await checkHistoryEntry(rekeyed, 'history-entry', await entry(agent, COMMENT), devices, [], held),
    ).toBeNull();
  });

  it("given a re-encrypted history entry whose content was changed, or an agent's entry about another device's comment, when checked, then it is still rejected", async () => {
    const laptop = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const devices = [laptop.listed, agent.listed];
    const laptopComment = writeCommentRecord({ workItem: ISSUE, body: 'Hi', device: laptop.listed.id, createdAt: 1 });
    const held = (itemId: string) =>
      Promise.resolve(itemId === COMMENT ? { kind: 'comment', body: laptopComment } : null);
    const rekeyed = await revision(laptop, { contentKeyId: OTHER_PROJECT_KEY });
    const changed = new TextDecoder().decode(await entry(laptop)).replace('Rotate the keys', 'Something else');

    expect(
      await checkHistoryEntry(rekeyed, 'history-entry', new TextEncoder().encode(changed), devices, [], held),
    ).toBe('bad-signature');
    expect(await checkHistoryEntry(rekeyed, 'history-entry', await entry(agent, COMMENT), devices, [], held)).toBe(
      'agent-comment',
    );
  });

  it("given an agent device's revision of a history entry another device signed, when checked, then it is rejected, re-encrypted or not, whoever signed the entry", async () => {
    const laptop = await device('Full');
    const other = await device('Agent', [PROJECT_KEY, OTHER_PROJECT_KEY]);
    const agent = await device('Agent', [PROJECT_KEY, OTHER_PROJECT_KEY]);
    const devices = [laptop.listed, other.listed, agent.listed];
    const held = () => Promise.resolve(null);

    for (const signer of [laptop, other]) {
      for (const fields of [{ contentKeyId: OTHER_PROJECT_KEY }, { contentKeyId: PROJECT_KEY, baseRevision: null }]) {
        const uploaded = await revision(agent, fields);
        expect(await checkHistoryEntry(uploaded, 'history-entry', await entry(signer), devices, [], held)).toBe(
          'agent-history',
        );
      }
    }
  });

  it("given an agent device's revision of its own history entry, when checked, then it is accepted, the first and one re-uploaded", async () => {
    const agent = await device('Agent', [PROJECT_KEY, OTHER_PROJECT_KEY]);
    const held = () => Promise.resolve(null);

    for (const fields of [{ contentKeyId: PROJECT_KEY, baseRevision: null }, { contentKeyId: OTHER_PROJECT_KEY }]) {
      const uploaded = await revision(agent, fields);
      expect(
        await checkHistoryEntry(uploaded, 'history-entry', await entry(agent), [agent.listed], [], held),
      ).toBeNull();
    }
  });
});

describe('former devices of a vault moved here (UC-55)', () => {
  const ISSUE = 'f0000000-0000-4000-8000-000000000000';
  const former = (signer: { listed: AccountDevice }) =>
    formerSigner({
      id: signer.listed.id,
      kind: signer.listed.kind,
      name: 'Old laptop',
      signingPublicKey: signer.listed.signingPublicKey,
    });

  it('given an item revision a former device signed, when checked, then it is rejected: the device that moved the vault signed every item again', async () => {
    // Arrange
    const old = await device('Full');
    const mover = await device('Full');

    // Act
    const rejection = await checkRevision(
      await revision(old, { revision: '1', baseRevision: null }),
      [mover.listed],
      false,
      [former(old)],
    );

    // Assert
    expect(rejection).toBe('removed-device');
  });

  it('given a comment a former device wrote, when its first revision here, signed by the full device that moved it, is checked, then it is accepted', async () => {
    // Arrange
    const old = await device('Full');
    const mover = await device('Full');
    const body = writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: old.listed.id, createdAt: 1 });
    const moved = await revision(mover, { contentKeyId: PROJECT_KEY, baseRevision: null });

    // Act
    const rejection = checkComment(moved, 'comment', body, null, [mover.listed], [former(old)]);

    // Assert
    expect(rejection).toBeNull();
  });

  it('given a comment a former device wrote, when an agent device signs its first revision here, then it is rejected', async () => {
    // Arrange
    const old = await device('Full');
    const agent = await device('Agent', [PROJECT_KEY]);
    const body = writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: old.listed.id, createdAt: 1 });
    const moved = await revision(agent, { contentKeyId: PROJECT_KEY, baseRevision: null });

    // Act
    const rejection = checkComment(moved, 'comment', body, null, [agent.listed], [former(old)]);

    // Assert
    expect(rejection).toBe('comment-writer');
  });

  it('given a comment naming a removed device, not a former one, when a full device signs its first revision, then it is still rejected', async () => {
    // Arrange
    const removed = await device('Full');
    const laptop = await device('Full');
    const body = writeCommentRecord({ workItem: ISSUE, body: 'Looks good', device: removed.listed.id, createdAt: 1 });
    const created = await revision(laptop, { contentKeyId: PROJECT_KEY, baseRevision: null });
    const left: RemovedSigner = {
      id: removed.listed.id,
      kind: 'Full',
      signingPublicKey: removed.listed.signingPublicKey,
      removedAtRevision: 9,
    };

    // Act
    const rejection = checkComment(created, 'comment', body, null, [laptop.listed], [left]);

    // Assert
    expect(rejection).toBe('comment-writer');
  });

  it("given a history entry a former device signed, when the full device that moved it uploads it here, then the entry's own signature holds", async () => {
    // Arrange
    const old = await device('Full');
    const mover = await device('Full');
    const unsigned: UnsignedHistoryEntry = {
      id: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
      item: ISSUE,
      device: old.listed.id,
      at: 1,
      changes: { title: { old: null, new: 'Rotate the keys' } },
    };
    const body = writeHistoryEntry({ ...unsigned, signature: await signHistoryEntry(old.privateKey, unsigned) });
    const moved = await revision(mover, { contentKeyId: PERSONAL_KEY, baseRevision: null });

    // Act
    const rejection = await checkHistoryEntry(moved, 'history-entry', body, [mover.listed], [former(old)], () =>
      Promise.resolve(null),
    );

    // Assert
    expect(rejection).toBeNull();
  });
});
