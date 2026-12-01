#!/usr/bin/env bash
# Streyn on ZimaOS or CasaOS: installs the app into the dashboard. Run again to update.
#   curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/zimaos.sh | bash
#   options: --port <port>   --music <folder with your songs>
set -euo pipefail

PORT=8484
MUSIC=/DATA/Media/Music
PORT_SET=0; MUSIC_SET=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; PORT_SET=1; shift 2 ;;
    --music) MUSIC="$2"; MUSIC_SET=1; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || { echo "--port needs a number." >&2; exit 1; }
SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo"
DIR=/DATA/AppData/streyn
# Musik is now Streyn: an older Musik app hands over its data once
if [ ! -d "$DIR" ] && [ -d /DATA/AppData/musik ]; then
  echo "==> Moving the Musik app to its new name Streyn"
  if command -v casaos-cli >/dev/null 2>&1; then casaos-cli app-management uninstall musik >/dev/null 2>&1 || true; fi
  if command -v docker >/dev/null 2>&1; then $SUDO docker rm -f musik >/dev/null 2>&1 || true; fi
  $SUDO mv /DATA/AppData/musik "$DIR"
  $SUDO rm -f "$DIR/data/app/musik-server"
fi
FILE="$DIR/docker-compose.yml"
# a YAML scalar without its quotes ('' in single quotes is one '); fails for what this script cannot read safely
unquote() {
  local v="$1"
  case "$v" in
    "'"*"'") v="${v#\'}"; v="${v%\'}"; v="${v//\'\'/\'}" ;;
    '"'*'"') v="${v#\"}"; v="${v%\"}"; case "$v" in *\\*|*'"'*) return 1 ;; esac ;;
    "'"*|'"'*|*"'"|*'"') return 1 ;;
  esac
  printf '%s' "$v"
}
# awk: the value after "key:", a quoted one up to its closing quote, an unquoted one without a # comment
VAL='function val(l) {
  sub(/^ *(- +)?[a-z_]+: */, "", l)
  if (l ~ /^"/) { match(l, /^"[^"]*"/); l = substr(l, 1, RLENGTH) }
  else if (l ~ /^\047/) { match(l, /^\047([^\047]|\047\047)*\047/); l = substr(l, 1, RLENGTH) }
  else sub(/[ \t]+#.*$/, "", l)
  sub(/[ \t]+$/, "", l)
  return l
}'
# a rerun without options keeps the port and music folder of the existing installation
if [ -f "$FILE" ]; then
  if [ "$PORT_SET" = 0 ]; then
    raw="$(awk "$VAL"'
      /^ *(- +)?published: / { print val($0); exit }
    ' "$FILE")"
    old="$(unquote "$raw")" || old=""
    if ! [[ "$old" =~ ^[0-9]{1,5}$ ]]; then
      echo "Could not read the port of the existing installation in $FILE. Run again with --port <port>." >&2
      exit 1
    fi
    PORT="$old"
  fi
  if [ "$MUSIC_SET" = 0 ]; then
    # the source of the list entry (mount) whose target is /music, whatever order its keys have
    raw="$(awk "$VAL"'
      /^ *- / { s = ""; t = "" }
      /^ *(- +)?source: / { s = val($0) }
      /^ *(- +)?target: / { t = val($0); gsub(/^["\047]|["\047]$/, "", t) }
      s != "" && t == "/music" { print s; exit }
    ' "$FILE")"
    old="$(unquote "$raw")" || old=""
    if [ -z "$old" ]; then
      echo "Could not read the music folder of the existing installation in $FILE. Run again with --music <folder>." >&2
      exit 1
    fi
    # Compose reads a relative folder from the folder of the compose file
    case "$old" in /*) MUSIC="$old" ;; *) MUSIC="$DIR/$old" ;; esac
  fi
fi
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || { echo "Port must be a number." >&2; exit 1; }
# Docker needs an absolute folder for the bind mount
MUSIC="$(realpath -m -- "$MUSIC")"

echo "==> Streyn for ZimaOS"
$SUDO mkdir -p "$DIR/data" "$MUSIC"
curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/zimaos.yml | $SUDO tee "$FILE" >/dev/null
[ "$PORT" = 8484 ] || $SUDO sed -i "s/published: \"8484\"/published: \"$PORT\"/; s/port_map: \"8484\"/port_map: \"$PORT\"/" "$FILE"
if [ "$MUSIC" != /DATA/Media/Music ]; then
  # single-quoted YAML (a ' is written twice), then escaped for the sed replacement
  yaml="'${MUSIC//\'/\'\'}'"
  rep="$(printf '%s' "$yaml" | sed 's/[\\&|]/\\&/g')"
  $SUDO sed -i "s|source: /DATA/Media/Music\$|source: $rep|" "$FILE"
fi

if command -v casaos-cli >/dev/null 2>&1; then
  if casaos-cli app-management list apps 2>/dev/null | grep -qw streyn; then
    echo "==> Streyn is already installed: restarting it, which fetches the newest version."
    if ! casaos-cli app-management apply streyn -f "$FILE" >/dev/null; then
      echo "Error: the new settings could not be applied (see above). Nothing was restarted." >&2
      exit 1
    fi
    casaos-cli app-management restart streyn
  else
    echo "==> Installing into the dashboard"
    casaos-cli app-management install -f "$FILE"
  fi
elif command -v docker >/dev/null 2>&1; then
  echo "==> No casaos-cli here, starting with Docker"
  $SUDO docker compose -f "$FILE" up -d --force-recreate
else
  echo "Neither casaos-cli nor docker was found. Is this ZimaOS or CasaOS?" >&2
  exit 1
fi

echo "==> Waiting for the server (the first start downloads it)"
READY=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/info" >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
if [ "$READY" != 1 ]; then
  echo "Streyn did not answer on port $PORT. Check the app's log in the dashboard (or: docker logs streyn)." >&2
  exit 1
fi
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "    Streyn:  http://${IP:-<address of this device>}:$PORT"
echo "    Songs:  $MUSIC"
echo "    Update: restart the app in the dashboard, or run this command again."
