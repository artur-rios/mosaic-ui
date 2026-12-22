import { MosaicError } from '../errors';
import { AmbiguousIdError, type IdMatch } from '../id-prefix';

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

/** The start of an id given is the start of more than one device's (FR-CL-05): they are listed. */
export class DeviceAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'device-ambiguous',
      `${String(matches.length)} devices have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/**
 * Taking a project from an agent device would leave it none (UC-60 AF-01): an agent device always keeps at least one.
 * Removing the device (UC-14) is offered instead.
 */
export class AgentLastProjectError extends MosaicError {
  constructor() {
    super(
      'agent-last-project',
      'An agent device keeps at least one project: remove the device instead of taking its last project.',
    );
  }
}

/** A project's key was replaced meanwhile (UC-60): nothing changed, and the device's projects are read again. */
export class ProjectKeyReplacedError extends MosaicError {
  constructor() {
    super(
      'project-key-replaced',
      "That project's key was replaced meanwhile. Nothing changed: read the device's projects again.",
    );
  }
}

/** A full device holds every project (UC-60): only an agent device's projects change. */
export class FullDeviceHasNoProjectsError extends MosaicError {
  constructor() {
    super('full-device-has-no-projects', "A full device holds every project: only an agent device's projects change.");
  }
}
