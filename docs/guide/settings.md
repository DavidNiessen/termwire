---
title: Settings
description: Where to find Termwire's settings, how to search them, which settings travel with your vault to other devices, the app language, tabs and notifications, and the in-app guide.
---

# Settings

Open **Settings** from the sidebar, with <kbd>Mod</kbd>+<kbd>,</kbd>, or from the command palette (<kbd>Mod</kbd> is <kbd>⌘</kbd> on Apple devices and <kbd>Ctrl</kbd> elsewhere). On phones, Settings is a tab of its own at the bottom of the screen.

## Find a setting

The **Search settings** field at the top of the settings sidebar searches every section at once: type "font", "lock" or "bell" and only the settings whose name or description matches stay visible, grouped by section. <kbd>Esc</kbd> clears the search.

## The sections

| Section           | What you set there                                                                                                                                          | Details                                                                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Appearance**    | Themes, colours, fonts, backgrounds, glass, pane dimming                                                                                                    | [Themes & appearance](/guide/appearance)                                                                                                                                                          |
| **Terminal**      | Suggestions, command blocks, prompt, cursor, scrollback, profiles, detected ports, output highlighting, tmux, paste guard, quick terminal, default terminal | [The terminal](/guide/terminal), [Quick terminal](/guide/terminal#quick-terminal), [Command blocks](/guide/command-blocks), [Detected ports](/guide/port-forwarding#ports-detected-in-a-terminal) |
| **Editor**        | Font, tabs and indentation, auto save, Vim or IntelliJ keys, file names in terminals, file associations, language servers                                   | [The editor](/guide/editor)                                                                                                                                                                       |
| **General**       | Language, reopening tabs, tab titles, notifications, the bell                                                                                               | [below](#general)                                                                                                                                                                                 |
| **Shortcuts**     | Every keyboard shortcut, key sequences and the leader key, and changing them                                                                                | [Keyboard shortcuts](/guide/keyboard-shortcuts)                                                                                                                                                   |
| **Local AI**      | The on-device model for turning plain language into commands                                                                                                | [Local AI](/guide/local-ai)                                                                                                                                                                       |
| **AI agents**     | Letting AI tools work with your hosts over MCP, `tw` control terminals, and links from terminals, with your approval                                        | [AI agents](/guide/ai-agents), [Scripting terminals with tw](/guide/scripting-terminals)                                                                                                          |
| **Security**      | Unlock methods, auto-lock, recovery codes, session logs, vault key rotation, deleting the vault                                                             | [The vault](/concepts/vault)                                                                                                                                                                      |
| **Sync & backup** | Sync targets, pairing a device, encrypted backups                                                                                                           | [Sync, backup & pairing](/guide/sync)                                                                                                                                                             |
| **Guide**         | The in-app tour                                                                                                                                             | [below](#the-in-app-guide)                                                                                                                                                                        |
| **About**         | Version, updates, source code                                                                                                                               |                                                                                                                                                                                                   |

## Which settings travel to your other devices

Settings are stored encrypted in your vault. Most of them are part of the vault itself, so they [sync](/guide/sync) to your other devices with everything else: appearance, terminal and editor settings, shortcuts, security preferences such as the auto-lock time.

Some belong to one device and never leave it:

- the **language** of the app;
- **unlock methods** (master password, Windows Hello / Touch ID, PIN, security keys);
- **terminal profiles** (the shells installed on this computer) and installed **language servers**;
- the **quick terminal**: whether it is on, its shortcut, screen and profile, and where you moved it and how you sized it (kept outside the vault, so the shortcut works while Termwire is locked);
- the **tabs to reopen** with their saved output and the programs to resume in them;
- the credentials of this device's **sync targets**.

## General

- **Language**: English or German. By default Termwire follows your system's language.
- **Reopen tabs on start**: after you unlock, the terminal tabs and splits that were open come back. With **Keep their output**, each reopened terminal also shows the blocks of its last session (the newest 5000 lines) above the new one, under a "Restored from the session of …" line. With **Resume programs** (on by default), a reopened terminal also starts the program that was running in it again, if the program supports it, and **Ask before resuming** asks first (see [Resume programs](/guide/terminal#resume-programs)). All of it is kept encrypted in this device's vault.
- **Keep local terminals running when Termwire closes** (desktop, under **Reopen tabs on start**; on by default): local terminals keep running in the background while Termwire is closed, being updated or the vault is locked, and reopened tabs attach to them again. **Background terminals** lists them, to open one in a tab or end it. See [Background terminals](/guide/terminal#background-terminals).
- **Tab title**: what a terminal tab is called: the host or profile name, the working directory, the title the shell sets, or the running program. A tab you renamed keeps its name.
- **Program status on tabs**: shows what programs such as coding agents and builds report with `OSC 7501` or `OSC 9;4` (working, needs you, done, failed) on tabs and pane headers, and the terminals that need you. See [Program status](/guide/program-status).
- **Notifications from programs**: lets programs raise a notification with `OSC 9` or `OSC 777`, such as `printf '\e]9;Build done\a'`.
- **Notify when a program needs you**: when a program in a terminal you are not looking at waits for a permission, an answer or a sign-in.
- **Notify when a program is done**: when a program in a terminal you are not looking at reports that it finished or failed.
- **Notify when long commands finish**: when a command that ran at least this many seconds finishes while you are in another tab or app. `0` turns it off.
- **Bell**: a flash, a sound or nothing when a program rings the terminal bell.

## The in-app guide

Termwire shows a short tour the first time you unlock a new vault: what the vault is, how to get it onto another device, and the features that are easy to miss, such as [`tw`](/guide/opening-files) and [background jobs](/guide/background-jobs). A vault that is already in use gets a short notice with an **Open guide** button instead.

To see it again, open **Settings → Guide**: **Take the tour** starts from the beginning, and each chapter can be opened on its own. The command palette has **Open the guide** too. In the tour, **Next** / **Back** or <kbd>←</kbd> / <kbd>→</kbd> move between chapters, and each chapter has a button that takes you where it happens and a link to [the basics](/basics/) in these docs.
