/**
 * The journeys' inbox: the last password-reset link the fake Heimdall "mailed" to an address
 * (support/fake-heimdall.mjs), read from it at the address the global setup published.
 */
export async function lastResetLink(email: string): Promise<string> {
  const heimdall = process.env.MOSAIC_E2E_HEIMDALL_URL ?? '';
  const response = await fetch(`${heimdall}/mailbox?email=${encodeURIComponent(email)}`);
  if (!response.ok) {
    throw new Error(`No reset link was mailed to ${email}.`);
  }
  const { link } = (await response.json()) as { link: string };
  return link;
}

/** Whether any reset link was mailed to an address. */
export async function hasResetLink(email: string): Promise<boolean> {
  const heimdall = process.env.MOSAIC_E2E_HEIMDALL_URL ?? '';
  return (await fetch(`${heimdall}/mailbox?email=${encodeURIComponent(email)}`)).ok;
}
