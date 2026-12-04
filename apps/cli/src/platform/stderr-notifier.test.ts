import { describe, expect, it } from 'vitest';

import { Output } from '../output';
import { StderrNotifier } from './stderr-notifier';

describe('StderrNotifier', () => {
  it('given a notification, when sent, then writes it on stderr and nothing on stdout', async () => {
    // Arrange
    const stdout: string[] = [];
    const stderr: string[] = [];
    const notifier = new StderrNotifier(
      new Output({ stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) }, false),
    );

    // Act
    await notifier.notify({ title: 'Focus session finished', body: 'Take a break.' });

    // Assert
    expect(stderr).toEqual(['Focus session finished: Take a break.\n']);
    expect(stdout).toEqual([]);
  });
});
