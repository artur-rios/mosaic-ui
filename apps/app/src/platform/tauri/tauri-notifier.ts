import type { Notification, Notifier } from '@mosaic/core';

/** The functions of @tauri-apps/plugin-notification the notifier uses. */
export interface NotificationPlugin {
  isPermissionGranted: () => Promise<boolean>;
  requestPermission: () => Promise<NotificationPermission>;
  sendNotification: (options: { title: string; body?: string }) => void;
}

/** System notifications in the installed apps, through the Tauri notification plugin. */
export class TauriNotifier implements Notifier {
  constructor(private readonly plugin: NotificationPlugin) {}

  async notify({ title, body }: Notification): Promise<void> {
    const granted = (await this.plugin.isPermissionGranted()) || (await this.plugin.requestPermission()) === 'granted';
    if (granted) {
      this.plugin.sendNotification({ title, body });
    }
  }
}
