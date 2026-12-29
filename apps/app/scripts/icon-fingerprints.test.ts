// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BIFROST_ICON_COMMIT, fingerprintsOf, ICON_FINGERPRINTS, ICON_SOURCES } from './icon-fingerprints';

// Mosaic's icons are drawn and rendered in Bifrost and copied here as they are: these tests refuse an icon edited or
// rendered in this repository, and the icons of before.

const REPO = join(import.meta.dirname, '..', '..', '..');
const TAURI = join(REPO, 'apps', 'app', 'src-tauri');
const ANDROID_RES = join(TAURI, 'gen', 'android', 'app', 'src', 'main', 'res');

/** The SHA-256 of every icon the app had before Bifrost's, Tauri's own logo on Android among them. */
const OLD_ICONS: readonly string[] = [
  '01d1a6a6c1234eb7fe270d097eb283d72b9c95ae5118886f1b6573aad280f1f7',
  '08e834d46112488a5cfb3630b4da7aacf63e1b4cb7454db8d7ab5b3d7bf97d18',
  '0b250fc4451dfd1e5a41128234d93225726a2984448b0b966af25677b167d8de',
  '0f11fad3b34636a8b64af744689c771e2e95d366d39036ecff422268361c5a96',
  '2425d59d27578f75ca97d31d9ae8385898badce3d6a1774bfc2f0fd191dc12c7',
  '27cf0cdbc78bec8b9a14eaedb084c541a3c191fe5db89766e831fbfd21ce955d',
  '2911ca31e987f5cc45c414510bd4296becebfdc7e30e6a934e2ec887be947faf',
  '2e8740aa5635d05c45248e9fa816ebe065cc4dd9cdac025c73f753024e65b102',
  '320e552422179b81dae014ee6cc00561bd6e7455767b28f5518b8862a8c7987c',
  '35919de468ed58e8716abdd1796f04d5daf21df32a507f93b8e04fde55a6b911',
  '36e0cb53bd232ff059ee4e2b97e5962d7584ebee2756bff6ec6749d67288f8ee',
  '3cd22d33823c75801e894a44df5e9a546c70f16100ce80eef0cb0eca29d7ddd8',
  '44e5c3dc1dfb392f65e3dbcc9b986d30f10dd95b57e306657e56281b572fa684',
  '623e925087872184665e82afc1d34df1e51047008a7b7ffeea2c69e7f35f9c76',
  '6d511d2945bc90e0e85073de65822c486038e1ab8605cfb220c54499b18b0503',
  '75322a261ba38a23a25647af0d1298f204f3b3fafd317b8122a1b9a1f38284ff',
  '760d4b8a06bf7163dd010c33ad2cac9e4a75fa0177afaba042f83e311eef0c3e',
  '78d89c1b8a8707502f3d1420e835ece72d43975180d6c9b8ccb2a78b30992a06',
  '7a9ae0632bfe5b28a1e6e9a7b38982fef62be07c95de46c26bd4f901ac6b9753',
  '7cea5099db08d42190a47e94836ba00fa16065d6613d9f8fefd03e103c89710a',
  '7e40d9efee5adb8af5d5578f373f58b1e037d4b2bb83410834643113c131f271',
  '7f0bf642bbe1e238a4539eb6ba6ece361e3293d0a94765e8220972f37a560ea5',
  '822f02dd5a167ad480d1281fd1240411baf96a343d5975abde424e6eb332472b',
  '85cc15282de25d0632e01c48a9491b55ff7a5ae04dfb8604592f3728ef14a417',
  '9fbdcbdc197d4ed4f1393008fd0e5305fbdff8e5f878ee6987c08e30ddb087ef',
  'a71e1754a3a336ad2ca4a2571eeaff57bcc7d9a4b41a651109af0916a8ae73de',
  'aaf7bd59024fb4d27394dfec0ca26d674caf226dcf07b9d5ec80dadad3153183',
  'ab9397c9827aef4b3a1f1f917fc722d54abcf26488880c8bf9c724d1e59ab905',
  'b1c42868a1777ed1cf61108b506ffc91d0a826318d8516e36cf8f76fab8c4ced',
  'b1d19b8b78d0ed6903dd35b7640afba29b4cf02f3780e0d1cd46d9ebcbc93695',
  'c57c7498812df4c9daa842b4ddd22a8c5d243f4627ee089d5bef5bc2010527b3',
  'cd25a3d5c9f7defb23a7933cc262390e04ea9fc887866f9741c0486f63c4dc46',
  'dae1ff05b101efea50e4b622fe6a3af8ba8f761162fa7c4fd864adc7cb39eeac',
  'dbb85666079c38dc27907d101ad4a5e54ddd236f81e4804410445621550cf06d',
  'e8bc5b97d160e7c0f2df064c4ff802da1acc1158a8b4106d461c6c378b023673',
  'ed423c73a6f40a4d2909f0901e60527b3a807cd59e1b5593bcaae1808b1c6321',
  'f5de74c20643c01f0898763890fb0d956fd6ed30caa8ca8ae959bf039a711189',
];

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Every file under `folder`, by its path from there. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1));
}

/** What a PNG's header says: its signature is checked, its color type 6 is RGBA. */
function pngHeader(path: string) {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bitDepth: bytes.readUInt8(24),
    colorType: bytes.readUInt8(25),
  };
}

