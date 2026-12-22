import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createUpdateStore } from '../stores/update-store';
import { UpdateNotice } from './UpdateNotice';

function storeWith(install: () => Promise<void> = () => Promise.resolve()) {
  return createUpdateStore({ check: () => Promise.resolve({ version: '1.2.0', downloadAndInstall: install }) });
}

describe('UpdateNotice', () => {
  it('given no update, when rendered, then shows nothing', () => {
    // Act
    const { container } = render(<UpdateNotice store={createUpdateStore(null)} />);

    // Assert
    expect(container.childElementCount).toBe(0);
  });

  it('given an update offered, when the user installs it, then says a restart finishes it', async () => {
    // Arrange
    const store = storeWith();
    await store.getState().check();
    render(<UpdateNotice store={store} />);
    expect(screen.getByRole('status').textContent).toBe('Mosaic 1.2.0 is available.');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Install' }));

    // Assert
    expect((await screen.findByRole('status')).textContent).toBe('Restart Mosaic to use version 1.2.0.');
  });

  it('given an install in progress, when rendered, then says so without a button', async () => {
    // Arrange
    const store = storeWith(() => new Promise(() => undefined));
    await store.getState().check();
    void store.getState().install();

    // Act
    render(<UpdateNotice store={store} />);

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Installing Mosaic 1.2.0…');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('given a failed install, when the user tries again, then installs again', async () => {
    // Arrange
    let attempts = 0;
    const store = storeWith(() => (++attempts === 1 ? Promise.reject(new Error('x')) : Promise.resolve()));
    await store.getState().check();
    await store.getState().install();
    render(<UpdateNotice store={store} />);
    expect(screen.getByRole('status').textContent).toBe('Mosaic 1.2.0 could not be installed.');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // Assert
    expect((await screen.findByRole('status')).textContent).toBe('Restart Mosaic to use version 1.2.0.');
  });
});
