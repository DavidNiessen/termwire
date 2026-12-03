---
title: Viewers
description: How Termwire shows files that are not code — images (with simple edits), video, audio, PDF, tables, logs that follow as they grow, Jupyter notebooks, ZIP and TAR archives, and a hex editor for everything else — on this device and on your servers.
---

# Viewers

Not every file is text. When you open an image, a PDF, a spreadsheet-like CSV, a log, a ZIP file or a program, Termwire's [editor](/guide/editor) shows it in a **viewer** made for it, so you can look at it without leaving the terminal — also when the file is on a server. **Open as text** or **Show as hex** is always one click away, in the file's ⋯ menu. On this page <kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

You open these files like any other: with `tw` in a terminal, by <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+clicking a name, or from the project explorer (see [Opening files](/guide/opening-files)).

## Which viewer opens

| Files                                                                                           | Viewer                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Images: PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG                                               | Zoom, fit to window or width, actual size, rotate, background for transparency; [simple edits](#editing-images)                                                                                                                                                                                       |
| Video: MP4, WebM, MOV, M4V, OGV, MKV                                                            | The system's player (with full screen), speed and loop                                                                                                                                                                                                                                                |
| Audio: MP3, M4A, AAC, WAV, OGG, Opus, FLAC                                                      | Player with speed and loop                                                                                                                                                                                                                                                                            |
| PDF                                                                                             | Pages with zoom, page navigation, selectable text and search (highlighted hits, <kbd>Enter</kbd> for the next page with a hit)                                                                                                                                                                        |
| Jupyter notebooks (`.ipynb`)                                                                    | Cells and outputs, read-only (see [Jupyter notebooks](#jupyter-notebooks))                                                                                                                                                                                                                            |
| Tables: CSV, TSV                                                                                | Table with a header row, sorting by column and a row filter; double-click a cell to edit it (<kbd>Enter</kbd> and <kbd>Tab</kbd> move on), add rows, or insert and delete them from a row number's menu                                                                                               |
| Logs and other large text files                                                                 | Opens at the end, loads earlier parts while you scroll up, **follows** the file as it grows (like `tail -f`, also on servers), filters lines and colours errors and warnings. Files too large for the editor open here read-only; **Follow as log** (in a file's ⋯ menu) opens any text file this way |
| Archives: ZIP (and JAR, WAR, APK, AAB, IPA, WHL, NuPkg, VSIX, XPI, EPUB), TAR, TAR.GZ / TGZ, GZ | The entries as a tree: name, size, packed size and date, sorting by column, a filter, folders that open and close, and a summary. Double-click a file (or <kbd>Enter</kbd>) to open it read-only; **Extract all…** and **Extract selected…** unpack into a folder (see [Archives](#archives))         |
| Anything else that is not text                                                                  | [Hex editor](#hex-editor)                                                                                                                                                                                                                                                                             |

Markdown, JSON and YAML open in the editor with a preview or a tree beside the text; see [The editor → Markdown](/guide/editor#markdown) and [JSON and YAML](/guide/editor#json-and-yaml).

## Follow a log file

Run `tw log server.log` in a terminal with [shell integration](/guide/shell-integration), or choose **Follow as log** in a text file's ⋯ menu. The log viewer opens at the end of the file and keeps adding new lines as they are written, like `tail -f` — on this device or on a server. Type in the filter to show only the lines you care about; errors and warnings are coloured.

Text files over 64 MB always open in the log viewer, read-only.

## Media and PDF

Media from servers streams over the session's SFTP channel, with seeking. Which video and audio formats play depends on the system's web view: on Linux, the GStreamer plugins (for example `gst-libav`) add formats. SVG files are shown as images, so scripts in them never run.

## Editing images

**Edit image** (the pencil in the image viewer) opens PNG, JPEG, WebP, GIF, BMP, AVIF and ICO files for simple edits:

- **Rotate left/right** and **Flip horizontally/vertically**.
- **Crop**: drag a frame, move it or pull its corners; free or at 1:1, 4:3, 3:2, 16:9 or 9:16. <kbd>Enter</kbd> crops, <kbd>Esc</kbd> cancels.
- **Resize**, with or without keeping the aspect ratio.

<kbd>Mod</kbd>+<kbd>Z</kbd> and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> undo and redo the last twelve steps.

Save with **Save** or <kbd>Mod</kbd>+<kbd>S</kbd>, like any file: the edited image is written safely to the same file, on this device or on a server, and unsaved edits are asked about when you close the file. PNG, JPEG (with a white background for transparent areas) and WebP are written in their own format; for other formats use **Save as** with a `.png`, `.jpg` or `.webp` name. **Discard edits** goes back to the file as it is. Switching to another file keeps your edits until you come back. Images up to 64 MB and 64 megapixels can be edited.

## Jupyter notebooks

Notebooks (`.ipynb`) open read-only in the **notebook viewer**: Markdown cells rendered like the [Markdown preview](/guide/editor#markdown) (with their attached images), code cells highlighted in the notebook's language with their execution counts (`In [3]:`), and their outputs:

- streams and plain text (standard error tinted), with terminal colours shown and other escape codes removed;
- images (PNG, JPEG, GIF, WebP, SVG — SVG as an image, so scripts in it never run);
- HTML outputs, such as pandas tables, sanitised: scripts, styles, frames, forms and event handlers are removed, and images load only when they are embedded in the notebook;
- Markdown and JSON outputs;
- errors with their tracebacks in colour.

Cells are drawn in batches as you scroll, so large notebooks open quickly, and very long outputs are cut with a button to show all. The **JSON** switch shows the notebook's JSON in the editor (with the [data tree](/guide/editor#json-and-yaml)); edits there show up in the notebook view. **Open as text** in the ⋯ menu opens the file as plain JSON. Notebooks cannot be run.

## Archives

Opening a `.zip` (or a format built on zip: `.jar`, `.war`, `.ear`, `.aar`, `.apk`, `.aab`, `.ipa`, `.whl`, `.nupkg`, `.vsix`, `.xpi`, `.epub`), a `.tar`, `.tar.gz` / `.tgz` / `.crate`, or a single `.gz` file shows what is inside instead of the bytes. The format is recognised from the content, so a misnamed archive still opens; `.tar.bz2`, `.tar.xz`, `.tar.zst`, `.7z` and `.rar` show in the hex view. **Open in hex view** (in the ⋯ menu) shows any archive's bytes.

- **Browse**: click a folder's arrow or double-click it; <kbd>←</kbd> and <kbd>→</kbd> close and open folders, <kbd>↑</kbd> and <kbd>↓</kbd> move, <kbd>Shift</kbd> or <kbd>Mod</kbd> + click select several entries. The filter matches anywhere in an entry's path and opens the folders on the way. Click a column to sort by it.
- **Open an entry**: double-click a file or press <kbd>Enter</kbd>. It opens read-only in a document of its own, titled `archive.zip › path/in/archive`: text in the editor with its language detected, Markdown and tables in their viewers, images, video, audio and PDFs in theirs, anything else as hex. Entries up to 32 MB open this way; extract larger ones.
- **Extract**: **Extract all…** or **Extract selected…** (also in an entry's right-click menu) unpack into a folder on the same computer or server as the archive. On this device you pick the folder; on a server you type its path (a folder named after the archive is suggested, and created if missing). Progress shows in a notification. Files that already exist are kept unless you choose **Replace** when asked.

::: info Archives are treated as untrusted

- Entries whose names would land outside the destination folder (`../`, absolute paths, drive letters) are marked with a warning and never extracted.
- Symbolic and hard links and special files are skipped, and nothing is written through a symbolic link already in the destination folder.
- Extraction stops at 100 000 entries, 4 GB per file and 8 GB in all (less for small archives that unpack to more than a thousand times their size), counting the bytes that actually come out, so a "zip bomb" stops early.
- Encrypted zip entries and compression methods other than _stored_ and _deflate_ are reported as not supported.
- Archives on servers are copied to a private temporary file on this device to be read (up to 1 GB; deleted when the vault locks).

:::

## Hex editor

Binary files open in the hex editor: offsets, bytes in hex and the same bytes as text, 16 to a row. Only the rows on screen are read, so files of any size open at once.

- **Move** with the mouse or the arrow keys, <kbd>Page Up</kbd>/<kbd>Page Down</kbd>, <kbd>Home</kbd>/<kbd>End</kbd> (row) and <kbd>Mod</kbd>+<kbd>Home</kbd>/<kbd>End</kbd> (file); hold <kbd>Shift</kbd> (or drag) to select. <kbd>Tab</kbd> switches between the hex and the text column. **Go to offset** takes decimal or `0x…` hex.
- **Data inspector**: the bar at the bottom reads the bytes at the cursor as binary, signed and unsigned 8-, 16-, 32- and 64-bit integers, 32- and 64-bit floats and a UTF-8 character; **LE**/**BE** switches the byte order.
- **Find bytes**: hex such as `de ad be ef` (also `0xDEADBEEF` or `de:ad`), or text with the hex button turned off. <kbd>Enter</kbd> selects the next match, from the cursor on, wrapping around at the end.
- **Edit** files up to 48 MB: type hex digits in the hex column or characters in the text column to overwrite bytes (the file keeps its size). <kbd>Mod</kbd>+<kbd>C</kbd> copies the selection (as hex, or as text from the text column), <kbd>Mod</kbd>+<kbd>V</kbd> overwrites from the cursor, <kbd>Mod</kbd>+<kbd>Z</kbd> and <kbd>Mod</kbd>+<kbd>Y</kbd> undo and redo. Changed bytes are highlighted; **Save** writes them safely, on this device or on a server, and **Discard changes** goes back to the file.

---

**Related:** [The editor](/guide/editor) · [Opening files](/guide/opening-files) · [Termwire as the default app for files](/guide/editor#termwire-as-the-default-app-for-files)
