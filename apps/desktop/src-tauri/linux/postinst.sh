#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Makes `tw` a short name for `termwire`, unless another package already uses the name.
if [ ! -e /usr/bin/tw ] && [ ! -L /usr/bin/tw ]; then
    ln -s termwire /usr/bin/tw || true
fi
exit 0
