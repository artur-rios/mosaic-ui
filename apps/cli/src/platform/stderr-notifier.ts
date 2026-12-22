import type { Notification, Notifier } from '@mosaic/core';

import type { Output } from '../output';

/** The CLI's notifier: a terminal has no system notifications, so they go to stderr, never mixed into stdout. */
export class StderrNotifier implements Notifier {
  constructor(private readonly output: Output) {}

  notify(notification: Notification): Promise<void> {
    this.output.notification(notification);
    return Promise.resolve();
  }
}
