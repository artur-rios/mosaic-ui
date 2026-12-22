// Builds the `mosaic` single executable applications (IR-25) from the CLI's bundle, dist/mosaic.cjs:
//
//   dist/linux-x64/mosaic        with keyring.linux-x64-gnu.node beside it
//   dist/win-x64/mosaic.exe      with keyring.win32-x64-msvc.node beside it
//
// Node.js's own flow (`node --build-sea`) injects the bundle into a copy of a Node.js binary of the same version as
// the one running this script: this one for Linux, and for Windows the official node.exe of that version, fetched
// from nodejs.org and checked against the checksum pinned below and against nodejs.org's published SHASUMS256.txt.
// The keychain's add-on (@napi-rs/keyring) cannot go inside an executable, so each platform's `.node` file ships
// beside it: taken from the package that package-lock.json pins, checked against the lockfile's integrity hash.
// What `mosaic drawing export` draws with (UC-27) goes inside each executable as its assets: Excalidraw's fonts, their
// TrueType copies and resvg's WebAssembly module, which the bundle's build writes under dist/drawing-assets with a list
// of them, dist/drawing-assets.json (scripts/drawing-bundle.ts).
//
// Run on Linux x64 (the `cli` check's image), with the Node.js version pinned here: `npm run build:cli`.
// Downloads are kept in apps/cli/.cache (ignored by git) and checked again each time they are used.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// The Node.js release the executables are made from: the `cli` check's image's (yggdrasil.yml). When Renovate
// moves the image to another release, this fails until NODE_VERSION and the checksum of that release's
// win-x64/node.exe (its SHASUMS256.txt) are copied here by hand.
const NODE_VERSION = '26.14.0';
const WINDOWS_NODE_SHA256 = '14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623';

const cliDir = join(import.meta.dirname, '..');
const rootDir = join(cliDir, '..', '..');
const distDir = join(cliDir, 'dist');
const cacheDir = join(cliDir, '.cache');
const bundle = join(distDir, 'mosaic.cjs');

interface Target {
  name: string;
  executable: string;
  addonPackage: string;
  addonFile: string;
}

const TARGETS: Target[] = [
  {
    name: 'linux-x64',
    executable: 'mosaic',
    addonPackage: '@napi-rs/keyring-linux-x64-gnu',
    addonFile: 'keyring.linux-x64-gnu.node',
  },
  {
    name: 'win-x64',
    executable: 'mosaic.exe',
    addonPackage: '@napi-rs/keyring-win32-x64-msvc',
    addonFile: 'keyring.win32-x64-msvc.node',
  },
];

function fail(message: string): never {
  console.error(`build-sea: ${message}`);
  process.exit(1);
}

function hash(algorithm: 'sha256' | 'sha512', bytes: Uint8Array, encoding: 'hex' | 'base64'): string {
  return createHash(algorithm).update(bytes).digest(encoding);
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok) {
    fail(`${url} answered ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function readIfPresent(path: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(path));
  } catch {
    return null;
  }
}

/** The official node.exe of NODE_VERSION, checked against the pin and nodejs.org's published checksums. */
async function windowsNode(): Promise<string> {
  const path = join(cacheDir, `node-v${NODE_VERSION}-win-x64.exe`);
  const cached = await readIfPresent(path);
  if (cached !== null && hash('sha256', cached, 'hex') === WINDOWS_NODE_SHA256) {
    return path;
  }
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const sums = new TextDecoder().decode(await download(`${base}/SHASUMS256.txt`));
  const published = /^([0-9a-f]{64}) {2}win-x64\/node\.exe$/mu.exec(sums)?.[1];
  if (published !== WINDOWS_NODE_SHA256) {
    fail(`nodejs.org publishes ${published ?? 'no checksum'} for win-x64/node.exe, not the pinned one`);
  }
  console.log(`build-sea: downloading ${base}/win-x64/node.exe`);
  const executable = await download(`${base}/win-x64/node.exe`);
  if (hash('sha256', executable, 'hex') !== WINDOWS_NODE_SHA256) {
    fail('the downloaded node.exe does not match its checksum');
  }
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path, executable);
  return path;
}

/** The add-on of a platform, from the package and integrity package-lock.json pins. */
async function addon(target: Target): Promise<string> {
  const lock = JSON.parse(await readFile(join(rootDir, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version: string; resolved: string; integrity: string } | undefined>;
  };
  const entry = lock.packages[`node_modules/${target.addonPackage}`];
  if (entry === undefined) {
    fail(`package-lock.json does not pin ${target.addonPackage}`);
  }
  const [algorithm, expected] = entry.integrity.split('-', 2);
  if (algorithm !== 'sha512' || expected === undefined) {
    fail(`${target.addonPackage}'s integrity is not a sha512 hash`);
  }
  const archive = join(cacheDir, `${target.addonPackage.replace('/', '+')}-${entry.version}.tgz`);
  let bytes = await readIfPresent(archive);
  if (bytes === null || hash('sha512', bytes, 'base64') !== expected) {
    bytes = await download(entry.resolved);
    if (hash('sha512', bytes, 'base64') !== expected) {
      fail(`${entry.resolved} does not match package-lock.json's integrity`);
    }
    await mkdir(cacheDir, { recursive: true });
    await writeFile(archive, bytes);
  }
  const unpacked = await mkdtemp(join(cacheDir, 'addon-'));
  execFileSync('tar', ['-xzf', archive, '-C', unpacked, `package/${target.addonFile}`]);
  return join(unpacked, 'package', target.addonFile);
}

async function build(target: Target, baseExecutable: string, assets: Record<string, string>): Promise<void> {
  const outDir = join(distDir, target.name);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const output = join(outDir, target.executable);
  const config = join(distDir, `sea-config.${target.name}.json`);
  await writeFile(
    config,
    JSON.stringify({
      main: bundle,
      mainFormat: 'commonjs',
      output,
      executable: baseExecutable,
      disableExperimentalSEAWarning: true,
      assets,
      // Neither can be made for another platform than the one building, and Linux's alone would differ.
      useCodeCache: false,
      useSnapshot: false,
    }),
  );
  try {
    execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
  } finally {
    await rm(config, { force: true });
  }
  const addonPath = await addon(target);
  await copyFile(addonPath, join(outDir, target.addonFile));
  await rm(join(addonPath, '..', '..'), { recursive: true, force: true });
  if (target.executable === 'mosaic') {
    await chmod(output, 0o755);
  }
  console.log(`build-sea: ${output}`);
}

if (process.version !== `v${NODE_VERSION}`) {
  fail(`run with Node.js ${NODE_VERSION} (the executables' release), not ${process.version}`);
}
if (process.platform !== 'linux' || process.arch !== 'x64') {
  fail('run on Linux x64: the Linux executable is made from the running Node.js');
}
if ((await readIfPresent(bundle)) === null) {
  fail(`${bundle} is missing: run the bundle first (npm run build:cli does both)`);
}

// The drawing assets by the key the executable reads them with, each file's path made full.
const listed = await readIfPresent(join(distDir, 'drawing-assets.json'));
if (listed === null) {
  fail('dist/drawing-assets.json is missing: run the bundle first (npm run build:cli does both)');
}
const assets = Object.fromEntries(
  Object.entries(JSON.parse(new TextDecoder().decode(listed)) as Record<string, string>).map(([key, file]) => [
    key,
    join(distDir, ...file.split('/')),
  ]),
);
for (const target of TARGETS) {
  await build(target, target.name === 'win-x64' ? await windowsNode() : process.execPath, assets);
}
