import { describe, expect, it } from 'vitest';

import {
  checkTaskFields,
  MAX_TASK_TITLE_LENGTH,
  SubtaskTextRequiredError,
  TaskDateInvalidError,
  TaskDueDateRequiredError,
  TaskEstimateInvalidError,
  TaskFieldError,
  TaskStartAfterDueError,
  TaskTimeInvalidError,
  TaskTitleRequiredError,
  TaskTitleTooLongError,
} from './task-fields';

// UC-32's fields (FR-TK-01 to FR-TK-07) and each refusal by its field (AF-01 to AF-03, AF-05).

function refusal(work: () => unknown): TaskFieldError {
  try {
    work();
  } catch (error) {
    if (error instanceof TaskFieldError) {
      return error;
    }
    throw error;
  }
  throw new Error('not refused');
}

describe('checkTaskFields (UC-32 step 3)', () => {
  it('given every detail, when checked, then they are kept as the task stores them', () => {
    // Act
    const fields = checkTaskFields({
      title: '  Paint the hall ',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: [' Home ', 'paint', 'HOME', ''],
      estimate: 4,
      subtasks: [' Buy paint ', 'Tape the edges'],
    });

    // Assert
    expect(fields).toEqual({
      title: 'Paint the hall',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['Home', 'paint'],
      estimate: 4,
      subtasks: ['Buy paint', 'Tape the edges'],
    });
  });

  it('given only a title, when checked, then the other details are empty', () => {
    // Act
    const fields = checkTaskFields({ title: 'Call the plumber', description: '  \n ' });

    // Assert
    expect(fields).toEqual({
      title: 'Call the plumber',
      description: null,
      startDate: null,
      dueDate: null,
      dueTime: null,
      tags: [],
      estimate: null,
      subtasks: [],
    });
  });

  it.each([[''], ['   ']])('given the title %j, when checked, then it is refused under the title (AF-01)', (title) => {
    // Act
    const error = refusal(() => checkTaskFields({ title }));

    // Assert
    expect(error).toBeInstanceOf(TaskTitleRequiredError);
    expect(error.field).toBe('title');
  });

  it('given a title of 200 characters, when checked, then it is kept; of 201, refused saying why (AF-01)', () => {
    // Arrange
    const longest = 'é'.repeat(MAX_TASK_TITLE_LENGTH);

    // Act
    const kept = checkTaskFields({ title: longest }).title;
    const error = refusal(() => checkTaskFields({ title: `${longest}a` }));

    // Assert
    expect(kept).toBe(longest);
    expect(error).toBeInstanceOf(TaskTitleTooLongError);
    expect(error.message).toContain('200');
  });

  it('given a due time without a due date, when checked, then the due date is asked for (AF-02)', () => {
    // Act
    const error = refusal(() => checkTaskFields({ title: 'Call', dueTime: '09:00' }));

    // Assert
    expect(error).toBeInstanceOf(TaskDueDateRequiredError);
    expect(error.field).toBe('dueDate');
  });

  it.each([[0], [-1], [1.5], [Number.NaN]])(
    'given the estimate %s, when checked, then it is refused (AF-03)',
    (estimate) => {
      // Act
      const error = refusal(() => checkTaskFields({ title: 'Call', estimate }));

      // Assert
      expect(error).toBeInstanceOf(TaskEstimateInvalidError);
      expect(error.field).toBe('estimate');
    },
  );

  it('given a start date after the due date, when checked, then it is refused under the start date (AF-05)', () => {
    // Act
    const error = refusal(() => checkTaskFields({ title: 'Call', startDate: '2026-12-13', dueDate: '2026-12-12' }));

    // Assert
    expect(error).toBeInstanceOf(TaskStartAfterDueError);
    expect(error.field).toBe('startDate');
  });

  it('given a start date on the due date, or with no due date, when checked, then it is kept', () => {
    // Act & Assert
    expect(checkTaskFields({ title: 'Call', startDate: '2026-12-12', dueDate: '2026-12-12' }).startDate).toBe(
      '2026-12-12',
    );
    expect(checkTaskFields({ title: 'Call', startDate: '2026-12-12' }).startDate).toBe('2026-12-12');
  });

  it.each([
    ['startDate', '2026-02-30'],
    ['dueDate', '12/12/2026'],
    ['dueDate', '2026-1-5'],
  ] as const)('given the %s %j, when checked, then it is refused under it', (field, value) => {
    // Act
    const error = refusal(() => checkTaskFields({ title: 'Call', [field]: value }));

    // Assert
    expect(error).toBeInstanceOf(TaskDateInvalidError);
    expect(error.field).toBe(field);
  });

  it.each([['24:00'], ['9:00'], ['12:60']])('given the due time %j, when checked, then it is refused', (dueTime) => {
    // Act
    const error = refusal(() => checkTaskFields({ title: 'Call', dueDate: '2026-12-12', dueTime }));

    // Assert
    expect(error).toBeInstanceOf(TaskTimeInvalidError);
    expect(error.field).toBe('dueTime');
  });

  it('given an empty subtask, when checked, then it is refused under the subtasks', () => {
    // Act
    const error = refusal(() => checkTaskFields({ title: 'Call', subtasks: ['Dial', ' '] }));

    // Assert
    expect(error).toBeInstanceOf(SubtaskTextRequiredError);
    expect(error.field).toBe('subtasks');
  });
});
