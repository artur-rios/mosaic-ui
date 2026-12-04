import { describe, expect, it, vi } from 'vitest';

import { WebNotifier, type NotificationApi } from './web-notifier';

function fakeApi(permission: NotificationPermission, answer: NotificationPermission = permission) {
  const shown: { title: string; body: string | undefined }[] = [];
  const api: NotificationApi = {
    permission: () => permission,
    requestPermission: vi.fn(() => Promise.resolve(answer)),
    show: (title, options) => {
      shown.push({ title, body: options.body });
    },
  };
  return { api, shown };
}

describe('WebNotifier', () => {
  it('given notifications allowed, when notified, then shows the notification', async () => {
    // Arrange
    const { api, shown } = fakeApi('granted');

    // Act
    await new WebNotifier(api).notify({ title: 'Pomodoro', body: 'Time for a break.' });

    // Assert
    expect(shown).toEqual([{ title: 'Pomodoro', body: 'Time for a break.' }]);
    expect(api.requestPermission).not.toHaveBeenCalled();
  });

  it('given no answer yet, when notified, then asks and shows it once allowed', async () => {
    // Arrange
    const { api, shown } = fakeApi('default', 'granted');

    // Act
    await new WebNotifier(api).notify({ title: 'Synced' });

    // Assert
    expect(api.requestPermission).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([{ title: 'Synced', body: undefined }]);
  });

  it('given notifications denied, when notified, then shows nothing and asks nothing', async () => {
    // Arrange
    const { api, shown } = fakeApi('denied');

    // Act
    await new WebNotifier(api).notify({ title: 'Synced' });

    // Assert
    expect(shown).toEqual([]);
    expect(api.requestPermission).not.toHaveBeenCalled();
  });

  it('given a browser without notifications, when notified, then does nothing', async () => {
    // Act
    const act = new WebNotifier(null).notify({ title: 'Synced' });

    // Assert
    await expect(act).resolves.toBeUndefined();
  });
});
