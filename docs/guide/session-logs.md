---
title: Session logs
description: Encrypted, tamper-evident recordings of SSH, Telnet, serial and local sessions in asciicast v2 format, with search, replay, bookmarks and export.
---

# Session logs

Termwire records the output of your terminal sessions (SSH, Telnet, serial and local) into **encrypted session logs**, so you can look up what a command printed yesterday or keep a record of maintenance work.

Session logging is on by default. Open **Logs** in the vault to browse them.

## Common tasks

- **Find something a command printed:** **Search logs** searches all sessions; open a log and use **Search in log** to search inside it.
- **Watch a session again:** open the log and choose **Replay**; **Pause** stops it at any point.
- **Keep a log for good:** **Keep this log** (bookmark it), optionally with a comment. Otherwise only the most recent logs are kept; see [Retention](#retention).
- **Delete logs:** right-click a log and choose **Delete**, or **Delete all logs** on the Logs page. Bookmarked logs and sessions that are still running are kept.
- **Share a log:** **Export as .cast (secrets masked)**; see [Export](#export).
- **Turn logging off or on:** **Settings → Security → Record session logs**. The switch applies to sessions you open afterwards.

## What is recorded

- Terminal **output**, window resizes and markers, in the open [asciicast v2](https://docs.asciinema.org/manual/asciicast/v2/) format with timing.
- **Keyboard input is not recorded.** Input recording is off by default in the engine, because what you type can include secrets; even when enabled, input is never recorded while a password prompt is detected.

## Retention

- The **100 most recent logs** are kept, whatever host or terminal they were recorded in; older ones are deleted when a session ends. Change the number under **Settings → Security → Logs to keep**.
- **Bookmark** a log (**Keep this log**), optionally with a comment, to keep it permanently. Bookmarked logs do not count toward the number.
- All logs together may take up **1024 MiB**; above that, the oldest logs that are not bookmarked are deleted when a session ends. Change it under **Settings → Security → Space for logs**.
- A session that is still running is never deleted. A lower limit applies when the next session ends.

Log metadata (host, time, size, device, bookmark) is stored in the vault. The log files themselves stay on the device that recorded them.

## Search and replay

- **Search logs** across sessions, or **Search in log** inside one; matching ignores colour and other escape sequences.
- **Replay** a session with its original timing, and **Pause** it at any point.

## Export

- **Export as .cast (secrets masked)** writes a plain, unencrypted asciicast file that tools like `asciinema play` understand. Secrets Termwire recognises (tokens, API keys, private keys, passwords in URLs and settings) are masked in it; **Export as .cast, unmasked** keeps everything. Masking is a safety net, not a guarantee, and a secret printed across two output chunks may be missed, so treat exported files as sensitive either way.

The **History** side panel and command history are separate from logs; see [Prompt & history](/guide/prompt-and-history).

## Encryption and integrity

Each log is a single file sealed in chunks with **XChaCha20-Poly1305**, using a key derived from your vault key. The data is DEFLATE-compressed before encryption, and chunks are sealed every 64 KiB or two seconds, so at most a few seconds are lost if the app is closed abruptly.

Every chunk is bound to its log and its position, and a final chunk records the totals. Flipped bits, swapped, reordered, foreign or missing chunks and truncation are all detected when the log is read. A log whose session crashed before it finished can still be opened up to the last intact chunk.

**See also:** [The vault](/concepts/vault) · [Serial consoles](/guide/serial) · [Telnet](/guide/telnet)
