#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Makes `tw` a short name for `termwire`, unless another package already uses the name.
if [ ! -e /usr/bin/tw ] && [ ! -L /usr/bin/tw ]; then
    ln -s termwire /usr/bin/tw || true
fi
# Lists Termwire-Editor.desktop for its file types (dpkg triggers do this too; rpm does not).
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q /usr/share/applications || true
fi
exit 0
