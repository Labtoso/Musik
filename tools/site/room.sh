#!/bin/sh
# The website shows the app's chill room: copies web/js/room.js and the Babylon.js build into site/
# (site/js/room.js, site/vendor/babylon/), so both rooms are always the same file.
# Runs in the Pages build; run it locally before opening site/index.html.
set -e
cd "$(dirname "$0")/../.."
rm -rf site/vendor/babylon site/js/room.js
mkdir -p site/js site/vendor
cp web/js/room.js site/js/room.js
cp -R web/vendor/babylon site/vendor/babylon
