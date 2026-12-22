#!/bin/sh
# The optional `drives` check (IR-16): the drive remotes against real test accounts, on release branches only, and
# never blocking. yggdrasil runs every check on every build and has no branch filter, so the check decides itself:
# it runs only when the commit is the tip of a release/* branch (the pipeline's checkout fetches every branch), and
# otherwise passes, saying it skipped. It runs the same way on your machine.
#
# No drive suite exists yet: they come with the Dropbox, OneDrive and Google Drive remotes, whose test accounts
# will be Jenkins credentials of this check. Until then, on a release branch it says there is nothing to run.
set -eu

cd "$(dirname "$0")/.."
. ci/lib/apt.sh

apt_install git ca-certificates

# The checkout's owner may differ from the container's user: git is told this checkout is the one to read.
branches=$(git -c safe.directory="$PWD" for-each-ref --points-at HEAD --format='%(refname:lstrip=-2)' \
  'refs/heads/release/' 'refs/remotes/origin/release/' | sort -u)
if [ -z "$branches" ]; then
  echo "ci/drives.sh: not the tip of a release/* branch: the drive suites run on release branches only; skipped"
  exit 0
fi
echo "ci/drives.sh: $(echo "$branches" | tr '\n' ' ')is a release branch, but no drive suite exists yet: nothing to run"
