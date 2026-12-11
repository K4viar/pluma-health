#!/bin/sh
set -eu
umask 077
# The clinical server remains loopback-only INSIDE the container. The TCP proxy
# is reachable only through the host's explicitly loopback-bound published port.
socat TCP-LISTEN:8788,reuseaddr,fork TCP:127.0.0.1:8787 &
proxy=$!
trap 'kill "$proxy" 2>/dev/null || true' EXIT
snapshot_dir=/data/snapshots
if [ -f /run/secrets/pluma-vault-unlock ]; then snapshot_dir=/backups; fi
/opt/pluma/pluma-health --deployment hosted-staging --vault /data/clinic.plumavault --snapshot-directory "$snapshot_dir" --host 127.0.0.1 --port 8787 --no-open "$@" &
server=$!
trap 'kill -TERM "$server" 2>/dev/null || true; wait "$server" || true' TERM INT
wait "$server"
