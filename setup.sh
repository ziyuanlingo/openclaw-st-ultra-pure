#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORTABLE_NODE_DIR="$REPO_ROOT/runtime/node"
PORTABLE_NODE_BIN="$PORTABLE_NODE_DIR/bin/node"
TARGET_NODE_VER="v24.23.0"

# Exact OpenClaw 2026.12+ engine requirement: >=24.16.0 <25 || >=26.1.0 (excludes v25.x, v26.0.x, and pre-releases)
is_node_compatible() {
  local bin="$1"
  if [[ ! -x "$bin" ]]; then return 1; fi
  local ver
  ver="$("$bin" -v 2>/dev/null || true)"
  if [[ "$ver" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    local maj="${BASH_REMATCH[1]}"
    local min="${BASH_REMATCH[2]}"
    if (( (maj == 24 && min >= 16) || (maj == 26 && min >= 1) || maj > 26 )); then
      return 0
    fi
  fi
  return 1
}

CLI_PROXY=""
EXPECT_PROXY_VAL=0
for arg in ${1+"$@"}; do
  if [[ "$EXPECT_PROXY_VAL" -eq 1 ]]; then
    CLI_PROXY="$arg"
    EXPECT_PROXY_VAL=0
    continue
  fi
  case "$arg" in
    --) continue ;;
    --proxy=*) CLI_PROXY="${arg#--proxy=}" ;;
    --proxy) EXPECT_PROXY_VAL=1 ;;
  esac
done

CURL_PROXY_ARGS=()
if [[ -n "$CLI_PROXY" ]]; then
  case "$CLI_PROXY" in
    [Nn][Oo][Nn][Ee]|[Dd][Ii][Rr][Ee][Cc][Tt])
      CURL_PROXY_ARGS=(--noproxy "*")
      ;;
    *)
      if [[ ! "$CLI_PROXY" =~ ^[A-Za-z][A-Za-z0-9+.-]*:// ]]; then
        CLI_PROXY="http://$CLI_PROXY"
      fi
      CURL_PROXY_ARGS=(--proxy "$CLI_PROXY")
      ;;
  esac
fi

SELECTED_NODE=""
if is_node_compatible "$PORTABLE_NODE_BIN"; then
  SELECTED_NODE="$PORTABLE_NODE_BIN"
elif command -v node >/dev/null 2>&1 && is_node_compatible "$(command -v node)"; then
  SELECTED_NODE="$(command -v node)"
fi

if [[ -z "$SELECTED_NODE" ]]; then
  if [[ -n "${TERMUX_VERSION:-}" || "$(uname -o 2>/dev/null || true)" == "Android" ]]; then
    echo "[Bootstrap] Android Termux detected (Bionic libc); official nodejs.org Linux builds use glibc and cannot run here." >&2
    echo "[Bootstrap] Please install Termux's native Node.js (>=24.16.0 <25 || >=26.1.0) first:  pkg update && pkg install -y nodejs" >&2
    exit 1
  fi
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
  EXTRACT_TMP="$REPO_ROOT/runtime/_extract_tmp"
  mkdir -p "$REPO_ROOT/runtime"
  cleanup_partial_bootstrap() {
    rm -rf "$EXTRACT_TMP" "$ARCHIVE_PATH"
  }
  trap cleanup_partial_bootstrap EXIT
  echo "[Bootstrap] OpenClaw requires Node.js >=24.16.0 <25 || >=26.1.0."
  echo "[Bootstrap] Downloading portable Node.js ${TARGET_NODE_VER} (${OS_TAG}-${ARCH_TAG}) into ./runtime/node ..."
  curl -fL --connect-timeout 20 --retry 3 --retry-delay 2 ${CURL_PROXY_ARGS[@]+"${CURL_PROXY_ARGS[@]}"} -o "$ARCHIVE_PATH" "$DOWNLOAD_URL"

  echo "[Bootstrap] Verifying official Node.js SHA-256 checksum ..."
  EXPECTED_SHA="$(curl -fsSL --connect-timeout 20 --retry 3 --retry-delay 2 ${CURL_PROXY_ARGS[@]+"${CURL_PROXY_ARGS[@]}"} "$SHASUMS_URL" | awk -v f="$ARCHIVE_NAME" '$2 == f || $2 == ("*" f) { if (!found) { res = tolower($1); found = 1 } } END { if (found) print res }')"
  if [[ -z "$EXPECTED_SHA" ]]; then
    echo "[Bootstrap] ERROR: Could not locate official SHA-256 entry for ${ARCHIVE_NAME} in ${SHASUMS_URL}." >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SHA="$(sha256sum "$ARCHIVE_PATH" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL_SHA="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print tolower($1)}')"
  else
    echo "[Bootstrap] ERROR: Neither sha256sum nor shasum is available to verify Node.js archive integrity." >&2
    exit 1
  fi
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    echo "[Bootstrap] ERROR: SHA-256 mismatch for ${ARCHIVE_NAME}! Expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}." >&2
    exit 1
  fi
  echo "[Bootstrap] SHA-256 verified OK (${ACTUAL_SHA})."

  rm -rf "$PORTABLE_NODE_DIR" "$EXTRACT_TMP"
  mkdir -p "$EXTRACT_TMP"
  tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_TMP"
  mv "$EXTRACT_TMP/node-${TARGET_NODE_VER}-${OS_TAG}-${ARCH_TAG}" "$PORTABLE_NODE_DIR"
  cleanup_partial_bootstrap
  trap - EXIT
  SELECTED_NODE="$PORTABLE_NODE_BIN"
  echo "[Bootstrap] Portable Node.js ready: $("$SELECTED_NODE" -v)"
fi

export PATH="$(dirname "$SELECTED_NODE"):$PATH"
exec "$SELECTED_NODE" "$REPO_ROOT/scripts/setup.mjs" ${1+"$@"}
