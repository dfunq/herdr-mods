#!/bin/sh
# Install herdr mods from this clone into the herdr app. Options: --pull (update the clone first), --json.
# Afterwards, the work toolbar's settings (gear) > herdr mods has Upgrade & re-install.
cd "$(dirname "$0")" || exit 1
exec python3 installer/install.py "$@"
