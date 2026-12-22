import type { Notification, Notifier, ReminderScheduler, ScheduledReminder } from '@mosaic/core';
import type { Schedule } from '@tauri-apps/plugin-notification';

/** The functions of @tauri-apps/plugin-notification the notifier and the reminders use. */
export interface NotificationPlugin {
  isPermissionGranted: () => Promise<boolean>;
  requestPermission: () => Promise<NotificationPermission>;
  sendNotification: (options: { id?: number; title: string; body?: string; schedule?: Schedule }) => void;
  /** Cancels the scheduled notifications of these identifiers. */
  cancel: (ids: number[]) => Promise<void>;
  /** A schedule at `at`, once, even while the device is idle (Schedule.at). */
  scheduleAt: (at: Date) => Schedule;
}

async function granted(plugin: NotificationPlugin): Promise<boolean> {
  return (await plugin.isPermissionGranted()) || (await plugin.requestPermission()) === 'granted';
}

/** System notifications in the installed apps, through the Tauri notification plugin. */
export class TauriNotifier implements Notifier {
  constructor(private readonly plugin: NotificationPlugin) {}

  async notify({ title, body }: Notification): Promise<void> {
    if (await granted(this.plugin)) {
      this.plugin.sendNotification({ title, body });
    }
  }

  /** Asks the system for permission to notify where it was not given (UC-41: a first reminder set); answers if it is. */
  askPermission(): Promise<boolean> {
    return granted(this.plugin);
  }
}

/**
 * Android's scheduled notifications: an event's reminders (UC-41 step 2) and a Pomodoro session's end (UC-45), each
 * scheduled with the system at its time, once, even while the device is idle, so it shows while the app is closed. The
 * manifest declares the exact-alarm permission (the owner's decision of 2026-12-10), so each rings on time.
 */
export class TauriReminderScheduler implements ReminderScheduler {
  constructor(private readonly plugin: NotificationPlugin) {}

  async schedule(reminders: ScheduledReminder[]): Promise<void> {
    if (!(await granted(this.plugin))) {
      return;
    }
    for (const { id, title, body, at } of reminders) {
      this.plugin.sendNotification({ id, title, body, schedule: this.plugin.scheduleAt(at) });
    }
  }

  cancel(ids: number[]): Promise<void> {
    return this.plugin.cancel(ids);
  }
}
