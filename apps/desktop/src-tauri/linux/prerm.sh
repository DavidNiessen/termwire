#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Removes the `tw` link on uninstall (dpkg: remove; rpm: no copies left), not on upgrades, and
# only if it is still the one the package made.
case "$1" in
    remove | purge | 0)
        if [ "$(readlink /usr/bin/tw 2>/dev/null)" = termwire ]; then
            rm -f /usr/bin/tw
        fi
        ;;
esac
exit 0
