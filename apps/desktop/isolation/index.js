// SPDX-License-Identifier: GPL-3.0-or-later
// Tauri isolation hook: every IPC message from the UI passes through this sandboxed iframe
// before it is encrypted and handed to the core. It rejects malformed payloads so that a
// compromised frontend dependency cannot smuggle arbitrary data into the IPC layer.
'use strict';

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const COMMAND_PATTERN = /^(plugin:[a-z0-9-]+\|)?[a-z0-9_]+$/;
// Tauri's own commands that do not fit the pattern. A channel message of 8 KiB or more (e.g. a
// burst of terminal output) is not evaluated directly: the page fetches it with this command.
// Rejecting it loses that message, and the channel then holds back every later one, waiting
// for it in order.
const INTERNAL_COMMANDS = new Set(['plugin:__TAURI_CHANNEL__|fetch']);

window.__TAURI_ISOLATION_HOOK__ = (payload) => {
  if (payload === null || typeof payload !== 'object') {
    throw new Error('invalid IPC payload');
  }
  if (
    typeof payload.cmd !== 'string' ||
    !(COMMAND_PATTERN.test(payload.cmd) || INTERNAL_COMMANDS.has(payload.cmd))
  ) {
    throw new Error('invalid IPC command');
  }
  try {
    const size = JSON.stringify(payload.payload ?? null).length;
    if (size > MAX_PAYLOAD_BYTES) {
      throw new Error('IPC payload too large');
    }
  } catch (e) {
    if (e instanceof Error && e.message === 'IPC payload too large') throw e;
    // Binary payloads (ArrayBuffer / Uint8Array) cannot be stringified; allow them.
  }
  return payload;
};
