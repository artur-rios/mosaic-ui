// Mosaic's icons, which are not made here: they are drawn and rendered in Bifrost, the design system
// (logos/mosaic/), and copied as they are from the folder it renders them to (logos/mosaic/dist/). This says which
// file goes where and pins each copy by its length and SHA-256, so that a test refuses an icon changed by hand, by an
// image tool or by a build. To take new ones, copy them by ICON_SOURCES, then print the table with Node.js and paste
// it below with Bifrost's commit:
//
//   node apps/app/scripts/icon-fingerprints.ts <Bifrost's logos/mosaic/dist>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Fingerprint {
  length: number;
  sha256: string;
}

const PUBLIC = 'apps/app/public';
const TAURI = 'apps/app/src-tauri/icons';
const ANDROID = 'apps/app/src-tauri/gen/android/app/src/main/res';

const WEB_FILES = [
  'favicon.svg',
  'favicon.png',
  'favicon-16.png',
  'favicon-48.png',
  'apple-touch-icon.png',
  'icons/Icon-192.png',
  'icons/Icon-512.png',
  'icons/Icon-maskable-192.png',
  'icons/Icon-maskable-512.png',
];

/** The five files `tauri.conf.json` names. */
const TAURI_FILES = ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico'];

const ANDROID_FILES = [
  ...['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].flatMap((density) =>
    ['ic_launcher.png', 'ic_launcher_foreground.png', 'ic_launcher_monochrome.png'].map(
      (file) => `mipmap-${density}/${file}`,
    ),
  ),
  'mipmap-anydpi-v26/ic_launcher.xml',
  'values/ic_launcher_background.xml',
];

/** Each icon's path from the repository's root, and the file it is a copy of, from Bifrost's `logos/mosaic/dist/`. */
export const ICON_SOURCES: Readonly<Record<string, string>> = Object.fromEntries([
  ...WEB_FILES.map((file) => [`${PUBLIC}/${file}`, `web/${file}`] as const),
  ...TAURI_FILES.map((file) => [`${TAURI}/${file}`, `tauri/${file}`] as const),
  ...ANDROID_FILES.map((file) => [`${ANDROID}/${file}`, `android/res/${file}`] as const),
]);

/** Bifrost's commit the icons were copied from. */
export const BIFROST_ICON_COMMIT = 'fa9dadb59fa13f417ccbdcd5b18a8870579b8e3f';

