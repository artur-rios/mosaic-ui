import { PLAN_CATALOG } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PlansTable } from './PlansTable';

describe('PlansTable', () => {
  it("given the plans' table, when rendered, then each cell names its column", () => {
    // Act
    render(<PlansTable plans={PLAN_CATALOG} caption="The plans" />);

    // Assert
    const table = screen.getByRole('table', { name: 'The plans' });
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((head) => head.textContent);
    expect(heads).toEqual(['Plan', 'Storage', 'Largest item', 'Monthly', 'Yearly']);
    // Written out, as a table laid out as cards loses the roles its elements have by themselves.
    expect(table.getAttribute('role')).toBe('table');
    expect([...table.querySelectorAll('thead, tbody')].map((group) => group.getAttribute('role'))).toEqual([
      'rowgroup',
      'rowgroup',
    ]);
    expect([...table.querySelectorAll('tr')].every((row) => row.getAttribute('role') === 'row')).toBe(true);
    expect([...table.querySelectorAll('thead th')].every((head) => head.getAttribute('role') === 'columnheader')).toBe(
      true,
    );
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(PLAN_CATALOG.length);
    for (const row of rows) {
      const cells = [...row.children];
      expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual(heads);
      expect(cells.map((cell) => cell.getAttribute('role'))).toEqual(['rowheader', 'cell', 'cell', 'cell', 'cell']);
    }
  });
});
