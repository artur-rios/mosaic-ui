import { AgentDeviceRefusedError } from '../accounts/errors';
import { matchingIds } from '../id-prefix';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import type { Remote } from '../remotes/remote';
import { currentDevice, type AccountDevice, type DeviceList, type RemovedDevice } from './devices';
import { CurrentDeviceRemovalError, DeviceAmbiguousError, DeviceNotFoundError } from './errors';
import { deferredKeyReplacement, type KeyReplacement, type KeyReplacementOutcome } from './key-replacement';

export interface DeviceManagementOptions {
  /** Where the account's devices are: the server, a folder or a drive. */
  remote: () => Remote;
  /** What replaces the keys a removed device held (UC-59): the KeyReplacer on a full device; deferred otherwise. */
  keyReplacement?: KeyReplacement;
}

/** A device removed (UC-14 step 3), and what became of the keys it held (step 4). */
export interface DeviceRemoval {
  removed: RemovedDevice;
  replacement: KeyReplacementOutcome;
}

/**
 * Managing the account's devices (UC-14, FR-DV-01 to FR-DV-03), the same in the app and in the CLI: the list with the
 * device asking marked (step 1), and removing another device (steps 2–3), after which its keys are handed to the key
 * replacement (step 4). The device asking is never removed here (AF-01: it signs out instead), and an agent device
 * removes none (AF-04); both are refused before the remote is reached, and the remote refuses them again.
 */
export class DeviceManagement {
  private readonly keyReplacement: KeyReplacement;

  constructor(private readonly options: DeviceManagementOptions) {
    this.keyReplacement = options.keyReplacement ?? deferredKeyReplacement;
  }

  /** The device list (step 1). */
  list(): Promise<DeviceList> {
    return this.options.remote().listDevices();
  }

  /**
   * The device list and the device `deviceId` names in it: its id, or a start of it of at least 8 characters, in any case
   * (FR-CL-05). DeviceNotFoundError when the account has no such device; DeviceAmbiguousError, listing them, when more
   * than one id starts with it.
   */
  async find(deviceId: string): Promise<{ list: DeviceList; device: AccountDevice }> {
    const list = await this.list();
    const exact = list.devices.find((each) => each.id === deviceId);
    const found = exact === undefined ? matchingIds(list.devices, deviceId, (each) => each.id) : [exact];
    const [device] = found;
    if (device === undefined) {
      throw new DeviceNotFoundError();
    }
    if (found.length > 1) {
      throw new DeviceAmbiguousError(
        deviceId.trim(),
        found.map((each) => ({ id: each.id, kind: 'device', title: each.name })),
      );
    }
    return { list, device };
  }

  /**
   * Removes `device`, one of `list`'s, once the User confirmed (step 2): CurrentDeviceRemovalError for the device asking
   * (AF-01), AgentDeviceRefusedError when the device asking is an agent device (AF-04), DeviceNotFoundError when it was
   * removed meanwhile (AF-02); the remote's own errors, offline ones included, pass through. The key replacement's
   * outcome comes with the removal; a removal is never undone by it.
   */
  async remove(device: AccountDevice, list: DeviceList): Promise<DeviceRemoval> {
    if (device.current) {
      throw new CurrentDeviceRemovalError();
    }
    if (currentDevice(list)?.kind === 'Agent') {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotRemove);
    }
    const removed = await this.options.remote().removeDevice(device.id);
    const replacement = await this.keyReplacement.afterRemoval(removed.keysDue);
    return { removed, replacement };
  }
}
