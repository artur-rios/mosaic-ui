// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { updateManifest } from './update-manifest';

const folders: string[] = [];

async function releaseFiles(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-release-'));
  folders.push(folder);
  await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(folder, name), content)));
  return folder;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

const BASE = 'https://github.com/artur-rios/mosaic-ui/releases/download/v1.2.0';

describe('updateManifest', () => {
  it('given the signed Linux and Windows apps, when made, then names each with its signature and address', async () => {
    // Arrange
    const folder = await releaseFiles({
      'mosaic-1.2.0-linux-x86_64.AppImage': 'app',
      'mosaic-1.2.0-linux-x86_64.AppImage.sig': 'c2lnbmF0dXJlLWxpbnV4\n',
      'mosaic-1.2.0-windows-x64-setup.exe': 'exe',
      'mosaic-1.2.0-windows-x64-setup.exe.sig': 'c2lnbmF0dXJlLXdpbmRvd3M=',
      'mosaic-1.2.0-android.apk': 'apk',
    });

    // Act
    const manifest = await updateManifest({
      version: '1.2.0',
      folder,
      baseUrl: BASE,
      date: new Date('2026-12-03T10:00:00Z'),
    });

    // Assert
    expect(manifest).toEqual({
      version: '1.2.0',
      notes: 'Mosaic 1.2.0',
      pub_date: '2026-12-03T10:00:00.000Z',
      platforms: {
        'linux-x86_64': {
          signature: 'c2lnbmF0dXJlLWxpbnV4',
          url: `${BASE}/mosaic-1.2.0-linux-x86_64.AppImage`,
        },
        'windows-x86_64': {
          signature: 'c2lnbmF0dXJlLXdpbmRvd3M=',
          url: `${BASE}/mosaic-1.2.0-windows-x64-setup.exe`,
        },
      },
    });
  });

  it('given a platform whose signature is missing, when made, then fails naming the file', async () => {
    // Arrange
    const folder = await releaseFiles({
      'mosaic-1.2.0-linux-x86_64.AppImage': 'app',
      'mosaic-1.2.0-linux-x86_64.AppImage.sig': 'sig',
      'mosaic-1.2.0-windows-x64-setup.exe': 'exe',
    });

    // Act
    const act = updateManifest({ version: '1.2.0', folder, baseUrl: BASE, date: new Date() });

    // Assert
    await expect(act).rejects.toThrow('mosaic-1.2.0-windows-x64-setup.exe.sig');
  });
});
