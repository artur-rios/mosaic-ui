import {
  AccountsClient,
  AgentKeyStore,
  checkMosaicServer,
  DeviceSessions,
  DeviceSessionStore,
  joinMovedVault,
  joinsWithHeldKeys,
  keepMovedVaultCopy,
  LocalDeviceStore,
  loadOrCreateDeviceKeys,
  MovedVaultRecord,
  ServerClient,
  ServerRemote,
  MoveNotPossibleError,
  NotSignedInError,
  storedSigningDevice,
  VaultKeyStore,
  VaultMover,
  type Argon2idLimits,
  type ContentKeySync,
  type DeviceSession,
  type FetchLike,
  type Keeping,
  type MoveCancelled,
  type MoveCheck,
  type MoveDone,
  type MoveProgress,
  type MoveSource,
  type MoveTarget,
  type MoveUnderWay,
  type RecordStore,
  type Remote,
  type SecureStorage,
  type ServerCheck,
  type UploadAgainCheck,
  type UploadAgainTarget,
  type SyncEngine,
  type SyncItems,
  type VaultMove,
} from '@mosaic/core';

import type { RemoteFolderChoice } from '../stores/keeping-store';
import type { PlatformKind } from './detect';
import type { DropboxConnector, DropboxPurpose } from './dropbox-connector';

// Moving the vault to another remote in the app (UC-55), and following a move made elsewhere (step 5, AF-05): the core's
// mover and the follow-up, over this device's records, keys and sessions. The session on the server a vault moves to
// is kept apart from this device's own until the move is done (AF-02), so the vault stays where it was meanwhile.

/** Where the session on the server a vault moves to is kept until the move is done: beside this device's own. */
export const MOVE_SESSION_SECRET = 'mosaic.move-session';

/**
 * The address a move to Dropbox goes by in the move's steps (UC-57): Dropbox has none of its own, the vault going to
 * Mosaic's app folder in the account connected.
 */
export const DROPBOX_ADDRESS = 'dropbox:';

/** Dropbox as a move's target or the place a move went (UC-57): where the build names an app key. */
export interface MoveDropbox {
  /** Sends the person to Dropbox's page; null where the platform cannot. */
  connector: DropboxConnector | null;
  /** Whether this device holds Dropbox's tokens. */
  connected: () => Promise<boolean>;
  /** The remote of Mosaic's app folder, this device in it under `identifier`. */
  remote: (identifier: () => Promise<string | null>) => Remote;
}

/** Why this device does not move the vault now (step 1): only an unlocked full device does. */
export type MoveBlock = 'agent' | 'locked' | null;

export interface VaultMoveParts {
  platform: PlatformKind;
  keeping: Keeping | null;
  fetch?: FetchLike;
  sync: SyncEngine;
  items: () => Promise<SyncItems>;
  recordStore: () => Promise<RecordStore>;
  secureStorage: () => Promise<SecureStorage>;
  contentKeys?: ContentKeySync;
  limits?: Argon2idLimits;
  /** This device's name, which the new remote shows its history by. */
  deviceName: string;
  /** The vault's remote on the server it is kept through now; null when it is kept on this device. */
  currentRemote: (() => Remote) | null;
  /** Ends this device's session on that server: the session alone, never the keys or the data. */
  endCurrentSession: () => Promise<void>;
  /** Removes what signing out removes from this device: its records of the vault and its keys. */
  removeLocalData: () => Promise<void>;
  /**
   * Picks a folder on this computer to move the vault to (UC-56): the Windows and Linux apps' picker; null elsewhere.
   */
  chooseFolder?: (() => Promise<RemoteFolderChoice>) | null;
  /**
   * The folder remote at `path`, this device in it under `identifier` (the one its history names): a folder the vault
   * moves to, or follows a move to. Null where the app syncs through no folder.
   */
  folderRemote?: ((path: string, identifier: () => Promise<string | null>) => Remote) | null;
  /** Dropbox, to move the vault to or follow it there (UC-57); null when the build names no app key. */
  dropbox?: MoveDropbox | null;
}

/** A server the vault moves to, or this device joins after a move: its endpoints, with a session kept in `store`. */
export interface OtherServer {
  accounts: AccountsClient;
  remote: ServerRemote;
  /** Ends the session there, best effort. */
  signOut: () => Promise<void>;
}

