import { VAULT_MOVE_KINDS, type VaultMove, type VaultMoveKind } from '../remote';

// A vault's move as a Mosaic server answers it (UC-55): `{ moved: { kind, address, movedAt, deviceId, deviceName } }`
// in the `data` of `GET`/`PUT /api/vault/move`, of a 409 to another move, and of the 410 every sync and write answers
// once the vault was moved.

/** The move `data.moved` holds; TypeError when it holds none, or not one the contract says. */
export function parseVaultMove(data: unknown): VaultMove {
  const moved = (data as { moved?: unknown } | null)?.moved as Record<string, unknown> | null | undefined;
  if (typeof moved !== 'object' || moved === null) {
    throw new TypeError('The answer has no move.');
  }
  const { kind, address, movedAt, deviceId, deviceName } = moved;
  if (!VAULT_MOVE_KINDS.includes(kind as VaultMoveKind)) {
    throw new TypeError("The move's kind is not one there is.");
  }
  if (address !== null && address !== undefined && typeof address !== 'string') {
    throw new TypeError("The move's address is not text.");
  }
  if (kind === 'Server' && (typeof address !== 'string' || !/^https?:\/\//i.test(address))) {
    throw new TypeError('A move to a server names no address.');
  }
  const at = typeof movedAt === 'string' ? new Date(movedAt) : new Date(Number.NaN);
  if (Number.isNaN(at.getTime()) || typeof deviceId !== 'string' || typeof deviceName !== 'string') {
    throw new TypeError('The move does not say when, or by which device.');
  }
  return {
    kind: kind as VaultMoveKind,
    address: typeof address === 'string' ? address : null,
    movedAt: at,
    deviceId,
    deviceName,
  };
}

/** The move a 410's JSON `text` answers; null when it is another refusal, such as an item deleted permanently. */
export function movedIn(status: number, text: string): VaultMove | null {
  if (status !== 410) {
    return null;
  }
  try {
    return parseVaultMove((JSON.parse(text) as { data?: unknown } | null)?.data);
  } catch {
    return null;
  }
}
