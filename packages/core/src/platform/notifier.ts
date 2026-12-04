/** A notification shown to the user: a system notification in the app, a line on stderr in the CLI. */
export interface Notification {
  title: string;
  body?: string;
}

export interface Notifier {
  notify(notification: Notification): Promise<void>;
}
