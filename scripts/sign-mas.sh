#!/bin/bash
# Signs the Mac App Store build and wraps it in a .pkg for upload.
# usage: scripts/sign-mas.sh path/to/Maqto.app [out.pkg]
set -euo pipefail
APP="$1"
OUT="${2:-$(dirname "$APP")/Maqto.pkg}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ENT="$HERE/src-tauri/entitlements"
PROFILE="${MAS_PROFILE:-$HOME/.appstoreconnect/mac-signing/Maqto_MAS.provisionprofile}"
APP_ID="${MAS_APP_IDENTITY:-3rd Party Mac Developer Application: Mohamed Ramadan Ahmed (9S6TVY3P9Q)}"
PKG_ID="${MAS_INSTALLER_IDENTITY:-3rd Party Mac Developer Installer: Mohamed Ramadan Ahmed (9S6TVY3P9Q)}"
MAIN="$APP/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$APP/Contents/Info.plist")"

cp "$PROFILE" "$APP/Contents/embedded.provisionprofile"
xattr -cr "$APP"

# nested code first: dylibs without entitlements, helper executables sandboxed with inherit
while IFS= read -r -d '' f; do
  [ "$f" = "$MAIN" ] && continue
  file -b "$f" | grep -q 'Mach-O' || continue
  if file -b "$f" | grep -q 'dynamically linked shared library'; then
    codesign --force --sign "$APP_ID" "$f"
  else
    codesign --force --sign "$APP_ID" --entitlements "$ENT/mas-child.plist" "$f"
  fi
done < <(find "$APP/Contents" -type f -print0)

codesign --force --sign "$APP_ID" --entitlements "$ENT/mas.plist" "$APP"
codesign --verify --deep --strict "$APP"
productbuild --component "$APP" /Applications --sign "$PKG_ID" "$OUT"
echo "signed: $OUT"
