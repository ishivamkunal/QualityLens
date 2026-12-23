#!/bin/bash
# Sign every program inside desktop/stage before the Mac app is bundled.
#
# Apple refuses an app if any program in it is unsigned, and Tauri signs only
# its own executable and the bundle, not files under Resources. Programs that
# already carry someone's Developer ID and the hardened runtime (Node.js does)
# keep it.
#
#   scripts/mac-sign-stage.sh "Developer ID Application: Name (TEAMID)"
#   scripts/mac-sign-stage.sh -          ad-hoc, for testing on one Mac
set -euo pipefail
identity="${1:?signing identity, or - for ad-hoc}"
stage="$(cd "$(dirname "$0")/.." && pwd)/desktop/stage"
jit="$stage/../jit.entitlements"
[ -d "$stage" ] || { echo "Nothing staged. Run: npm run desktop:stage" >&2; exit 1; }
stamp=(--timestamp); [ "$identity" = "-" ] && stamp=(--timestamp=none)

count=0
while IFS= read -r -d '' f; do
  case "$(file -b "$f")" in *Mach-O*) ;; *) continue ;; esac
  info="$(codesign -dv --verbose=2 "$f" 2>&1 || true)"
  if grep -q 'Authority=Developer ID Application' <<<"$info" && grep -q 'flags=.*runtime' <<<"$info"; then
    echo "keeps its signature: ${f#"$stage"/}"
    continue
  fi
  args=(--force --options runtime "${stamp[@]}" --sign "$identity")
  case "$f" in */runtime/node|*/chrome-headless-shell*/chrome-headless-shell|*/headless_shell) args+=(--entitlements "$jit") ;; esac
  codesign "${args[@]}" "$f"
  codesign --verify --strict "$f"
  echo "signed: ${f#"$stage"/}"
  count=$((count + 1))
done < <(find "$stage" -type f -print0)

# Signing changes the native engine, so its recorded checksum must follow.
if [ -f "$stage/app/bin/qlens" ]; then
  (cd "$stage/app/bin" && shasum -a 256 qlens > qlens.sha256)
fi
echo "$count programs signed"
