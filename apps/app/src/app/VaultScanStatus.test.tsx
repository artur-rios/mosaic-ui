import type { ScanReport } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { createVaultScanStore, type VaultScanState } from '../stores/vault-scan-store';
import { VaultScanStatus } from './VaultScanStatus';

function storeWith(
  state: Partial<VaultScanState>,
  choose = vi.fn(() => Promise.resolve({ kind: 'cancelled' as const })),
) {
  const store = createVaultScanStore({
    scan: {
      scan: () => Promise.resolve({} as ScanReport),
      rebuild: () => Promise.resolve({} as ScanReport),
      onScanned: () => () => undefined,
    },
    folders: { choose },
    reload: () => undefined,
  });
  store.setState(state);
  return { store, choose };
}

describe('VaultScanStatus (UC-17)', () => {
  it('given files that could not be read, when shown, then lists each with why (AF-02)', () => {
    // Arrange
    const since = new Date('2027-01-14T09:00:00Z');
    const { store } = storeWith({
      unreadable: [
        { path: 'Locked.md', reason: 'permission', since },
        { path: 'attachments/big.pdf', reason: 'unknown', since },
      ],
    });

    // Act
    render(<VaultScanStatus store={store} />);

    // Assert
    expect(
      screen.getByText(/2 files of the vault folder could not be read, and are skipped until they can be/),
    ).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Locked.md: permission denied',
      'attachments/big.pdf: could not be read',
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['missing', 'The vault folder is gone, or empty while Mosaic holds its files.'],
    ['unreadable', 'The vault folder cannot be read.'],
    ['no-permission', 'Mosaic no longer has permission to read the vault folder.'],
  ] as const)(
    'given the vault folder %s, when shown, then it alerts that nothing was deleted and offers to choose it again (AF-03)',
    async (folder, text) => {
      // Arrange
      const { store, choose } = storeWith({ folder });
      render(<VaultScanStatus store={store} />);

      // Act
      await userEvent.click(screen.getByRole('button', { name: 'Choose the vault folder' }));

      // Assert
      expect(screen.getByRole('alert').textContent).toContain(
        `${text} Nothing in it was compared, and nothing was deleted.`,
      );
      expect(choose).toHaveBeenCalledOnce();
    },
  );

  it('given a folder chosen that cannot be used, when shown, then says why', () => {
    // Arrange
    const { store } = storeWith({
      folder: 'missing',
      chooseProblem: 'Mosaic cannot read and write that folder: choose another.',
    });

    // Act
    render(<VaultScanStatus store={store} />);

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(
      'Mosaic cannot read and write that folder: choose another.',
    );
  });

  it('given the browser, which does not scan, when shown, then nothing shows', () => {
    // Arrange
    const store = createVaultScanStore({ scan: null });

    // Act
    const { container } = render(<VaultScanStatus store={store} />);

    // Assert
    expect(container.textContent).toBe('');
  });
});
