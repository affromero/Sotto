#!/usr/bin/env bash
set -euo pipefail

image="${1:?Usage: runtime-user.sh IMAGE [1000|1001]}"
owner="${2:-1001}"
case "$owner" in 1000|1001) ;; *) echo 'Expected UID 1000 or 1001' >&2; exit 1 ;; esac
directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
docker run --rm -i --network none --entrypoint node \
  -e EXPECTED_UID="$owner" "$image" < "$directory/runtime-user.cjs"
