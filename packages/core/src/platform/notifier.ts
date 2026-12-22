/** A notification shown to the user: a system notification in the app, a line on stderr in the CLI. */
export interface Notification {
  title: string;
  body?: string;
}

export interface Notifier {
  notify(notification: Notification): Promise<void>;
  /**
   * Asks for permission to notify where the platform asks for one and has not been answered (UC-41: when a first
   * reminder is set); answers whether notifications are allowed. Absent where nothing is asked.
   */
  askPermission?(): Promise<boolean>;
}
