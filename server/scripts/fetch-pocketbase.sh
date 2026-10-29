#!/usr/bin/env bash
# Downloads PocketBase into server/bin/ (idempotent).
set -euo pipefail

VERSION="0.40.6"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$HERE/../bin"
BIN="$BIN_DIR/pocketbase"

if [ -x "$BIN" ] && "$BIN" --version 2>/dev/null | grep -q "version $VERSION\$"; then
  echo "pocketbase $VERSION already present"
  exit 0
fi

mkdir -p "$BIN_DIR"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
URL="https://github.com/pocketbase/pocketbase/releases/download/v${VERSION}/pocketbase_${VERSION}_linux_amd64.zip"
curl -fsSL "$URL" -o "$TMP/pb.zip"
unzip -q -o "$TMP/pb.zip" pocketbase -d "$BIN_DIR"
chmod +x "$BIN"
"$BIN" --version
