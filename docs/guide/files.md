---
title: The Files tab
description: Browse files on this device, your saved hosts and open SSH sessions in one place, with thumbnails, a quick-look preview, and one click to the editor or a terminal.
---

# The Files tab

The pinned **Files** tab is a file browser for everything Termwire can reach: this device, every saved host and the SSH sessions you have open. Where [SFTP](./sftp.md) is built for moving files between two places, the Files tab is built for finding a file and doing something with it — reading it, editing it in the [editor](./editor.md) or opening a terminal next to it.

## Places

The sidebar lists:

- **This device**: your home folder and its **Desktop**, **Documents**, **Downloads**, **Pictures**, **Music** and **Videos**, and **Root (/)**.
- **Hosts**: every saved host. Choosing one connects over SFTP with the host's saved settings, as the SFTP tab does.
- **Open sessions**: the SSH sessions open in your tabs. Browsing one uses the session's own connection, so there is no second login.

On phones, where there is no sidebar, use the path bar to move around. `tw files [DIR]` in a terminal with shell integration shows that folder here — on the server for an SSH session.

## Browsing

- Navigate with double-click or <kbd>Enter</kbd>, **Back**, **Forward**, **Up one folder** (<kbd>Backspace</kbd> or <kbd>Alt</kbd>+<kbd>↑</kbd>) and the path bar.
- **Show as list** or **Show as grid**: the grid shows thumbnails of images, loaded as they scroll into view.
- **Filter** the folder by name, and toggle **Show hidden files**.
- In a git repository, changed files show their status as in the [editor](./editor.md#git): **M** modified, **A** added, **U** untracked, **D** deleted, and folders with changes get a dot.
- Select like in a desktop file manager: click, <kbd>Mod</kbd>+click, <kbd>Shift</kbd>+click, <kbd>Mod</kbd>+<kbd>A</kbd>, and the arrow keys (with <kbd>Shift</kbd> to extend).

## Quick look

Press <kbd>Space</kbd> (or the **Quick look** button) to preview the selected file beside the list: images, video, audio and PDFs in their [viewers](./editor.md#viewers), text and code highlighted, Markdown rendered, with the file's size, date and permissions. Folders show their details. The preview follows the selection, so you can arrow through a folder of screenshots or logs. Quick look needs a wide window; on smaller screens, open the file instead.

## Actions

Double-click a file to open it in the editor (or in the system's app, if **Settings → Editor → Open files with** says so). Right-click an entry, or the selection, for:

- **Open**, **Open as text**, **Open with system app**, **Open folder in editor**
- **Select for compare** and **Compare with selected**
- **New file**, **New folder**, **Rename** (<kbd>F2</kbd>), **Delete** (<kbd>Delete</kbd>)
- **Copy path**, **Open terminal here** (a local terminal, or an SSH session in that folder), **Show in SFTP**, and **Download** for files on a host

The toolbar has **New file**, **New folder**, **Refresh**, **Open terminal here** and **Open folder in editor** for the folder you are in.

Deleting asks first and never follows symbolic links. File names received from a server are checked before they are used on this device, as in [SFTP](./sftp.md#transfers).
