import { describe, expect, it, vi } from 'vitest';

import { TauriNotifier, TauriReminderScheduler, type NotificationPlugin } from './tauri-notifier';

function plugin(granted: boolean, answer: NotificationPermission = granted ? 'granted' : 'denied') {
  const sent: unknown[] = [];
  const cancelled: number[][] = [];
  const api: NotificationPlugin = {
    isPermissionGranted: () => Promise.resolve(granted),
    requestPermission: vi.fn(() => Promise.resolve(answer)),
    sendNotification: (options) => {
      sent.push(options);
    },
    cancel: (ids) => {
      cancelled.push(ids);
      return Promise.resolve();
    },
    scheduleAt: (at) => ({ at: at.toISOString() }) as never,
  };
  return { api, sent, cancelled };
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

describe('TauriNotifier.askPermission (UC-41: when a first reminder is set)', () => {
  it('given no permission yet, when asked, then the system asks once, and the answer says whether it was granted', async () => {
    // Arrange
    const { api } = plugin(false, 'granted');
    const refused = plugin(false, 'denied');

    // Act
    const granted = await new TauriNotifier(api).askPermission();
    const notGranted = await new TauriNotifier(refused.api).askPermission();

    // Assert
    expect(granted).toBe(true);
    expect(notGranted).toBe(false);
    expect(api.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('given permission already, when asked, then the system is not asked', async () => {
    // Arrange
    const { api } = plugin(true);

    // Act
    const granted = await new TauriNotifier(api).askPermission();

    // Assert
    expect(granted).toBe(true);
    expect(api.requestPermission).not.toHaveBeenCalled();
  });
});

describe('TauriReminderScheduler (UC-41 step 2: Android)', () => {
  it('given reminders, when scheduled, then each is a notification with its id, title and time, at its time, even while the device is idle; cancelled by their ids', async () => {
    // Arrange
    const { api, sent, cancelled } = plugin(true);
    const scheduler = new TauriReminderScheduler(api);
    const at = new Date('2026-12-14T08:50:00.000Z');

    // Act
    await scheduler.schedule([{ id: 7, title: 'Standup', body: 'Monday 14 December, 09:00', at }]);
    await scheduler.cancel([7]);

    // Assert
    expect(sent).toEqual([
      { id: 7, title: 'Standup', body: 'Monday 14 December, 09:00', schedule: { at: at.toISOString() } },
    ]);
    expect(cancelled).toEqual([[7]]);
  });

  it('given permission refused, when reminders are scheduled, then none is', async () => {
    // Arrange
    const { api, sent } = plugin(false, 'denied');

    // Act
    await new TauriReminderScheduler(api).schedule([{ id: 7, title: 'Standup', body: '', at: new Date() }]);

    // Assert
    expect(sent).toEqual([]);
  });
});
