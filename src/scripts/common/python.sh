#!/usr/bin/env bash
# Keep the validator environment outside synchronized source folders.
VENV="${VENV:-${XDG_CACHE_HOME:-$HOME/.cache}/refmsbench/run-bundle-venv}"
export VENV

# Probe required symbols to detect incomplete dependency installations.
venv_is_usable() {
  [[ -x "$VENV/bin/python" ]] || return 1
  "$VENV/bin/python" - <<'PY' >/dev/null 2>&1
import jsonschema, yaml
yaml.safe_load("a: 1")
jsonschema.FormatChecker(formats=["date-time"])
PY
}

ensure_venv() {
  venv_is_usable && return 0
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
  if [[ ! -e "$VENV" ]]; then
    mkdir -p "$(dirname "$VENV")"
    python3 -m venv "$VENV" || return 1
  elif [[ ! -f "$VENV/pyvenv.cfg" || ! -x "$VENV/bin/python" ]]; then
    echo "Invalid Python virtual environment: $VENV" >&2
    return 1
  fi
  "$VENV/bin/python" -m pip install --disable-pip-version-check \
    -r "$root/src/benchmark/run-bundle/requirements.txt"
  venv_is_usable || {
    echo "run-bundle validator venv unusable after bootstrap: $VENV" >&2
    return 1
  }
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  ensure_venv
  exec "$VENV/bin/python" "$@"
fi
