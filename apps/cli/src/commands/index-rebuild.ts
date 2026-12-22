import type { Services } from '../services';
import { requireVault } from './note';
import { openSync } from './sync';
import { rebuildIndex, type IndexRebuiltReport } from './vault-scan';

type Warn = (code: string, message: string) => void;

/**
 * `mosaic index rebuild` (UC-17 AF-01, FR-NO-19): the vault folder's files read again, each matched to its item by path,
 * then by its bytes, what changed taken in, and the note index (links, tags, search) built again. An agent device keeps
 * no notes: it is refused.
 */
export async function indexRebuild(services: Services, warn: Warn): Promise<IndexRebuiltReport> {
  const opened = await openSync(services, warn, 'sync notes');
  try {
    await requireVault(opened.storage, 'rebuild the notes index');
    return await rebuildIndex(opened, warn);
  } finally {
    opened.close();
  }
}
