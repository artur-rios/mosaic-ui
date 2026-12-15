import { MosaicError } from '@mosaic/core';

// Opening Paddle's checkout (UC-72 step 3): the server answers its address, checked by @mosaic/core's isCheckoutUrl,
// and the platform shows it. No card, Pix key or other payment data passes through Mosaic (BR-67): the checkout is
// Paddle's, in a browser tab or the system's browser.

/** Where a checkout shows: prepared at the User's click, before the server answers with its address. */
export interface CheckoutWindow {
  /** Shows the checkout at `url`. */
  show: (url: string) => Promise<void>;
  /** Closes what was prepared: no checkout could be started. */
  cancel: () => void;
}

/** Prepares a checkout's window: called in the click's handler, before anything is awaited. */
export type CheckoutOpener = () => CheckoutWindow;

/** The platform could not open the checkout: the address was refused, or no browser could be started. */
export class CheckoutNotOpenedError extends MosaicError {
  constructor() {
    super('checkout-not-opened', 'The checkout could not be opened on this device.');
  }
}

/**
 * The platform could not open Paddle's customer portal (UC-74): the link was refused, or no browser could be started. A
 * portal shows where a checkout does, prepared the same way (a CheckoutOpener).
 */
export class PortalNotOpenedError extends MosaicError {
  constructor() {
    super('portal-not-opened', "Paddle's customer portal could not be opened on this device.");
  }
}
