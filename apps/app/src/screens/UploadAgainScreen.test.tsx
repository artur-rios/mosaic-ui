import { UploadAgainSubscriptionRequiredError } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { createUploadAgainStore } from '../stores/upload-again-store';
import { UploadAgainScreen } from './UploadAgainScreen';

describe('UploadAgainScreen (UC-76)', () => {
  it('given a deleted vault, when the User uploads it again, then the warnings show before anything is confirmed and the new key before anything goes up', async () => {
    // Arrange
    const uploadAgain = vi.fn(() => Promise.resolve({ items: 2 }));
    const store = createUploadAgainStore({
      upload: {
        blocked: () => Promise.resolve(null),
        checkUploadAgain: () => Promise.resolve({ items: 2, bytes: 1024 }),
        prepareUploadAgain: () => Promise.resolve('RK-NEW-KEY'),
        uploadAgain,
      },
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <UploadAgainScreen store={store} />
      </MemoryRouter>,
    );

    // Act
    const form = await screen.findByRole('form', { name: 'Choose the vault passphrase' });
    const warnings = form.textContent;
    await user.type(screen.getByLabelText('Vault passphrase'), 'correct horse');
    await user.type(screen.getByLabelText('Repeat the vault passphrase'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Create the new recovery key' }));
    const key = (await screen.findByLabelText('Recovery key')).textContent;
    const uploadedBeforeSaved = uploadAgain.mock.calls.length;
    await user.click(screen.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }));
    await user.click(screen.getByRole('button', { name: 'Upload the vault again' }));

    // Assert
    expect(warnings).toContain('2 items');
    expect(warnings).toContain('The old recovery key stops working.');
    expect(warnings).toContain('The new recovery key is shown only once');
    expect(warnings).toContain('Your other devices catch up by themselves');
    expect(key).toBe('RK-NEW-KEY');
    expect(uploadedBeforeSaved).toBe(0);
    expect((await screen.findByRole('status')).textContent).toContain('The vault is on the server again (2 items).');
  });

  it('given no subscription, when the screen opens, then it says to subscribe again and links to the plans', async () => {
    // Arrange
    const store = createUploadAgainStore({
      upload: {
        blocked: () => Promise.resolve(null),
        checkUploadAgain: () => Promise.reject(new UploadAgainSubscriptionRequiredError()),
        prepareUploadAgain: () => Promise.reject(new Error('Not expected.')),
        uploadAgain: () => Promise.reject(new Error('Not expected.')),
      },
    });

    // Act
    render(
      <MemoryRouter>
        <UploadAgainScreen store={store} />
      </MemoryRouter>,
    );

    // Assert
    expect((await screen.findByRole('alert')).textContent).toContain('Subscribe again first.');
    expect(screen.getByRole('link', { name: 'See plans' })).toBeTruthy();
  });

  it('given the screen opened, when it says "Checking the vault on the server…", then it is a state line', () => {
    // Arrange
    const store = createUploadAgainStore({
      upload: {
        blocked: () => new Promise<null>(() => undefined),
        checkUploadAgain: () => Promise.reject(new Error('Not expected.')),
        prepareUploadAgain: () => Promise.reject(new Error('Not expected.')),
        uploadAgain: () => Promise.reject(new Error('Not expected.')),
      },
    });

    // Act
    render(
      <MemoryRouter>
        <UploadAgainScreen store={store} />
      </MemoryRouter>,
    );

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Checking the vault on the server…');
    expect([...line.classList]).toContain('state-note');
    expect([...(line.closest('section')?.classList ?? [])]).toContain('screen-steps');
  });
});