/** Moving the vault (UC-55 steps 1 to 4, AF-01 to AF-05), as the settings screen drives it. */
export class AppVaultMove {
  private readonly mover: VaultMover;
  private readonly servers = new Map<string, OtherServer>();
  /** The folders picked to move the vault to: a move's address is one of them, or a server's. */
  private readonly folders = new Set<string>();

  constructor(private readonly parts: VaultMoveParts) {
    this.mover = new VaultMover({
      engine: parts.sync,
      items: parts.items,
      store: parts.recordStore,
      storage: parts.secureStorage,
      contentKeys: parts.contentKeys,
      limits: parts.limits,
    });
  }

  /** Where the vault is now: this device alone, a server, a folder on this computer, or Dropbox. */
  get from(): Keeping['kind'] | null {
    return this.parts.keeping?.kind ?? null;
  }

  /** Whether the vault can move to a folder on this computer: the Windows and Linux apps (UC-56). */
  get canMoveToFolder(): boolean {
    return (this.parts.chooseFolder ?? null) !== null && (this.parts.folderRemote ?? null) !== null;
  }

  /** Whether the vault can move to Dropbox: where the build names an app key and the platform can connect it (UC-57). */
  get canMoveToDropbox(): boolean {
    return (this.parts.dropbox?.connector ?? null) !== null;
  }

  /** Whether this device holds Dropbox's tokens: a move to Dropbox connects it first when it does not. */
  async dropboxConnected(): Promise<boolean> {
    return (await this.parts.dropbox?.connected().catch(() => false)) ?? false;
  }

  /**
   * Step 1 for Dropbox (UC-57): connects it, in the system browser on an installed app; the web version leaves for
   * Dropbox's page, and its return goes on with `purpose`.
   */
  async connectDropbox(purpose: DropboxPurpose = 'move'): Promise<void> {
    const connector = this.parts.dropbox?.connector ?? null;
    if (connector === null) {
      throw new Error('This build cannot connect Dropbox.');
    }
    await connector.connect(purpose);
  }

  /** Step 1 for a folder (UC-56): picked in the system's dialog; the move goes to it once chosen. */
  async chooseFolder(): Promise<RemoteFolderChoice> {
    const choose = this.parts.chooseFolder;
    if (choose === undefined || choose === null) {
      return { kind: 'cancelled' };
    }
    const choice = await choose();
    if (choice.kind === 'chosen') {
      this.folders.add(choice.folder);
    }
    return choice;
  }

  /**
   * Before uploading the vault again (UC-76): the server deleted it, a subscription accepts uploads, and it fits. Answers
   * what goes up.
   */
  async checkUploadAgain(): Promise<UploadAgainCheck> {
    return this.mover.checkUploadAgain(await this.uploadAgainTarget());
  }

  /** The keys of the vault uploaded again: the passphrase, chosen twice, and a new recovery key, answered once. */
  prepareUploadAgain(passphrase: string, repeated: string): Promise<string> {
    return this.mover.prepareUploadAgain(passphrase, repeated);
  }

  /** Uploads the vault again (UC-76), every item with `onProgress` told; the other devices catch up by themselves. */
  async uploadAgain(onProgress?: (progress: MoveProgress) => void): Promise<{ items: number }> {
    return this.mover.uploadAgain(await this.uploadAgainTarget(), onProgress);
  }

  /** The server the vault is kept through, and this device there, as it signs what it uploads. */
  private async uploadAgainTarget(): Promise<UploadAgainTarget> {
    const remote = this.parts.currentRemote;
    if (remote === null || this.parts.keeping?.kind !== 'server') {
      throw new MoveNotPossibleError('This vault is not kept on a Mosaic server.');
    }
    const device = await storedSigningDevice(await this.parts.secureStorage());
    if (device === null) {
      throw new NotSignedInError();
    }
    return { remote: remote(), device };
  }

  /** Whether this device moves the vault now: an agent device never does, and a locked one unlocks first. */
  async blocked(): Promise<MoveBlock> {
    const storage = await this.parts.secureStorage();
    if ((await new VaultKeyStore(storage).load()) !== null) {
      return null;
    }
    return (await new AgentKeyStore(storage).load()) === null ? 'locked' : 'agent';
  }

