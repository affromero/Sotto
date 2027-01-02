#!/usr/bin/env sh
# Deprecated one-release no-op stub kept so older self-host updaters and
# rollback snapshots that still download or start credential-sync do not fail.
# CLI execution now runs through the Sidedoor host CLI bridge
# (`sotto-host agent-bridge`).

set -eu

stopping=0
timer=
stop() {
  stopping=1
  if [ -n "$timer" ]; then
    trap '' INT TERM
    # Before exec, the timer can still have the shell's TERM handler.
    kill -KILL "$timer" 2>/dev/null || true
    wait "$timer" 2>/dev/null || true
    exit 0
  fi
}
trap stop INT TERM

sync_root="${SOTTO_SYNC_ROOT:-/credential-sync}"
mkdir -p "$sync_root"
: > "$sync_root/ready"

if [ "${SOTTO_CREDENTIAL_SYNC_ONCE:-0}" = "1" ]; then
  exit 0
fi

while [ "$stopping" = 0 ]; do
  sleep 3600 &
  timer=$!
  # A signal can arrive between starting sleep and recording its PID.
  if [ "$stopping" = 1 ]; then stop; fi
  wait "$timer" || true
  timer=
done
