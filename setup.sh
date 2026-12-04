#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORTABLE_NODE_DIR="$REPO_ROOT/runtime/node"
PORTABLE_NODE_BIN="$PORTABLE_NODE_DIR/bin/node"
TARGET_NODE_VER="v24.23.0"

# Exact OpenClaw 2026.12.1 engine requirement: >=24.16.0 <25 || >=26.1.0 (excludes v25.x, v26.0.x, and <=26 pre-releases)
is_node_compatible() {
  local bin="$1"
  if [[ ! -x "$bin" ]]; then return 1; fi
  local ver
  ver="$("$bin" -v 2>/dev/null || true)"
  if [[ "$ver" =~ ^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-([0-9A-Za-z.-]+))?(\+[0-9A-Za-z.-]+)?$ ]]; then
    local maj=$((10#${BASH_REMATCH[1]}))
    local min=$((10#${BASH_REMATCH[2]}))
    local pre="${BASH_REMATCH[5]:-}"
    if [[ -n "$pre" && "$maj" -le 26 ]]; then
      return 1
    fi
    if (( (maj == 24 && min >= 16) || (maj == 26 && min >= 1) || maj >= 27 )); then
      return 0
    fi
  fi
  return 1
}

HAS_CLI_PROXY=0
CLI_PROXY=""
if (( $# > 0 )); then
  ARGS_SNAPSHOT=("$@")
  i=0
  while (( i < ${#ARGS_SNAPSHOT[@]} )); do
    arg="${ARGS_SNAPSHOT[$i]}"
    if [[ "$arg" == "--" ]]; then
      break
    elif [[ "$arg" == --proxy=* ]]; then
      HAS_CLI_PROXY=1
      CLI_PROXY="${arg#--proxy=}"
    elif [[ "$arg" == "--proxy" ]]; then
      if (( i + 1 >= ${#ARGS_SNAPSHOT[@]} )); then
        echo "[Bootstrap] ERROR: Missing value for CLI option --proxy." >&2
        exit 1
      fi
      HAS_CLI_PROXY=1
      i=$((i + 1))
      CLI_PROXY="${ARGS_SNAPSHOT[$i]}"
    fi
    i=$((i + 1))
  done
fi

CURL_PROXY_ARGS=()
normalize_curl_proxy() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  local lower
  lower="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
  if [[ -z "$lower" || "$lower" == "none" || "$lower" == "direct" || "$lower" == "off" || "$lower" == "false" ]]; then
    printf ''
    return 0
  fi
  if [[ ! "$raw" =~ ^[a-zA-Z][a-zA-Z0-9+.-]*:// ]]; then
    raw="http://$raw"
  fi
  printf '%s' "$raw"
}

if (( HAS_CLI_PROXY == 1 )); then
  NORM_PROXY="$(normalize_curl_proxy "$CLI_PROXY")"
  if [[ -z "$NORM_PROXY" ]]; then
    CURL_PROXY_ARGS=(--noproxy "*")
  elif [[ "$NORM_PROXY" =~ ^[Hh][Tt][Tt][Pp][Ss]?:// ]]; then
    CURL_PROXY_ARGS=(--proxy "$NORM_PROXY")
  else
    echo "[Bootstrap] ERROR: Unsupported proxy scheme in '${CLI_PROXY}'. OpenClaw requires http://, https://, or 'none'." >&2
    exit 1
  fi
else
  ENV_PROXY="${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}"
  if [[ -n "$ENV_PROXY" ]]; then
    NORM_PROXY="$(normalize_curl_proxy "$ENV_PROXY")"
    if [[ -z "$NORM_PROXY" ]]; then
      CURL_PROXY_ARGS=(--noproxy "*")
    elif [[ "$NORM_PROXY" =~ ^[Hh][Tt][Tt][Pp][Ss]?:// ]]; then
      CURL_PROXY_ARGS=(--proxy "$NORM_PROXY")
    fi
  fi
fi

SELECTED_NODE=""
if is_node_compatible "$PORTABLE_NODE_BIN"; then
  SELECTED_NODE="$PORTABLE_NODE_BIN"
elif command -v node >/dev/null 2>&1 && is_node_compatible "$(command -v node)"; then
  SELECTED_NODE="$(command -v node)"
fi

if [[ -z "$SELECTED_NODE" ]]; then
  OS_RAW="$(uname -s)"
  ARCH_RAW="$(uname -m)"
  case "$OS_RAW" in
    Darwin) OS_TAG="darwin" ;;
    Linux)  OS_TAG="linux" ;;
    *) echo "[Bootstrap] Unsupported OS: $OS_RAW. Please install Node.js >=24.16.0 <25 || >=26.1.0 manually."; exit 1 ;;
  esac
  case "$ARCH_RAW" in
    x86_64|amd64) ARCH_TAG="x64" ;;
    arm64|aarch64) ARCH_TAG="arm64" ;;
    *) echo "[Bootstrap] Unsupported arch: $ARCH_RAW. Please install Node.js >=24.16.0 <25 || >=26.1.0 manually."; exit 1 ;;
  esac

  ARCHIVE_NAME="node-${TARGET_NODE_VER}-${OS_TAG}-${ARCH_TAG}.tar.gz"
  DOWNLOAD_URL="https://nodejs.org/dist/${TARGET_NODE_VER}/${ARCHIVE_NAME}"
  SHASUMS_URL="https://nodejs.org/dist/${TARGET_NODE_VER}/SHASUMS256.txt"
  ARCHIVE_PATH="$REPO_ROOT/runtime/$ARCHIVE_NAME"
  mkdir -p "$REPO_ROOT/runtime"
  echo "[Bootstrap] OpenClaw requires Node.js >=24.16.0 <25 || >=26.1.0."
  echo "[Bootstrap] Downloading portable Node.js ${TARGET_NODE_VER} (${OS_TAG}-${ARCH_TAG}) into ./runtime/node ..."
  curl -fL --retry 3 ${CURL_PROXY_ARGS[@]+"${CURL_PROXY_ARGS[@]}"} -o "$ARCHIVE_PATH" "$DOWNLOAD_URL"

  echo "[Bootstrap] Verifying official Node.js SHA-256 checksum ..."
  EXPECTED_SHA="$(curl -fsSL --retry 3 ${CURL_PROXY_ARGS[@]+"${CURL_PROXY_ARGS[@]}"} "$SHASUMS_URL" | awk -v f="$ARCHIVE_NAME" '$2 == f || $2 == ("*" f) { print tolower($1); exit }')"
  if [[ -z "$EXPECTED_SHA" ]]; then
    rm -f "$ARCHIVE_PATH"
    echo "[Bootstrap] ERROR: Could not locate official SHA-256 entry for ${ARCHIVE_NAME} in ${SHASUMS_URL}." >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SHA="$(sha256sum "$ARCHIVE_PATH" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL_SHA="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print tolower($1)}')"
  else
    rm -f "$ARCHIVE_PATH"
    echo "[Bootstrap] ERROR: Neither sha256sum nor shasum is available to verify Node.js archive integrity." >&2
    exit 1
  fi
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    rm -f "$ARCHIVE_PATH"
    echo "[Bootstrap] ERROR: SHA-256 mismatch for ${ARCHIVE_NAME}! Expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}." >&2
    exit 1
  fi
  echo "[Bootstrap] SHA-256 verified OK (${ACTUAL_SHA})."

  rm -rf "$PORTABLE_NODE_DIR" "$REPO_ROOT/runtime/_extract_tmp"
  mkdir -p "$REPO_ROOT/runtime/_extract_tmp"
  tar -xzf "$ARCHIVE_PATH" -C "$REPO_ROOT/runtime/_extract_tmp"
  mv "$REPO_ROOT/runtime/_extract_tmp/node-${TARGET_NODE_VER}-${OS_TAG}-${ARCH_TAG}" "$PORTABLE_NODE_DIR"
  rm -rf "$REPO_ROOT/runtime/_extract_tmp" "$ARCHIVE_PATH"
  SELECTED_NODE="$PORTABLE_NODE_BIN"
  echo "[Bootstrap] Portable Node.js ready: $("$SELECTED_NODE" -v)"
fi

export PATH="$(dirname "$SELECTED_NODE"):$PATH"
exec "$SELECTED_NODE" "$REPO_ROOT/scripts/setup.mjs" ${1+"$@"}