  /**
   * What to say of a server that did not answer. The web version reaches any server during a move (its CSP allows
   * https:), but only one whose CORS allows its origin, and a refusal reads as no answer: it says so.
   */
  noAnswer(url: string): string {
    if (this.parts.platform !== 'web') {
      return `The server at ${url} does not answer: check the address and your connection.`;
    }
    return `${url} did not answer this web version. If it is a Mosaic server, it must allow ${window.location.origin} (MOSAIC_CORS_ORIGINS), or use the desktop app or the CLI.`;
  }

  /** Why this app cannot go on with the server at `address`; null when it answers as Mosaic. */
  async problemReaching(address: string): Promise<string | null> {
    const check = await this.checkServer(address).catch(() => ({ outcome: 'no-answer' as const, url: address }));
    switch (check.outcome) {
      case 'mosaic':
        return null;
      case 'not-mosaic':
        return `${check.url} answers, but not as a Mosaic server.`;
      case 'invalid-address':
        return `${address} is not an address this app can reach.`;
      case 'no-answer':
        return this.noAnswer(check.url);
    }
  }

  /** Step 1: whether the address answers as a Mosaic server. */
  checkServer(address: string): Promise<ServerCheck> {
    return checkMosaicServer(address, { fetch: this.parts.fetch });
  }

  /** The server at `address`, its session there kept apart until the move is done. */
  server(address: string): OtherServer {
    let server = this.servers.get(address);
    if (server === undefined) {
      const store = () => this.sessionStore();
      const anonymous = new AccountsClient(new ServerClient({ baseUrl: address, fetch: this.parts.fetch }));
      const sessions = new DeviceSessions({
        store: {
          load: async () => (await store()).load(),
          save: async (session) => {
            await (await store()).save(session);
          },
          clear: async () => {
            await (await store()).clear();
          },
        },
        renew: (renewalToken) => anonymous.renewSession(renewalToken),
        forget: async () => {
          await (await store()).clear();
        },
      });
      const client = new ServerClient({
        baseUrl: address,
        fetch: this.parts.fetch,
        accessToken: () => sessions.accessToken(),
        renewAccessToken: (refused) => sessions.refused(refused),
      });
      const signedIn = new AccountsClient(client);
      server = {
        accounts: anonymous,
        remote: new ServerRemote(client),
        signOut: () => signedIn.signOut().catch(() => undefined),
      };
      this.servers.set(address, server);
    }
    return server;
  }

  /** Keeps the session the sign-in or the registration there answered (step 1). */
  async keepTargetSession(session: DeviceSession): Promise<void> {
    await (await this.sessionStore()).save(session);
  }

  /** Whether this device is signed in to the server it moves to, from a move started before. */
  async signedInThere(): Promise<boolean> {
    return (await (await this.sessionStore()).load()) !== null;
  }

  /** The move under way on this device, stopped midway: it goes on at the next start (AF-02). */
  underWay(): Promise<MoveUnderWay | null> {
    return this.mover.underWay();
  }

  /** Step 2 for a vault kept on this device: the passphrase chosen twice; answers the recovery key, shown once. */
  async prepareKeys(passphrase: string, repeated: string): Promise<string> {
    return this.mover.prepareKeys(await this.source(), passphrase, repeated);
  }

  /** AF-01 and AF-03 before anything is sent: answers what the move sends. */
  async check(address: string): Promise<MoveCheck> {
    return this.mover.check(await this.source(), await this.target(address));
  }

  /** Steps 2 to 4 to the server at `address`, `onProgress` told of each item. */
  async move(address: string, onProgress: (progress: MoveProgress) => void): Promise<MoveDone> {
    return this.mover.move(await this.source(), await this.target(address), onProgress);
  }

  /** AF-05: the vault stays on this device alone. */
  async moveToDevice(): Promise<MoveDone> {
    const done = await this.mover.move(await this.source(), { kind: 'device' });
    await new DeviceSessionStore(await this.parts.secureStorage()).clear();
    return done;
  }

  /** AF-02: the move stops; the vault stays where it is. Answers what stays there. */
  async cancel(): Promise<MoveCancelled> {
    const under = await this.mover.underWay();
    if (under?.destination.kind === 'server' && (await this.signedInThere())) {
      return this.mover.cancel(await this.target(under.destination.address));
    }
    if (under?.destination.kind === 'folder' || under?.destination.kind === 'dropbox') {
      // A folder or Dropbox keeps no session to forget: the move's records go, what was copied there stays.
      return this.mover.cancel();
    }
    if (under === null) {
      // Nothing under way: the session there, made before anything was sent, goes.
      await (await this.sessionStore()).clear();
    }
    return this.mover.cancel();
  }

