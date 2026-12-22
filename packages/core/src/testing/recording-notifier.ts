import type { Notification, Notifier } from '../platform/notifier';

/** A Notifier that keeps what it was asked to show, for tests to assert. */
export class RecordingNotifier implements Notifier {
  readonly notifications: Notification[] = [];

  notify(notification: Notification): Promise<void> {
    this.notifications.push(notification);
    return Promise.resolve();
  }
}
