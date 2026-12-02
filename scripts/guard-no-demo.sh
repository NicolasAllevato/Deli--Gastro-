#!/usr/bin/env bash
# Aborta si el build de producción podría llevar el modo demo (NEXT_PUBLIC_DEMO_MODE se hornea en el bundle).
# Uso: bash scripts/guard-no-demo.sh [archivo-env ...]   (revisa también las variables del entorno).
set -euo pipefail
fail() { echo "ABORTO: $1 está definida; el modo demo no puede ir a producción." >&2; exit 1; }
for name in NEXT_PUBLIC_DEMO_MODE NEXT_PUBLIC_DEMO_ALLOWED; do
  [ -z "${!name+x}" ] || fail "$name (entorno)"
  for file in "$@"; do
    if [ -f "$file" ] && grep -Eq "^[[:space:]]*(export[[:space:]]+)?${name}=" "$file"; then fail "$name ($file)"; fi
  done
done
echo "Guard modo demo: OK (sin NEXT_PUBLIC_DEMO_MODE ni NEXT_PUBLIC_DEMO_ALLOWED)."