  /** Signs out of the server the move would have gone to, before anything was sent there. */
  async forgetTarget(): Promise<void> {
    await (await this.sessionStore()).clear();
  }

  private async sessionStore(): Promise<DeviceSessionStore> {
    return new DeviceSessionStore(await this.parts.secureStorage(), MOVE_SESSION_SECRET);
  }

  /**
   * A folder on this computer as the move's target (UC-56): this device goes on there under the identifier its history
   * names (its session's on a server, its own on this device), which it keeps once the move is done.
   */
  private async folderTarget(path: string, storage: SecureStorage): Promise<Exclude<MoveTarget, { kind: 'device' }>> {
    const open = this.parts.folderRemote;
    if (open === undefined || open === null) {
      throw new Error('This app syncs through no folder.');
    }
    const id =
      (await new DeviceSessionStore(storage).load())?.deviceId ??
      (await new LocalDeviceStore(storage).load()) ??
      (await new LocalDeviceStore(storage).ensure());
    const own = await loadOrCreateDeviceKeys(storage);
    return {
      kind: 'folder',
      address: path,
      remote: open(path, () => Promise.resolve(id)),
      device: { id, signingPrivateKey: own.signingPrivateKey },
      adopt: async () => {
        await new LocalDeviceStore(storage).keep(id);
        // The session on the server left is of no use there any more: the folder knows this device by its identifier.
        await new DeviceSessionStore(storage).clear();
      },
      forget: () => Promise.resolve(),
    };
  }

  /**
   * Dropbox as the move's target (UC-57): this device goes on in Mosaic's app folder under the identifier its history
   * names, as in a folder, with the tokens connecting Dropbox kept.
   */
  private async dropboxTarget(storage: SecureStorage): Promise<Exclude<MoveTarget, { kind: 'device' }>> {
    const dropbox = this.parts.dropbox ?? null;
    if (dropbox === null) {
      throw new Error('This build cannot reach Dropbox.');
    }
    const id =
      (await new DeviceSessionStore(storage).load())?.deviceId ??
      (await new LocalDeviceStore(storage).load()) ??
      (await new LocalDeviceStore(storage).ensure());
    const own = await loadOrCreateDeviceKeys(storage);
    return {
      kind: 'dropbox',
      address: null,
      remote: dropbox.remote(() => Promise.resolve(id)),
      device: { id, signingPrivateKey: own.signingPrivateKey },
      adopt: async () => {
        await new LocalDeviceStore(storage).keep(id);
        await new DeviceSessionStore(storage).clear();
      },
      forget: () => Promise.resolve(),
    };
  }

  private async source(): Promise<MoveSource> {
    const keeping = this.parts.keeping;
    const storage = await this.parts.secureStorage();
    if (keeping?.kind === 'server' && this.parts.currentRemote !== null) {
      return {
        kind: 'server',
        address: keeping.url,
        remote: this.parts.currentRemote(),
        end: this.parts.endCurrentSession,
      };
    }
    if (keeping?.kind === 'folder' && this.parts.currentRemote !== null) {
      // A folder keeps no session: nothing ends there once the vault left it.
      return {
        kind: 'folder',
        address: keeping.path,
        remote: this.parts.currentRemote(),
        end: () => Promise.resolve(),
      };
    }
    if (keeping?.kind === 'dropbox' && this.parts.currentRemote !== null) {
      // Dropbox keeps no session of Mosaic's: its tokens stay, for connecting it again.
      return { kind: 'dropbox', address: null, remote: this.parts.currentRemote(), end: () => Promise.resolve() };
    }
    const id = await new LocalDeviceStore(storage).load();
    if (id === null) {
      throw new Error('This device holds no vault of its own.');
    }
    return { kind: 'device', deviceId: id, deviceName: this.parts.deviceName };
  }

