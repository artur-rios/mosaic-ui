import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import { PublicPageScreen } from './PublicPageScreen';
import { FEATURES_PATH, PRICES_PATH, PRIVACY_PATH, REFUND_POLICY_PATH, TERMS_PATH } from './paths';

function show(path: string) {
  const router = createMemoryRouter(
    [
      { path: FEATURES_PATH, element: <PublicPageScreen slug="features" /> },
      { path: PRICES_PATH, element: <PublicPageScreen slug="prices" /> },
      { path: TERMS_PATH, element: <PublicPageScreen slug="terms" /> },
      { path: REFUND_POLICY_PATH, element: <PublicPageScreen slug="refund-policy" /> },
      { path: PRIVACY_PATH, element: <PublicPageScreen slug="privacy" /> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('PublicPageScreen', () => {
  it('given the prices page in the app, when shown, then it has the plans in USD and BRL (UC-71 step 2)', () => {
    // Act
    show(PRICES_PATH);

    // Assert
    expect(screen.getByRole('heading', { level: 1, name: 'Prices' })).toBeTruthy();
    expect(screen.getByRole('row', { name: /Sync Plus/u }).textContent).toContain('$8 / R$39,90');
  });

  it('given a public page in the app, when another is chosen from it, then the app shows that one', async () => {
    // Arrange
    const router = show(PRICES_PATH);

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'refund policy' }));

    // Assert
    expect(router.state.location.pathname).toBe(REFUND_POLICY_PATH);
    expect(screen.getByRole('heading', { level: 1, name: 'Refund policy' })).toBeTruthy();
  });

  it('given the privacy page in the app, when shown, then it is the privacy notice with its placeholder note', () => {
    // Act
    show(PRIVACY_PATH);

    // Assert
    expect(screen.getByRole('heading', { name: 'Privacy notice' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain("The owner's full text replaces it");
  });

  it('given the features page, when its navigation is read, then it links to every public page', () => {
    // Act
    show(FEATURES_PATH);

    // Assert
    const nav = screen.getByRole('navigation', { name: 'Public pages' });
    expect([...nav.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      FEATURES_PATH,
      PRICES_PATH,
      TERMS_PATH,
      REFUND_POLICY_PATH,
      PRIVACY_PATH,
    ]);
  });
});
