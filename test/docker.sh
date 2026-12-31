#!/bin/sh
# Installs the packed package in clean containers without network, then runs the tests against it.
# Usage: test/docker.sh [image...]
set -eu
cd "$(dirname "$0")/.."
[ $# -gt 0 ] || set -- node:18.12-slim node:20-alpine node:22-slim node:24-slim

tarball=$(npm pack --silent --ignore-scripts)
trap 'rm -f "$tarball"' EXIT

for image in "$@"; do
  echo "== $image"
  docker run --rm -i --network none -v "$PWD:/repo:ro" -e "TARBALL=$tarball" "$image" sh -eu <<'IN_CONTAINER'
    npm install --global --offline --no-audit --no-fund --loglevel=error "/repo/$TARBALL"
    installed=$(npm root --global)/reclaimspace

    mkdir -p /tmp/project/node_modules/x /tmp/project/src
    cd /tmp/project
    echo '{}' > package.json
    echo 1 > node_modules/x/index.js
    reclaimspace --dry
    [ -d node_modules ]
    reclaimspace --yes
    if [ -d node_modules ] || [ ! -d src ]; then echo "wrong folders left"; exit 1; fi

    mkdir /tmp/api && cd /tmp/api
    mkdir node_modules && ln -s "$installed" node_modules/reclaimspace
    node --input-type=module -e 'import { run, scan, remove } from "reclaimspace"; if (!run || !scan || !remove) process.exit(1)'

    cp -r /repo/test "$installed/"
    cd "$installed"
    node --test test/cli.test.js test/ignore.test.js test/scan.test.js > /tmp/log 2>&1 || { cat /tmp/log; exit 1; }
    node --version && grep -E '(pass|fail|skipped) [0-9]' /tmp/log
IN_CONTAINER
done
