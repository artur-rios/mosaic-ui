import type { DeviceList, RemovedDevice } from '../devices/devices';
import { NotAvailableYetError } from '../errors';
import type {
  ChangeFeed,
  ItemRevision,
  Remote,
  RemoteKind,
  RemoteStorage,
  VaultEnvelopes,
  VaultMove,
  WrappedContentKey,
} from './remote';

/** A remote whose every operation fails as not available yet, naming the use case that brings it. */
export abstract class UnavailableRemote implements Remote {
  protected constructor(
    readonly kind: RemoteKind,
    private readonly feature: string,
    private readonly useCase: string,
  ) {}

  listChanges(): Promise<ChangeFeed> {
    return this.notYet();
  }

  getItem(): Promise<ItemRevision | null> {
    return this.notYet();
  }

  putItem(): Promise<string> {
    return this.notYet();
  }

  deleteItem(): Promise<boolean> {
    return this.notYet();
  }

  createVault(): Promise<void> {
    return this.notYet();
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return this.notYet();
  }

  putEnvelopes(): Promise<void> {
    return this.notYet();
  }

  replacePassphraseEnvelope(): Promise<void> {
    return this.notYet();
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return this.notYet();
  }

  putContentKey(): Promise<void> {
    return this.notYet();
  }

  deleteContentKey(): Promise<boolean> {
    return this.notYet();
  }

  listDevices(): Promise<DeviceList> {
    return this.notYet();
  }

  removeDevice(): Promise<RemovedDevice> {
    return this.notYet();
  }

  getMove(): Promise<VaultMove | null> {
    return this.notYet();
  }

  recordMove(): Promise<VaultMove> {
    return this.notYet();
  }

  storage(): Promise<RemoteStorage> {
    return this.notYet();
  }

  private notYet<T>(): Promise<T> {
    return Promise.reject(new NotAvailableYetError(this.feature, this.useCase));
  }
}
