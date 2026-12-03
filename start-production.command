#!/usr/bin/env sh
set -eu
cd "$(CDPATH= cd -P "$(dirname "$0")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  printf '\nيرجى تثبيت Node.js 22.13 أو أحدث من https://nodejs.org/ ثم إعادة التشغيل.\n\n' >&2
  exit 1
fi
exec node ./scripts/launch-production.mjs "$@"
