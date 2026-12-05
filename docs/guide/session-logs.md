---
title: Session logs
description: Encrypted, tamper-evident recordings of SSH, Mosh, Telnet, serial and local sessions in asciicast v2 format, with search, filters, replay, bookmarks and export.
---

# Session logs

Termwire records the output of your terminal sessions (SSH, Mosh, Telnet, serial and local) into **encrypted session logs**, so you can look up what a command printed yesterday or keep a record of maintenance work.

Session logging is on by default. Open **Logs** in the vault to browse them. A session's log is listed as soon as the session shows something, marked **Recording** until it ends. A session that never shows any text, such as a shell closed before it printed its prompt, leaves no log.

## Common tasks

- **Find something a command printed:** type in the search box on the Logs page. It searches the names, comments and the recorded output of all logs and shows the matching lines under each log; click one to open the log at that match. Inside an open log, use **Search in log**.
- **Narrow the list down:** filter by type (SSH, Mosh, Telnet, serial, local terminal), host or terminal, device, time or bookmarked logs, and choose **Sort by** to list them newest or oldest first, by host or terminal, type, device or size.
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

## Search, filters and replay

- The search box on the Logs page matches the name, comment and device of each log right away, and once you have typed two characters it also searches the recorded output of the logs the filters leave. Up to three matching lines are shown under each log. **Search in log** searches inside an open log. Matching ignores case, colour and other escape sequences.
- The filters and **Sort by** combine with the search. A saved host counts as one host or terminal even if it was renamed since, and is listed under its current name. **Sort by** is remembered.
- An open log shows the output at the terminal sizes it was recorded at. A log that is still recording shows what has been saved so far; **Refresh** loads the rest.
- **Replay** a session with its original timing, and **Pause** it at any point.

## Export

- **Export as .cast (secrets masked)** writes a plain, unencrypted asciicast file that tools like `asciinema play` understand. Secrets Termwire recognises (tokens, API keys, private keys, passwords in URLs and settings) are masked in it; **Export as .cast, unmasked** keeps everything. Masking is a safety net, not a guarantee, and a secret printed across two output chunks may be missed, so treat exported files as sensitive either way.

The **History** side panel and command history are separate from logs; see [Prompt & history](/guide/prompt-and-history).

## Encryption and integrity

Each log is a single file sealed in chunks with **XChaCha20-Poly1305**, using a key derived from your vault key. The data is DEFLATE-compressed before encryption, and chunks are sealed every 64 KiB or two seconds, so at most a few seconds are lost if the app is closed abruptly.

Every chunk is bound to its log and its position, and a final chunk records the totals. Flipped bits, swapped, reordered, foreign or missing chunks and truncation are all detected when the log is read. A log whose session crashed before it finished can still be opened up to the last intact chunk; it is marked as not having ended cleanly. If the app quit or crashed while sessions were recorded, their logs are listed again, with the time the last output was saved as their end, the next time you open **Logs**.

The vault key cannot be rotated while a session is being recorded, because the log is encrypted with a key derived from it; end the session first.

**See also:** [The vault](/concepts/vault) · [Serial consoles](/guide/serial) · [Telnet](/guide/telnet)
