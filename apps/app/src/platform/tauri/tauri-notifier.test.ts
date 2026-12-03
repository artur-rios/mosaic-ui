import { describe, expect, it, vi } from 'vitest';

import { TauriNotifier, type NotificationPlugin } from './tauri-notifier';

function plugin(granted: boolean, answer: NotificationPermission = granted ? 'granted' : 'denied') {
  const sent: unknown[] = [];
  const api: NotificationPlugin = {
    isPermissionGranted: () => Promise.resolve(granted),
    requestPermission: vi.fn(() => Promise.resolve(answer)),
    sendNotification: (options) => {
      sent.push(options);
    },
  };
  return { api, sent };
}

describe('TauriNotifier', () => {
  it('given permission, when notified, then sends a system notification', async () => {
    // Arrange
    const { api, sent } = plugin(true);

    // Act
    await new TauriNotifier(api).notify({ title: 'Pomodoro', body: 'Back to work.' });

    // Assert
    expect(sent).toEqual([{ title: 'Pomodoro', body: 'Back to work.' }]);
    expect(api.requestPermission).not.toHaveBeenCalled();
  });

  it('given no permission yet, when notified, then asks and sends once granted', async () => {
    // Arrange
    const { api, sent } = plugin(false, 'granted');

    // Act
    await new TauriNotifier(api).notify({ title: 'Synced' });

    // Assert
    expect(sent).toEqual([{ title: 'Synced', body: undefined }]);
  });

  it('given permission refused, when notified, then sends nothing', async () => {
    // Arrange
    const { api, sent } = plugin(false, 'denied');

    // Act
    await new TauriNotifier(api).notify({ title: 'Synced' });

    // Assert
    expect(sent).toEqual([]);
  });
});
