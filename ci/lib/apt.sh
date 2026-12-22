# shellcheck shell=sh
# Sourced by the checks that build the Tauri shell: `apt_install <package>...` installs what the image lacks of
# them, as root in CI's Debian images. On your own machine it only names what is missing (it never asks for sudo).
apt_install() {
  missing=""
  for package in "$@"; do
    dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed' || missing="$missing $package"
  done
  [ -z "$missing" ] && return 0
  if [ "$(id -u)" -ne 0 ]; then
    echo "$0: install these packages first:$missing" >&2
    exit 1
  fi
  apt-get update -qq
  # shellcheck disable=SC2086 # one word per package
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $missing >/dev/null
}

# shellcheck disable=SC2034 # used by the scripts that source this
# What Tauri needs on Linux to build its shell: WebKitGTK and its development files, and the AppImage's tools.
TAURI_LINUX_PACKAGES="libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev \
patchelf file xdg-utils"
