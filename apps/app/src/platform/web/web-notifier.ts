import type { Notification as MosaicNotification, Notifier } from '@mosaic/core';

/** The browser's Notification API, as the notifier uses it. */
export interface NotificationApi {
  permission: () => NotificationPermission;
  requestPermission: () => Promise<NotificationPermission>;
  show: (title: string, options: { body?: string }) => void;
}

/** The browser's Notification API, or null where there is none (an iPhone's Safari outside the installed app). */
export function browserNotificationApi(): NotificationApi | null {
  if (typeof Notification === 'undefined') {
    return null;
  }
  return {
    permission: () => Notification.permission,
    requestPermission: () => Notification.requestPermission(),
    show: (title, options) => {
      new Notification(title, options);
    },
  };
}

/**
 * Notifications in the web version: asked for the first time one is shown, and never again once the user
 * refused; where the browser has none, notifying does nothing (the app shows its state on screen anyway).
 */
export class WebNotifier implements Notifier {
  constructor(private readonly api: NotificationApi | null) {}

  async notify({ title, body }: MosaicNotification): Promise<void> {
    if (this.api === null) {
      return;
    }
    let permission = this.api.permission();
    if (permission === 'default') {
      permission = await this.api.requestPermission();
    }
    if (permission === 'granted') {
      this.api.show(title, { body });
    }
  }

  /**
   * Asks the browser for permission to notify, once (UC-41: when a first reminder is set), so a reminder's notification
   * needs no asking when it comes; never again once refused. Answers whether it is granted.
   */
  async askPermission(): Promise<boolean> {
    if (this.api === null) {
      return false;
    }
    const permission = this.api.permission();
    return (permission === 'default' ? await this.api.requestPermission() : permission) === 'granted';
  }
}