describe('the icons', () => {
  it("given each icon, when read, then it is Bifrost's file", () => {
    // Act
    const found = Object.fromEntries(
      Object.keys(ICON_SOURCES).map((path) => {
        const bytes = existsSync(join(REPO, path)) ? readFileSync(join(REPO, path)) : Buffer.alloc(0);
        return [path, { length: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
      }),
    );

    // Assert
    expect(Object.keys(ICON_FINGERPRINTS)).toHaveLength(31);
    expect(found).toEqual(ICON_FINGERPRINTS);
    expect(BIFROST_ICON_COMMIT).toMatch(/^[0-9a-f]{40}$/u);
  });

  it('given the old icons, when the new ones are read, then none is an old file', () => {
    // Act
    const old = Object.keys(ICON_SOURCES).filter((path) =>
      OLD_ICONS.includes(
        createHash('sha256')
          .update(readFileSync(join(REPO, path)))
          .digest('hex'),
      ),
    );

    // Assert
    expect(old).toEqual([]);
  });

  it('given the unused copies, when looked for, then they are gone', () => {
    // Act
    const left = ['icons/android', 'icons-source'].filter((folder) => existsSync(join(TAURI, folder)));

    // Assert
    expect(left).toEqual([]);
  });
});

describe("Android's launcher icon", () => {
  it("given the Android project, when its launcher resources are listed, then the template's are gone", () => {
    // Act
    const launcher = filesUnder(ANDROID_RES).filter((path) => path.includes('ic_launcher'));

    // Assert
    expect(launcher.filter((path) => path.endsWith('ic_launcher_round.png') || path.startsWith('drawable'))).toEqual(
      [],
    );
    expect(launcher.map((path) => join('apps/app/src-tauri/gen/android/app/src/main/res', path)).sort()).toEqual(
      Object.keys(ICON_SOURCES)
        .filter((path) => path.includes('/res/'))
        .sort(),
    );
  });

  it('given the adaptive icon, when read, then each layer it names exists', () => {
    // Act
    const adaptive = readFileSync(join(ANDROID_RES, 'mipmap-anydpi-v26', 'ic_launcher.xml'), 'utf8');

    // Assert
    const layers = [...adaptive.matchAll(/<(\w+) android:drawable="([^"]+)"/gu)].map(([, layer, name]) => [
      layer,
      name,
    ]);
    expect(layers).toEqual([
      ['background', '@color/ic_launcher_background'],
      ['foreground', '@mipmap/ic_launcher_foreground'],
      ['monochrome', '@mipmap/ic_launcher_monochrome'],
    ]);
    expect(readFileSync(join(ANDROID_RES, 'values', 'ic_launcher_background.xml'), 'utf8')).toContain(
      '<color name="ic_launcher_background">',
    );
    for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      const folder = readdirSync(join(ANDROID_RES, `mipmap-${density}`)).sort();
      expect(folder).toEqual(['ic_launcher.png', 'ic_launcher_foreground.png', 'ic_launcher_monochrome.png']);
    }
  });
});

describe("the desktop's icons", () => {
  it("given tauri's configuration, when its icons are read, then each names a file that exists, and there is no other", () => {
    // Act
    const configuration = JSON.parse(readFileSync(join(TAURI, 'tauri.conf.json'), 'utf8')) as {
      identifier: string;
      bundle: { icon: string[] };
    };

    // Assert
    expect(configuration.bundle.icon).toHaveLength(5);
    expect(configuration.bundle.icon.filter((icon) => !existsSync(join(TAURI, icon)))).toEqual([]);
    // What else a generator of icons writes, nothing reads.
    expect(filesUnder(join(TAURI, 'icons')).sort()).toEqual(
      configuration.bundle.icon.map((icon) => icon.replace(/^icons\//u, '')).sort(),
    );
    expect(configuration.identifier).toBe('com.arturrios.mosaic');
  });

  it('given the icon for Windows, when its header is read, then it holds eight images', () => {
    // Act
    const bytes = readFileSync(join(TAURI, 'icons', 'icon.ico'));

    // Assert
    expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt16LE(4)]).toEqual([0, 1, 8]);
  });

  it.each([
    ['32x32.png', 32],
    ['128x128.png', 128],
    ['128x128@2x.png', 256],
    ['icon.png', 512],
  ])('given %s, when its header is read, then it is 8-bit RGBA at %i px', (name, size) => {
    // Act
    const header = pngHeader(join(TAURI, 'icons', name));

    // Assert
    expect(header).toEqual({ width: size, height: size, bitDepth: 8, colorType: 6 });
  });
});

describe('fingerprintsOf', () => {
  it('given a folder of files, when fingerprinted, then each has its length and hash', () => {
    // Arrange
    const folder = mkdtempSync(join(tmpdir(), 'mosaic-icons-'));
    folders.push(folder);
    mkdirSync(join(folder, 'web'));
    writeFileSync(join(folder, 'web', 'a.svg'), 'abc');
    writeFileSync(join(folder, 'empty.png'), '');

    // Act
    const fingerprints = fingerprintsOf(folder, { 'public/a.svg': 'web/a.svg', 'public/empty.png': 'empty.png' });

    // Assert
    expect(fingerprints).toEqual({
      'public/a.svg': { length: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      'public/empty.png': { length: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
    });
  });
});
