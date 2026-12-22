import { describe, expect, it } from 'vitest';

import { lanesOf, minutesOf } from './layout';

// The week and day views' hours (UC-40, FR-CA-01): an entry at a time sits at that time, and entries whose times overlap
// sit side by side, each in a lane of its group, so none hides another. Mosaic's events (UC-41) bring their own ends.

describe('minutesOf', () => {
  it.each([
    ['00:00', 0],
    ['09:30', 570],
    ['23:59', 1439],
  ])('given %s, when read, then it is %i minutes after midnight', (time, expected) => {
    // Act
    const minutes = minutesOf(time);

    // Assert
    expect(minutes).toBe(expected);
  });
});

describe('lanesOf', () => {
  it('given entries apart, when laid out, then each has the whole width', () => {
    // Arrange
    const items = [
      { id: 'a', start: 60, end: 90 },
      { id: 'b', start: 120, end: 150 },
    ];

    // Act
    const laid = lanesOf(items);

    // Assert
    expect(laid.map(({ item, lane, lanes }) => [item.id, lane, lanes])).toEqual([
      ['a', 0, 1],
      ['b', 0, 1],
    ]);
  });

  it('given entries at one time and one overlapping them, when laid out, then they sit side by side in their group', () => {
    // Arrange
    const items = [
      { id: 'c', start: 555, end: 585 },
      { id: 'a', start: 540, end: 570 },
      { id: 'b', start: 540, end: 570 },
      { id: 'd', start: 600, end: 630 },
    ];

    // Act
    const laid = lanesOf(items);

    // Assert
    expect(laid.map(({ item, lane, lanes }) => [item.id, lane, lanes])).toEqual([
      ['a', 0, 3],
      ['b', 1, 3],
      ['c', 2, 3],
      ['d', 0, 1],
    ]);
  });

  it('given an entry ending as another starts, when laid out, then they do not overlap', () => {
    // Arrange
    const items = [
      { id: 'a', start: 540, end: 570 },
      { id: 'b', start: 570, end: 600 },
    ];

    // Act
    const laid = lanesOf(items);

    // Assert
    expect(laid.map(({ lane, lanes }) => [lane, lanes])).toEqual([
      [0, 1],
      [0, 1],
    ]);
  });

  it('given a long entry and two after one another beside it, when laid out, then the second reuses the first’s lane', () => {
    // Arrange
    const items = [
      { id: 'long', start: 540, end: 720 },
      { id: 'one', start: 540, end: 600 },
      { id: 'two', start: 600, end: 660 },
    ];

    // Act
    const laid = lanesOf(items);

    // Assert
    expect(laid.map(({ item, lane, lanes }) => [item.id, lane, lanes])).toEqual([
      ['long', 0, 2],
      ['one', 1, 2],
      ['two', 1, 2],
    ]);
  });
});
