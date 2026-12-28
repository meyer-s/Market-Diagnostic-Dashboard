#!/bin/sh
# Only the isolated nginx document root is eligible for normalization.
set -eu
set -o pipefail
cd /usr/share/nginx/html
fail() { echo "Public file check failed: $1" >&2; exit 1; }

case "$1" in
  prepare) [ "$(id -u)" = 0 ] || fail "prepare requires the build user" ;;
  verify)  [ "$(id -u)" = "$(id -u nginx)" ] || fail "verify must run as nginx" ;;
  *) fail "expected prepare or verify" ;;
esac

# No links, device files, source maps, dotfiles or unreviewed copied files.
# Check the complete list before granting any read access.
[ -z "$(find . ! -type f ! -type d -print)" ] || fail "non-regular entry"
[ -f index.html ] && [ -f theme-init.js ] || fail "missing entry file"
find . -print0 | while IFS= read -r -d '' path; do
  if [ -d "$path" ]; then
    case "$path" in
      .|./assets|./_widgets|./_graphify|./research|./research/2026-11-30) ;;
      *) fail "unapproved directory" ;;
    esac
  else
    [ "$(stat -c %h "$path")" = 1 ] || fail "hard-linked file"
    case "$path" in
      ./index.html|./50x.html|./theme-init.js|./favicon.svg|./favicon-16.png|./favicon-32.png|\
      ./_graphify/constellation.html|./_widgets/tradingview.html|./_widgets/tradingview.js|\
      ./research/2026-11-30/review-evidence.html|./assets/marketdiag_icon_empty_state.png|\
      ./assets/marketdiag_icon_favicon.png|./assets/marketdiag_icon_loading.png) ;;
      ./assets/*)
        case "$path" in *[!a-zA-Z0-9_./-]*) fail "unsafe asset name" ;; esac
        printf '%s\n' "$path" | grep -Eq '^\./assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(css|js)$' ||
          fail "unexpected build asset" ;;
      *) fail "file outside public allowlist" ;;
    esac
  fi
  if [ "$1" = verify ]; then
    [ -r "$path" ] && [ ! -w "$path" ] || fail "wrong access for $path"
    if [ -d "$path" ]; then
      [ -x "$path" ] || fail "cannot traverse $path"
    else
      cat "$path" >/dev/null || fail "cannot read $path"
    fi
  fi
done
if [ "$1" = prepare ]; then
  find . -type f -exec chmod 0444 {} +
  find . -type d -exec chmod 0555 {} +
fi
