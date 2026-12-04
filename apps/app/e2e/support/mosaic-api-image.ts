import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { GenericContainer } from 'testcontainers';

const run = promisify(execFile);

/** Where the end-to-end suite takes mosaic-api from: environment variables, all optional. */
export interface MosaicApiSource {
  /** An image already built (MOSAIC_API_IMAGE): used as it is, never removed. */
  image?: string;
  /** A checkout of mosaic-api (MOSAIC_API_SOURCE), built as it is, uncommitted changes included. */
  source?: string;
  /** The repository to clone when neither is given (MOSAIC_API_GIT_URL), shallow, at `ref`. */
  gitUrl: string;
  /** The branch or tag to clone (MOSAIC_API_REF). */
  ref: string;
}

/** An environment variable's value; an empty one counts as unset. */
function setting(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

export function mosaicApiSource(env: NodeJS.ProcessEnv): MosaicApiSource {
  return {
    image: setting(env.MOSAIC_API_IMAGE),
    source: setting(env.MOSAIC_API_SOURCE),
    gitUrl: setting(env.MOSAIC_API_GIT_URL) ?? 'https://git.techcraftsmen.net/artur-rios/mosaic-api.git',
    ref: setting(env.MOSAIC_API_REF) ?? 'develop',
  };
}

/**
 * The mosaic-api image the suite runs, by name: no image is published to a registry (the server is built from its
 * repository wherever it runs), so the suite builds it with the repository's own Dockerfile, as yggdrasil does.
 * Testcontainers removes the image it built once the run ends; the builder's cache stays, so the next build is
 * quick.
 */
export async function mosaicApiImage(source: MosaicApiSource): Promise<string> {
  if (source.image !== undefined) {
    return source.image;
  }
  let clone: string | undefined;
  let context = source.source;
  if (context === undefined) {
    clone = await mkdtemp(join(tmpdir(), 'mosaic-api-'));
    await run('git', ['clone', '--quiet', '--depth', '1', '--branch', source.ref, source.gitUrl, clone]);
    context = clone;
  }
  const name = `mosaic-api:e2e-${process.pid}`;
  try {
    await access(join(context, 'Dockerfile')).catch((error: unknown) => {
      const where = clone === undefined ? context : `${source.gitUrl} at ${source.ref}`;
      throw new Error(`mosaic-api from ${where} has no Dockerfile: point MOSAIC_API_SOURCE or MOSAIC_API_REF at one.`, {
        cause: error,
      });
    });
    await GenericContainer.fromDockerfile(context).build(name, { deleteOnExit: true });
  } finally {
    if (clone !== undefined) {
      await rm(clone, { recursive: true, force: true });
    }
  }
  return name;
}