  private async target(address: string): Promise<Exclude<MoveTarget, { kind: 'device' }>> {
    const storage = await this.parts.secureStorage();
    const under = await this.mover.underWay();
    if (address === DROPBOX_ADDRESS) {
      return this.dropboxTarget(storage);
    }
    if (this.folders.has(address) || (under?.destination.kind === 'folder' && under.destination.address === address)) {
      return this.folderTarget(address, storage);
    }
    const server = this.server(address);
    const store = new DeviceSessionStore(storage, MOVE_SESSION_SECRET);
    const session = await store.load();
    if (session === null) {
      throw new Error('This device is not signed in to that server.');
    }
    const own = await loadOrCreateDeviceKeys(storage);
    return {
      kind: 'server',
      address,
      remote: server.remote,
      device: { id: session.deviceId, signingPrivateKey: own.signingPrivateKey },
      adopt: async () => {
        const there = await store.load();
        if (there !== null) {
          await new DeviceSessionStore(storage).save(there);
        }
        await store.clear();
      },
      forget: async () => {
        await server.signOut();
        await store.clear();
      },
    };
  }
}

/** Moving the vault, as the move store uses it: AppVaultMove, or a fake in tests. */
export type VaultMoveService = Pick<
  AppVaultMove,
  | 'from'
  | 'canMoveToFolder'
  | 'chooseFolder'
  | 'canMoveToDropbox'
  | 'dropboxConnected'
  | 'connectDropbox'
  | 'blocked'
  | 'noAnswer'
  | 'checkServer'
  | 'server'
  | 'keepTargetSession'
  | 'signedInThere'
  | 'underWay'
  | 'prepareKeys'
  | 'check'
  | 'move'
  | 'moveToDevice'
  | 'cancel'
  | 'forgetTarget'
>;

/** Uploading the vault again after the server deleted it (UC-76), as its store uses it: AppVaultMove, or a fake. */
export type UploadAgainService = Pick<
  AppVaultMove,
  'blocked' | 'checkUploadAgain' | 'prepareUploadAgain' | 'uploadAgain'
>;

/** What this device does once it found the vault moved (UC-55 step 5, AF-05). */
export type FollowOutcome = 'joined' | 'unlock' | 'kept-copy' | 'removed';

/** Following a move, as the moved-vault store uses it: AppMovedVault, or a fake in tests. */
export type MovedVaultService = Pick<
  AppMovedVault,
  | 'moved'
  | 'problemReaching'
  | 'accountsAt'
  | 'join'
  | 'keepCopy'
  | 'remove'
  | 'canFollowToFolder'
  | 'chooseFolder'
  | 'joinFolder'
  | 'canFollowToDropbox'
  | 'dropboxConnected'
  | 'connectDropbox'
  | 'joinDropbox'
>;

/** Following a move made on another device (step 5, AF-05), as the moved-vault screen drives it. */
export class AppMovedVault {
  private readonly move: AppVaultMove;

  constructor(private readonly parts: VaultMoveParts) {
    this.move = new AppVaultMove(parts);
  }

  /** The move found, as the sync answered it; null when the vault was not moved. */
  async moved(): Promise<VaultMove | null> {
    return new MovedVaultRecord(await this.parts.recordStore()).load();
  }

  /** Why this app cannot reach the vault's new server (a web version the server's CORS does not allow); null when it can. */
  problemReaching(address: string): Promise<string | null> {
    return this.move.problemReaching(address);
  }

  /** The new server's account endpoints, which the sign-in there uses. */
  accountsAt(address: string): AccountsClient {
    return this.move.server(address).accounts;
  }

  /**
   * Step 5, once this device signed in to the new server with `session`: it is this device's session now, the session
   * on the server left ends, and this device joins the vault there with the keys it holds when it was a device of the
   * server left and they open the vault there (the owner's rule); otherwise the keys go, and it unlocks as a new device
   * does (UC-10, UC-13, UC-11). Its data is kept either way, and the first sync there merges it.
   */
  async join(address: string, session: DeviceSession): Promise<FollowOutcome> {
    const storage = await this.parts.secureStorage();
    const former = (await new DeviceSessionStore(storage).load())?.deviceId ?? null;
    await this.parts.endCurrentSession().catch(() => undefined);
    await new DeviceSessionStore(storage).save(session);
    const remote = this.move.server(address).remote;
    // The new server's session is this device's own now: the move's store holds it for the remote's requests.
    await this.move.keepTargetSession(session);
    const joins = former !== null && (await joinsWithHeldKeys(remote, storage, former).catch(() => false));
    await this.move.forgetTarget();
    if (!joins) {
      await new VaultKeyStore(storage).clear();
    }
    await joinMovedVault(this.parts.sync, new MovedVaultRecord(await this.parts.recordStore()));
    return joins ? 'joined' : 'unlock';
  }

