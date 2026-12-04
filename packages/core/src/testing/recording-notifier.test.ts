import { describe, expect, it } from 'vitest';

import { RecordingNotifier } from './recording-notifier';

describe('RecordingNotifier', () => {
  it('given notifications, when sent, then records them in order', async () => {
    // Arrange
    const notifier = new RecordingNotifier();

    // Act
    await notifier.notify({ title: 'Focus session finished' });
    await notifier.notify({ title: 'Sync failing', body: 'The server does not answer.' });

    // Assert
    expect(notifier.notifications).toEqual([
      { title: 'Focus session finished' },
      { title: 'Sync failing', body: 'The server does not answer.' },
    ]);
  });
});
