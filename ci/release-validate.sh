#!/bin/sh
# The release's validation (`release.validate` in yggdrasil.yml), on the release agent before anything is
# published: the release has every file IR-17 names (the APK without -unsigned: the build refuses a release without
# its keystore), and the update manifest is this release's, naming each installer of the set with the signature
# beside it. RELEASE_FILES is the set, release.build's files at their paths in the checkout (so dist/ under its
# build/ folder); RELEASE_VERSION the version.
set -eu

: "${RELEASE_FILES:?the pipeline sets RELEASE_FILES}"
: "${RELEASE_VERSION:?the pipeline sets RELEASE_VERSION}"
files=$RELEASE_FILES/build/dist
version=$RELEASE_VERSION

fail() {
  echo "ci/release-validate.sh: $*" >&2
  exit 1
}

for file in "mosaic-$version-linux-x86_64.AppImage" "mosaic-$version-linux-x86_64.AppImage.sig" \
  "mosaic-$version-amd64.deb" "mosaic-$version-windows-x64-setup.exe" "mosaic-$version-windows-x64-setup.exe.sig" \
  "mosaic-$version-android.apk" "mosaic-cli-$version-linux-x64.tar.gz" "mosaic-cli-$version-windows-x64.zip" \
  latest.json; do
  [ -s "$files/$file" ] || fail "the release has no $file"
done

node --input-type=module - "$files" "$version" <<'JS' || fail "the update manifest is not this release's"
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, version] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(folder, 'latest.json'), 'utf8'));
const installers = {
  'linux-x86_64': `mosaic-${version}-linux-x86_64.AppImage`,
  'windows-x86_64': `mosaic-${version}-windows-x64-setup.exe`,
};
if (manifest.version !== version) throw new Error(`the manifest is for ${manifest.version}`);
for (const [platform, file] of Object.entries(installers)) {
  const entry = manifest.platforms?.[platform];
  const signature = readFileSync(join(folder, `${file}.sig`), 'utf8').trim();
  if (entry?.signature !== signature) throw new Error(`${platform}: not the signature of ${file}`);
  if (!entry.url.endsWith(`/v${version}/${file}`)) throw new Error(`${platform}: ${entry.url} is not ${file}`);
}
JS
echo "ci/release-validate.sh: release $version has every file, and its update manifest names them"