/** What each icon must be, by its path from the repository's root. */
export const ICON_FINGERPRINTS: Readonly<Record<string, Fingerprint>> = {
  'apps/app/public/favicon.svg': {
    length: 954,
    sha256: 'a88f8ddf17e2d71373924083cd41a5908d218662532a437b81a4b1348b73394e',
  },
  'apps/app/public/favicon.png': {
    length: 766,
    sha256: '4edeffddbed97299d5761aa791bc2ef167d39ee5bf38998b5721e563390e270f',
  },
  'apps/app/public/favicon-16.png': {
    length: 429,
    sha256: '6c4680b7f042d8e6a16f813300fa3bda8f428c08f08f17aaff3444200515d911',
  },
  'apps/app/public/favicon-48.png': {
    length: 1040,
    sha256: '4133740ae5d1859b4385fe3ab30cdfb55e9dec7fb55467cb390b8f1e32d52063',
  },
  'apps/app/public/apple-touch-icon.png': {
    length: 2347,
    sha256: '0fa418067df4d3697ed8de33f6516eb5154b788027a2c3da537d778aacabbfaf',
  },
  'apps/app/public/icons/Icon-192.png': {
    length: 3994,
    sha256: '671030a8adde5505114a18b36d4c916f9b4f629428fb4287380db40ca1afc203',
  },
  'apps/app/public/icons/Icon-512.png': {
    length: 11189,
    sha256: '61e7f23a2612cdff1461acd3929ebacee0ee8875f16c330fbf7e49f07f963aed',
  },
  'apps/app/public/icons/Icon-maskable-192.png': {
    length: 2149,
    sha256: '18422a1f3b3e6bf03d9c9ee7d5f70fb86758bc528656a9f9a181b5a0e34c931f',
  },
  'apps/app/public/icons/Icon-maskable-512.png': {
    length: 6572,
    sha256: '91908ed3e2c475022c138fc9fa9f95084225abd5f362c5e77a835bfe36a6a406',
  },
  'apps/app/src-tauri/icons/32x32.png': {
    length: 766,
    sha256: '4edeffddbed97299d5761aa791bc2ef167d39ee5bf38998b5721e563390e270f',
  },
  'apps/app/src-tauri/icons/128x128.png': {
    length: 2696,
    sha256: '4281ec05654e071d4fa497eae3b80fa185aa4b44f2472015b9df6bf4259b3813',
  },
  'apps/app/src-tauri/icons/128x128@2x.png': {
    length: 5413,
    sha256: 'cfed2fdbbff6bc1fdac1251310285e5290e3050482760d12453597e98fc7526e',
  },
  'apps/app/src-tauri/icons/icon.png': {
    length: 11189,
    sha256: '61e7f23a2612cdff1461acd3929ebacee0ee8875f16c330fbf7e49f07f963aed',
  },
  'apps/app/src-tauri/icons/icon.ico': {
    length: 48435,
    sha256: 'c6a9372e7b9ff3faaf123595b764eeee5802f708ca93aab88f551735c5b106c0',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-mdpi/ic_launcher.png': {
    length: 1040,
    sha256: '4133740ae5d1859b4385fe3ab30cdfb55e9dec7fb55467cb390b8f1e32d52063',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-mdpi/ic_launcher_foreground.png': {
    length: 1149,
    sha256: '04a1d224bebbeaf0c177492fad63f30c7fc324cb21425131f21f2ac76294faa7',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-mdpi/ic_launcher_monochrome.png': {
    length: 1148,
    sha256: 'ce8a986f40937066ac03f56a0baf1a020ccf642674357b365789ee73ac8da1ac',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-hdpi/ic_launcher.png': {
    length: 1577,
    sha256: 'bcb368f49d1807e195352e2f7f82d27c479173cd677d5b4d802b099c0dc711f6',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-hdpi/ic_launcher_foreground.png': {
    length: 1726,
    sha256: 'a5f6675d8e0f19a09a357281b1776d3ff9512b5ba2c12f0e4c4d0278144f8cc6',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-hdpi/ic_launcher_monochrome.png': {
    length: 1715,
    sha256: '61f10228f69592e30ac58ce70f82ffe485749f74dd69b3a59734ef845a6acbb4',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png': {
    length: 1948,
    sha256: 'e211b66b185853655c509c99e701b898bfec11310a51b98e10ecc7cb749e6cac',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.png': {
    length: 2167,
    sha256: '547234e36dde58778d8a35282275c5fa10972ebe4e789374c874d84be3970b07',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xhdpi/ic_launcher_monochrome.png': {
    length: 2129,
    sha256: 'e1e7db7de06f5a2cd57929bcc8514cedc4530faaecc3a427519666e070465fdf',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png': {
    length: 2876,
    sha256: 'd582d3823b1541f0b55fc2bd5343fc9a244ba8d217aff4e8134b24e6132c61d1',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.png': {
    length: 3346,
    sha256: '9c53fef869eb1ddf1adc94cd46250b4e1f6402f590b9cd4c16b755f0bed94399',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_monochrome.png': {
    length: 3350,
    sha256: 'f272f8b0741d1dc7155654d2221da899af2e1cb220d7956fc07a76e1a38d965c',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png': {
    length: 3994,
    sha256: '671030a8adde5505114a18b36d4c916f9b4f629428fb4287380db40ca1afc203',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png': {
    length: 4838,
    sha256: 'fa45e7c1d59ae7e6bf9050914c9334d1a4717cf297bb5355f4f118149b575466',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_monochrome.png': {
    length: 5224,
    sha256: '547eeb2e79d7a5c1ee94d53208842c7c6025f5bc5fd85255ad0b813a0bf0a0e5',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml': {
    length: 334,
    sha256: 'cee3ff6c73e61072d4f99f71d5311df6de2540630951b0f9fbd4fc4bb010f62f',
  },
  'apps/app/src-tauri/gen/android/app/src/main/res/values/ic_launcher_background.xml': {
    length: 121,
    sha256: 'bdc156c64b290182553e5a506bacce00962633865d6902fde9ddd4491e22bc43',
  },
};

/** The length and hash of each of `sources`' files in the folder `dist`, by the path it is copied to. */
export function fingerprintsOf(dist: string, sources: Readonly<Record<string, string>>): Record<string, Fingerprint> {
  return Object.fromEntries(
    Object.entries(sources).map(([path, source]) => {
      const bytes = readFileSync(join(dist, source));
      return [path, { length: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
    }),
  );
}

if (import.meta.main) {
  const [dist] = process.argv.slice(2);
  if (dist === undefined) {
    process.stderr.write("usage: node apps/app/scripts/icon-fingerprints.ts <Bifrost's logos/mosaic/dist>\n");
    process.exit(2);
  }
  const rows = Object.entries(fingerprintsOf(dist, ICON_SOURCES)).map(
    ([path, { length, sha256 }]) => `  '${path}': {\n    length: ${String(length)},\n    sha256: '${sha256}',\n  },\n`,
  );
  process.stdout.write(rows.join(''));
}
