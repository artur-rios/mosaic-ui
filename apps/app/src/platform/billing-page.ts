import { MosaicError } from '@mosaic/core';

// Opening the payment provider's pages (UC-72 step 3, UC-74 step 1): the server answers the hosted checkout's address,
// or a session link of the customer area, checked by @mosaic/core's isBillingUrl, and the platform shows it. No card or
// other payment data passes through Mosaic (BR-67): the pages are the provider's, in a browser tab or the system's
// browser. Where they return to is the operator's setting: the web host's small pages (/subscribed, /checkout-closed,
// /billing-done), which only say to go back to Mosaic.

/** Which of the provider's pages is opened: the hosted checkout, or the customer area. */
export type BillingPageKind = 'checkout' | 'customer-area';

/** Where a page shows: prepared at the User's click, before the server answers with its address. */
export interface BillingPage {
  /** Shows the page at `url`. */
  show: (url: string) => Promise<void>;
  /** Closes what was prepared: no address came. */
  cancel: () => void;
}

/** Prepares where a page of `kind` shows: called in the click's handler, before anything is awaited. */
export type BillingPageOpener = (kind: BillingPageKind) => BillingPage;

/** The platform could not open the checkout: the address was refused, or no browser could be started. */
export class CheckoutNotOpenedError extends MosaicError {
  constructor() {
    super('checkout-not-opened', 'The checkout could not be opened on this device.');
  }
}

/** The platform could not open the customer area (UC-74): the link was refused, or no browser could be started. */
export class PortalNotOpenedError extends MosaicError {
  constructor() {
    super('portal-not-opened', 'The customer area could not be opened on this device.');
  }
}

/** The error a page of `kind` that could not be opened fails with. */
export function notOpened(kind: BillingPageKind): MosaicError {
  return kind === 'checkout' ? new CheckoutNotOpenedError() : new PortalNotOpenedError();
}
