import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Windows executable cannot run here: this checks what the build made of it, as for the Linux one, which the
// other tests run. Node.js flips this fuse in a binary it injected an application into.
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1';
const BUNDLE_MARKER = "Mosaic's command-line interface";
const dist = join(import.meta.dirname, '..', 'dist');

describe.each([
  ['linux-x64', 'mosaic', 'keyring.linux-x64-gnu.node', [0x7f, 0x45, 0x4c, 0x46]],
  ['win-x64', 'mosaic.exe', 'keyring.win32-x64-msvc.node', [0x4d, 0x5a]],
])('the %s build', (target, executable, addon, magic) => {
  it(`given the build, when ${executable} is inspected, then it is a single executable holding the CLI`, async () => {
    // Act
    const bytes = await readFile(join(dist, target, executable));

    // Assert
    expect([...bytes.subarray(0, magic.length)]).toEqual(magic);
    expect(bytes.includes(SEA_FUSE)).toBe(true);
    expect(bytes.includes(BUNDLE_MARKER)).toBe(true);
  });

  it(`given the build, when its folder is inspected, then the keychain's add-on is beside the executable`, async () => {
    // Act
    const bytes = await readFile(join(dist, target, addon));

    // Assert
    expect([...bytes.subarray(0, magic.length)]).toEqual(magic);
    expect((await stat(join(dist, target, addon))).size).toBeGreaterThan(100_000);
  });
});
