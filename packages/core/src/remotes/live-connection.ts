// The live link to a Mosaic server: the sync hub at `/hubs/sync` (System Requirements Document §5.8), through
// which the server tells the devices that something changed so they fetch it at once. Folder and drive remotes
// have no live connection; they watch, poll or long-poll instead (FR-SY-25).

/** The messages the hub sends (§5.8); their payloads are typed by the use cases that handle them. */
export type LiveMessage =
  'ItemsChanged' | 'KeysChanged' | 'DeviceSignedOut' | 'PairingRequested' | 'SubscriptionChanged' | 'VaultMoved';

export type LiveConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export type Unsubscribe = () => void;

export interface LiveConnection {
  readonly state: LiveConnectionState;
  /** Connects, and keeps reconnecting after a drop until stopped. */
  start(): Promise<void>;
  stop(): Promise<void>;
  on(message: LiveMessage, handler: (payload: unknown) => void): Unsubscribe;
  onStateChange(handler: (state: LiveConnectionState) => void): Unsubscribe;
}
