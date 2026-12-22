// Writes the update manifest of a release (IR-17), which the Windows and Linux apps' updater reads: for each
// platform, the address of the release's installer and the installer's signature, made by the release build with
// the updater's private key and checked by the apps with the public key they were built with. The release build
// runs it with Node.js (ci/release-build.sh):
//
//   node apps/app/scripts/update-manifest.ts <version> <folder of the release files> <base address of the files>
//
// It prints the manifest, which the release attaches as latest.json.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The files the updater installs, by the platform names of Tauri's updater. */
const PLATFORMS: Record<string, (version: string) => string> = {
  'linux-x86_64': (version) => `mosaic-${version}-linux-x86_64.AppImage`,
  'windows-x86_64': (version) => `mosaic-${version}-windows-x64-setup.exe`,
};

export interface UpdateManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
}

export interface UpdateManifestOptions {
  version: string;
  folder: string;
  baseUrl: string;
  date: Date;
}

export async function updateManifest({
  version,
  folder,
  baseUrl,
  date,
}: UpdateManifestOptions): Promise<UpdateManifest> {
  const platforms: UpdateManifest['platforms'] = {};
  for (const [platform, fileFor] of Object.entries(PLATFORMS)) {
    const file = fileFor(version);
    let signature: string;
    try {
      signature = (await readFile(join(folder, `${file}.sig`), 'utf8')).trim();
    } catch (error) {
      throw new Error(`The release has no signature ${file}.sig.`, { cause: error });
    }
    platforms[platform] = { signature, url: `${baseUrl}/${file}` };
  }
  return { version, notes: `Mosaic ${version}`, pub_date: date.toISOString(), platforms };
}

if (import.meta.main) {
  const [version, folder, baseUrl] = process.argv.slice(2);
  if (version === undefined || folder === undefined || baseUrl === undefined) {
    process.stderr.write('usage: node apps/app/scripts/update-manifest.ts <version> <folder> <base address>\n');
    process.exit(2);
  }
  const manifest = await updateManifest({ version, folder, baseUrl, date: new Date() });
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
}
