#!/usr/bin/env bash
# Installs the Zuno Top Bar Player GNOME extension for the current user.
# Run from the folder that holds zuno-topbar@local.zip:   bash install-zuno-topbar.sh
set -e
UUID="zuno-topbar@local"
HERE="$(cd "$(dirname "$0")" && pwd)"
ZIP="$HERE/$UUID.zip"

if [ ! -f "$ZIP" ]; then
  echo "Can't find $UUID.zip next to this script." >&2
  exit 1
fi

gnome-extensions install --force "$ZIP"
echo "Installed $UUID."

if gnome-extensions info "$UUID" 2>/dev/null | grep -q "State: ACTIVE"; then
  echo
  echo "It was already running: log out and back in to load the new version."
  echo "Then change its size and position with:   gnome-extensions prefs $UUID"
elif gnome-extensions enable "$UUID" 2>/dev/null; then
  echo "Enabled. It appears to the right of the clock while Zuno is playing."
  echo "Change its size and position with:   gnome-extensions prefs $UUID"
else
  echo
  echo "GNOME only notices new extensions after you log out and back in."
  echo "Log out, log back in, then run:   gnome-extensions enable $UUID"
fi