  /** Whether this app follows a move to a folder on this computer: the Windows and Linux apps (UC-56). */
  get canFollowToFolder(): boolean {
    return this.move.canMoveToFolder;
  }

  /** Picks the folder the vault was moved to, in the system's dialog, which admits it for this app. */
  chooseFolder(): Promise<RemoteFolderChoice> {
    return this.move.chooseFolder();
  }

  /**
   * Step 5 for a move to the folder at `path` on this computer (UC-56): this device goes on there under the identifier
   * its history names, the session on the server left ending, and joins with the keys it holds when the folder lists it
   * among its former devices and they open the vault there; otherwise the keys go, and it unlocks or pairs.
   */
  async joinFolder(path: string): Promise<FollowOutcome> {
    const open = this.parts.folderRemote;
    if (open === undefined || open === null) {
      throw new Error('This app syncs through no folder.');
    }
    const storage = await this.parts.secureStorage();
    const former =
      (await new DeviceSessionStore(storage).load())?.deviceId ?? (await new LocalDeviceStore(storage).load());
    await this.parts.endCurrentSession().catch(() => undefined);
    await new DeviceSessionStore(storage).clear();
    const id = former ?? (await new LocalDeviceStore(storage).ensure());
    await new LocalDeviceStore(storage).keep(id);
    const remote = open(path, () => Promise.resolve(id));
    const joins = former !== null && (await joinsWithHeldKeys(remote, storage, former).catch(() => false));
    if (!joins) {
      await new VaultKeyStore(storage).clear();
    }
    await joinMovedVault(this.parts.sync, new MovedVaultRecord(await this.parts.recordStore()));
    return joins ? 'joined' : 'unlock';
  }

  /** Whether this app follows a move to Dropbox: where the build names an app key (UC-57). */
  get canFollowToDropbox(): boolean {
    return this.move.canMoveToDropbox;
  }

  /** Whether this device holds Dropbox's tokens already. */
  dropboxConnected(): Promise<boolean> {
    return this.move.dropboxConnected();
  }

  /** Connects Dropbox to follow the move there: the web version comes back to the app, which follows it then. */
  connectDropbox(): Promise<void> {
    return this.move.connectDropbox('follow');
  }

  /**
   * Step 5 for a move to Dropbox (UC-57), once connected: as for a folder, this device goes on in Mosaic's app folder
   * under the identifier its history names, joining with the keys it holds when it is among the vault's former devices.
   */
  async joinDropbox(): Promise<FollowOutcome> {
    const dropbox = this.parts.dropbox ?? null;
    if (dropbox === null) {
      throw new Error('This build cannot reach Dropbox.');
    }
    const storage = await this.parts.secureStorage();
    const former =
      (await new DeviceSessionStore(storage).load())?.deviceId ?? (await new LocalDeviceStore(storage).load());
    await this.parts.endCurrentSession().catch(() => undefined);
    await new DeviceSessionStore(storage).clear();
    const id = former ?? (await new LocalDeviceStore(storage).ensure());
    await new LocalDeviceStore(storage).keep(id);
    const remote = dropbox.remote(() => Promise.resolve(id));
    const joins = former !== null && (await joinsWithHeldKeys(remote, storage, former).catch(() => false));
    if (!joins) {
      await new VaultKeyStore(storage).clear();
    }
    await joinMovedVault(this.parts.sync, new MovedVaultRecord(await this.parts.recordStore()));
    return joins ? 'joined' : 'unlock';
  }

  /** AF-05, keep a copy: the vault is this device's own now, kept on it alone. */
  async keepCopy(): Promise<'kept-copy'> {
    // The session on the server left is of no use any more: it ends there, the keys and the data staying here.
    await this.parts.endCurrentSession().catch(() => undefined);
    await keepMovedVaultCopy(
      this.parts.sync,
      await this.parts.secureStorage(),
      new MovedVaultRecord(await this.parts.recordStore()),
    );
    return 'kept-copy';
  }

  /** AF-05, remove (confirmed): the vault's records, files and keys leave this device. */
  async remove(): Promise<'removed'> {
    await this.parts.endCurrentSession().catch(() => undefined);
    await this.parts.removeLocalData();
    await new MovedVaultRecord(await this.parts.recordStore()).clear();
    return 'removed';
  }
}
