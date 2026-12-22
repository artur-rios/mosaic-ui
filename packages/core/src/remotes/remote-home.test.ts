import { describe, expect, it } from 'vitest';

import type { Keeping } from '../keeping/keeping';
import { homeOfKeeping, keepingOfHome, moveKindOf, type RemoteHome } from './remote-home';

describe('RemoteHome', () => {
  it.each<[RemoteHome, Keeping, string]>([
    [
      { kind: 'server', address: 'https://mosaic.example.com' },
      { kind: 'server', url: 'https://mosaic.example.com' },
      'Server',
    ],
    [{ kind: 'folder', address: '/home/ada/Sync' }, { kind: 'folder', path: '/home/ada/Sync' }, 'Folder'],
    [{ kind: 'dropbox', address: null }, { kind: 'dropbox' }, 'Dropbox'],
  ])('given the home %o, when read, then it is kept as %o and a move names it %s', (home, keeping, kind) => {
    // Act
    const kept = keepingOfHome(home);
    const back = homeOfKeeping(keeping);
    const named = moveKindOf(home);

    // Assert
    expect(kept).toEqual(keeping);
    expect(back).toEqual(home);
    expect(named).toBe(kind);
  });

  it('given a vault kept on this device, when its home is asked, then it has none', () => {
    // Act
    const home = homeOfKeeping({ kind: 'device' });

    // Assert
    expect(home).toBeNull();
  });
});
