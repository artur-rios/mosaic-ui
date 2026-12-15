import type { SubscriptionView } from '@mosaic/core';
import { Link } from 'react-router';

import { PLANS_PATH, SETTINGS_PATH, UPLOAD_AGAIN_PATH } from '../screens/paths';
import type { BillingState } from '../stores/billing-store';

/** A date the server sent, as the User reads it on this device; null when there is none, or it is not one. */
export function shownDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** What the account's subscription ending left (UC-76): nothing, the vault kept until a date, or the vault deleted. */
export type EndedState =
  | { kind: 'none' }
  | { kind: 'ended'; deletesOn: string | null }
  | { kind: 'deleted'; deletedOn: string | null; live: boolean };

/** What the billing store says the subscription's end left, on a server that takes payments. */
export function endedStateOf(
  billing: Pick<BillingState, 'status' | 'live' | 'vaultDeletesAt' | 'vaultDeletedAt'>,
  deletedHere = false,
): EndedState {
  const { status, live, vaultDeletesAt, vaultDeletedAt } = billing;
  if (vaultDeletedAt !== null || deletedHere) {
    return { kind: 'deleted', deletedOn: shownDate(vaultDeletedAt), live };
  }
  if (status.state !== 'loaded' || !status.paymentsEnabled || live) {
    return { kind: 'none' };
  }
  const subscription: SubscriptionView | null = status.subscription;
  if (vaultDeletesAt === null && subscription?.status !== 'Ended') {
    return { kind: 'none' };
  }
  return { kind: 'ended', deletesOn: shownDate(vaultDeletesAt) };
}

/**
 * The subscription ended (UC-76 step 2): syncing stopped, the data stays on this device, and the server deletes its copy
 * on the date shown, unless the User subscribes again (UC-72) or moves the vault (UC-55). Once deleted (step 3), the
 * vault is uploaded again from this device, after subscribing again.
 */
export function SubscriptionEnded({ ended, onPlans = false }: { ended: EndedState; onPlans?: boolean }) {
  if (ended.kind === 'none') {
    return null;
  }
  const subscribe = onPlans ? null : <Link to={PLANS_PATH}>Subscribe again</Link>;
  if (ended.kind === 'ended') {
    return (
      <div className="subscription-ended" role="status">
        <p>
          Your subscription ended, so syncing stopped. Your data stays on this device.{' '}
          {ended.deletesOn === null
            ? 'The server deletes its copy of the vault 30 days after the end.'
            : `The server deletes its copy of the vault on ${ended.deletesOn}.`}{' '}
          Subscribe again to sync, or move the vault elsewhere before then.
        </p>
        <p>
          {subscribe}
          {subscribe === null ? null : ' '}
          <Link to={SETTINGS_PATH}>Move the vault</Link>
        </p>
      </div>
    );
  }
  return (
    <div className="subscription-ended" role="status">
      <p>
        {ended.deletedOn === null
          ? 'The server deleted its copy of the vault after the subscription ended.'
          : `The server deleted its copy of the vault on ${ended.deletedOn}, after the subscription ended.`}{' '}
        Your data stays on this device.{' '}
        {ended.live
          ? 'Upload the vault again from a full device that holds it to sync it.'
          : 'Subscribe again, then upload the vault again from a full device that holds it to sync it.'}
      </p>
      <p>
        {ended.live ? null : subscribe}
        {ended.live || subscribe === null ? null : ' '}
        <Link to={UPLOAD_AGAIN_PATH}>Upload the vault again</Link>
      </p>
    </div>
  );
}
