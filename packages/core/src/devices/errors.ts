import { MosaicError } from '../errors';

/** The device to remove is the one asking (UC-14 AF-01): it signs out instead (UC-06). */
export class CurrentDeviceRemovalError extends MosaicError {
  constructor(
    message = "This is the device you are using. Sign it out instead: removing is for the account's other devices.",
  ) {
    super('current-device-removal', message);
  }
}

/** The account has no such device (UC-14 AF-02): removed meanwhile, or never the account's. */
export class DeviceNotFoundError extends MosaicError {
  constructor() {
    super('device-not-found', 'This account has no such device. It may have been removed already.');
  }
}
