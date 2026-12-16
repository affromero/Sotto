#!/usr/bin/env sh
# Deprecated one-release no-op stub kept so older self-host updaters and
# rollback snapshots that still download or start credential-sync do not fail.
# CLI execution now runs through the Sidedoor host CLI bridge
# (`sotto-host agent-bridge`).

set -eu

sync_root="${SOTTO_SYNC_ROOT:-/credential-sync}"
mkdir -p "$sync_root"
: > "$sync_root/ready"

if [ "${SOTTO_CREDENTIAL_SYNC_ONCE:-0}" = "1" ]; then
  exit 0
fi

trap 'exit 0' INT TERM
while :; do
  sleep 3600 &
  wait "$!" || true
done
