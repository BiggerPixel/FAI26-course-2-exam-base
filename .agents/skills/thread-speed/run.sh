#!/bin/sh
# Runs analyze.mjs with T3 Code's own built-in runtime (the app runs as Node),
# so nothing extra needs to be installed. Falls back to `node` 22.5 or newer.
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

find_runtime() {
  cli="${T3CODE_CLI_PATH:-$HOME/.t3/bin/t3}"
  if [ -f "$cli" ]; then
    app=$(sed -n "s/^app='\(.*\)'[[:space:]]*$/\1/p" "$cli" | head -n 1)
    if [ -n "$app" ] && [ -x "$app" ]; then printf '%s\n' "$app"; return 0; fi
  fi
  for bundle in "/Applications/T3 Code.app" "$HOME/Applications/T3 Code.app" /Applications/T3\ Code*.app "$HOME"/Applications/T3\ Code*.app; do
    [ -d "$bundle" ] || continue
    for exe in "$bundle"/Contents/MacOS/*; do
      if [ -x "$exe" ]; then printf '%s\n' "$exe"; return 0; fi
    done
  done
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  return 1
}

runtime=$(find_runtime) || {
  echo "thread-speed: could not find T3 Code's runtime or Node. Open T3 Code once, then try again." >&2
  exit 127
}

ELECTRON_RUN_AS_NODE=1 exec "$runtime" --no-warnings "$dir/analyze.mjs" "$@"
