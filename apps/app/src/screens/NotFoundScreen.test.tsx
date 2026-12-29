import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { NotFoundScreen } from './NotFoundScreen';

describe('NotFoundScreen', () => {
  it('given an address of no page, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    render(
      <MemoryRouter>
        <NotFoundScreen />
      </MemoryRouter>,
    );

    // Assert
    const card = screen.getByRole('heading', { name: 'This page does not exist' }).closest('section');
    expect([...(card?.classList ?? [])]).toEqual(expect.arrayContaining(['screen-steps', 'screen-card']));
  });
});
