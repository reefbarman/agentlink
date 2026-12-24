#!/usr/bin/env bash
# Install Ubuntu packages on a CI runner: scripts/ci-apt-install.sh <package>...
#
# GitHub's images also list third-party package sources (packages.microsoft.com
# and others). When one of those is briefly broken, `apt-get update` fails even
# though everything we need comes from Ubuntu. So a failed update is only a
# warning, and the install decides, with a few retries for the network.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <package>..." >&2
  exit 2
fi

for attempt in 1 2 3; do
  sudo apt-get update -qq -o Acquire::Retries=3 ||
    echo "warning: apt-get update reported errors (attempt $attempt)" >&2
  if sudo apt-get install -y -qq -o Acquire::Retries=3 \
    --no-install-recommends "$@" >/dev/null; then
    exit 0
  fi
  echo "warning: installing $* failed (attempt $attempt)" >&2
  sleep $((attempt * 10))
done
echo "error: could not install $*" >&2
exit 1
