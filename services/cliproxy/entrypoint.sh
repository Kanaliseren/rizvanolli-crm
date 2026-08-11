#!/bin/sh
set -eu

auth_dir="/root/.cli-proxy-api"
auth_file="${auth_dir}/codex-auth.json"

mkdir -p "${auth_dir}"
chmod 0700 "${auth_dir}"

if [ ! -s "${auth_file}" ]; then
  if [ -z "${CLIPROXY_AUTH_JSON_B64:-}" ]; then
    echo "CLIPROXY_AUTH_JSON_B64 is required when the OAuth volume is empty" >&2
    exit 1
  fi

  auth_payload="${CLIPROXY_AUTH_JSON_B64}"
  unset CLIPROXY_AUTH_JSON_B64
  umask 077
  printf '%s' "${auth_payload}" | base64 -d > "${auth_file}.tmp"
  test -s "${auth_file}.tmp"
  mv "${auth_file}.tmp" "${auth_file}"
  unset auth_payload
fi

unset CLIPROXY_AUTH_JSON_B64
exec "$@"
