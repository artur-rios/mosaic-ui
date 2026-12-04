import { MosaicError } from '../errors';

/** Typed text that is not a pairing code: not 8 of its letters and digits. */
export class PairingCodeInvalidError extends MosaicError {
  constructor() {
    super('pairing-code-invalid', 'A pairing code has 8 letters and digits, such as 7KQM-4WXD.');
  }
}

/**
 * The code or the QR code names no pairing (UC-11 AF-02): mistyped, or for a pairing that is gone. The server never says
 * whether such a pairing exists.
 */
export class PairingNotFoundError extends MosaicError {
  constructor() {
    super('pairing-not-found', 'This code does not work. Check it, or start again on the device you pair from.');
  }
}

/** The pairing expired before it was used, or was closed (UC-11 AF-01): both devices start again. */
export class PairingExpiredError extends MosaicError {
  constructor() {
    super('pairing-expired', 'This pairing has expired. Start again on the device you pair from.');
  }
}

/** The User declined the new device on the device they pair from (UC-11 AF-03). */
export class PairingDeclinedError extends MosaicError {
  constructor() {
    super('pairing-declined', 'The device you pair from declined this pairing.');
  }
}

/** Another device already asked to pair with this code (UC-11 AF-04). */
export class PairingAlreadyRequestedError extends MosaicError {
  constructor() {
    super(
      'pairing-already-requested',
      'Another device already asked to pair with this code. Start again on the device you pair from.',
    );
  }
}

/** The pairing was approved, declined, used or expired before this answer reached it. */
export class PairingFinishedError extends MosaicError {
  constructor() {
    super('pairing-finished', 'This pairing is finished: it was approved, declined, used or has expired.');
  }
}

/** An agent device is paired with at least one project (UC-11 AF-07). */
export class AgentProjectsRequiredError extends MosaicError {
  constructor() {
    super('agent-projects-required', 'Choose at least one project for an agent device.');
  }
}

/** Only the Mosaic CLI joins as an agent device (System Requirements Document §4.5). */
export class AgentDeviceMustBeCliError extends MosaicError {
  constructor() {
    super('agent-device-must-be-cli', 'Only the Mosaic CLI can join as an agent device.');
  }
}

/**
 * A key sealed to this device does not open, or is not the key it says (FR-VK-18): it was changed on its way, or sealed
 * to another device. Nothing of the pairing is kept.
 */
export class SealedKeyUnreadableError extends MosaicError {
  constructor() {
    super(
      'sealed-key-unreadable',
      'The keys this device received do not open. Start again on the device you pair from.',
    );
  }
}

/** Only an unlocked full device adds a device: it holds the keys it hands over (UC-11 precondition). */
export class VaultLockedError extends MosaicError {
  constructor() {
    super('vault-locked', 'Unlock the vault on this device first.');
  }
}
