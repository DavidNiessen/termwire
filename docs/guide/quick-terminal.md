---
title: Quick terminal
description: 'A terminal on a system-wide shortcut (a drop-down or hotkey terminal): press the keys in any app and it appears, press them again and it hides, with its shell still running. Set it up, move and resize it, and use it on Wayland.'
---

# Quick terminal

On Windows, macOS and Linux, the quick terminal appears when you press a shortcut, over whatever app you are in, and hides again when you press it once more. Its shell keeps running while it is hidden, so you come back to the same prompt, output and working directory. It is the terminal for a quick `git status`, a calculation or a look at a log, without switching to Termwire's window and finding the right tab.

It is on from the start: press <kbd>Ctrl</kbd>+<kbd>Space</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Linux and <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on macOS, in any app. The quick terminal appears in the middle of the screen; press the same keys again to hide it, or <kbd>Esc</kbd> at an empty prompt.

Change the shortcut, or reset it to the default, in **Settings → Shortcuts → Quick terminal**; turn the quick terminal off in **Settings → Terminal → Quick terminal** (or search for "quick" in Settings). The **Quick terminal** chapter of the [guide](/basics/tips#open-the-guide-again) has the same switch and shortcut.

On a Wayland session, Termwire cannot register the shortcut itself: bind a key to `termwire --toggle-quick` in your desktop's settings; see [Wayland and other launchers](#wayland-and-other-launchers). If you turned the quick terminal off before it was on by default, it stays off until you turn it on.

## Choose a shortcut

The shortcut is in **Settings → Shortcuts → Quick terminal**; **Settings → Terminal → Quick terminal** shows it, with a button that leads there. To pick another one, press **Change**, then the keys. A shortcut that works in every app needs <kbd>Ctrl</kbd>, <kbd>Alt</kbd> or <kbd>⌘</kbd> / <kbd>Win</kbd> / <kbd>Super</kbd> with a key, such as <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>; a function key such as <kbd>F12</kbd> also works on its own.

- Keys every app needs (copy, paste, switching apps, quitting) are refused.
- If another app or the system already has the shortcut (the default one too), Termwire says so and keeps nothing registered: pick another one.
- If Termwire uses the same keys for one of its own actions, the setting tells you; while the quick terminal has them, they show and hide it instead.
- **×** removes the shortcut (the quick terminal then stays on, for [`termwire --toggle-quick`](#wayland-and-other-launchers)).
- **↺ Reset to default** goes back to the default shortcut. Recording the default keys does the same. Until you pick your own, the shortcut follows Termwire's default, also if a later version changes it.

### The default shortcut

The default is a <kbd>Space</kbd> chord, like the shortcut that opens a launcher, chosen so that the system does not use it:

| System  | Default                                           | Why not another one                                                                                                                                                                                                                                                                                                                                                                                             |
| ------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows | <kbd>Ctrl</kbd>+<kbd>Space</kbd>                  | <kbd>Alt</kbd>+<kbd>Space</kbd> opens the window menu and <kbd>Win</kbd>+<kbd>Space</kbd> switches the keyboard layout.                                                                                                                                                                                                                                                                                         |
| macOS   | <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd>        | <kbd>⌘</kbd>+<kbd>Space</kbd> is Spotlight, <kbd>⌃</kbd>+<kbd>Space</kbd> and <kbd>⌃</kbd>+<kbd>⌥</kbd>+<kbd>Space</kbd> switch the input source, <kbd>⌃</kbd>+<kbd>⌘</kbd>+<kbd>Space</kbd> shows emoji, <kbd>⌥</kbd>+<kbd>⌘</kbd>+<kbd>Space</kbd> searches in Finder, <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>Space</kbd> asks Siri, and <kbd>⌥</kbd>+<kbd>Space</kbd> is the usual key of launchers such as Raycast. |
| Linux   | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> | <kbd>Super</kbd>+<kbd>Space</kbd> and <kbd>Ctrl</kbd>+<kbd>Space</kbd> switch or start input methods (GNOME, IBus, Fcitx), and <kbd>Alt</kbd>+<kbd>Space</kbd> opens the window menu.                                                                                                                                                                                                                           |

While the quick terminal has these keys, other apps do not get them: editors use them for completion or parameter hints, and office apps for a non-breaking space. On Windows, Termwire's own **Show suggestions** (<kbd>Ctrl</kbd>+<kbd>Space</kbd>) shows and hides the quick terminal instead; <kbd>Tab</kbd> still opens the suggestions. On Windows with a Chinese input method that turns on and off with <kbd>Ctrl</kbd>+<kbd>Space</kbd>, Termwire says the shortcut is taken: pick another one.

If you used the quick terminal in an earlier version without recording a shortcut, or kept the earlier default <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>`</kbd>, you get the new default; a shortcut you recorded yourself stays.

The command palette's **Show quick terminal** opens it too, and the shortcut is listed under [Keyboard shortcuts](/guide/keyboard-shortcuts#app).

## Move and resize it

It first appears centred on the screen. Drag the bar along its top to move it, and its edges or corners to resize it; it comes back there the next time, also after a restart. **Reset to centre** (**Settings → Terminal → Quick terminal → Position and size**) forgets where you moved it and how you sized it.

It always stays wholly on a screen: it cannot be dragged or resized past the edge of the screen, the taskbar, the dock or the menu bar, and when a screen is unplugged or changes its resolution or scaling, it moves back onto one (at the same size, unless the screen is too small for it), so its bar is always within reach.

## Settings

All of them are in **Settings → Terminal → Quick terminal**, except the shortcut, which is changed in **Settings → Shortcuts**:

| Setting                      | What it does                                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Quick terminal**           | Turns it on or off (on by default).                                                                                                                                                                                                   |
| **Shortcut**                 | The keys that show and hide it, in every app; **Change in Shortcuts** leads to where you change it. See [Choose a shortcut](#choose-a-shortcut).                                                                                      |
| **Screen**                   | The one you last moved it to (the default), the one with the mouse pointer, or the main screen. On another screen it keeps its size and its spot on the screen.                                                                       |
| **Position and size**        | **Reset to centre** puts it back in the middle, at its first size.                                                                                                                                                                    |
| **Hide when it loses focus** | Clicking another window hides it, as the shortcut does.                                                                                                                                                                               |
| **Hide with Esc**            | <kbd>Esc</kbd> at an empty prompt hides it (on by default). Programs such as vim or less, and a command you are typing, still get <kbd>Esc</kbd>; it needs [shell integration](/guide/shell-integration) to know the prompt is empty. |
| **Profile**                  | The [terminal profile](/guide/terminal#terminal-profiles) it starts. A change applies the next time its shell starts.                                                                                                                 |

These settings belong to this device and are kept outside the vault, so they are not synced, and the shortcut works while Termwire is locked. The **Profile** is the exception: profiles belong to the vault, so the choice is kept with them, in the vault, on this device only (each vault on the device has its own).

## Its shell

- When the shell exits (`exit` or <kbd>Ctrl</kbd>+<kbd>D</kbd>), the quick terminal hides; the next time it opens, a new shell starts.
- It comes up alone: Termwire's other windows stay where they are, behind the app you are in. When it hides, that app gets the focus back. On macOS it also appears over apps in full screen.
- While Termwire is locked, the quick terminal shows **Unlock**, which opens the main window to unlock, and the shell starts once the vault is open. Locking the vault, by hand or with auto-lock, ends the quick terminal's shell like every other session. Typing in the quick terminal counts as activity for auto-lock.
- Unlike other local terminals, it does not keep running as a [background terminal](/guide/background-terminals) when you quit Termwire: it starts a new shell each time Termwire starts.

## Wayland and other launchers

Wayland does not let an app listen for keys in other apps, so on a Wayland session Termwire cannot register the shortcut itself. Instead, add a custom shortcut in your desktop's settings that runs:

```sh
termwire --toggle-quick
```

In GNOME this is **Settings → Keyboard → View and Customize Shortcuts → Custom Shortcuts**; in KDE Plasma **System Settings → Shortcuts → Add New → Command or Script**. **Settings → Shortcuts → Quick terminal** shows this command with a copy button.

The same command works everywhere else too, for example from a launcher or a window manager's key bindings (on macOS: `open -n -a Termwire --args --toggle-quick`). It shows or hides the quick terminal in the running app, and starts Termwire if it is not running; the quick terminal must be turned on.

Wayland also does not let apps choose where their windows go: your desktop places the quick terminal, and keeps it on screen. You still move it by its bar and resize it from its edges, and it keeps its size.

## Related

- [Keyboard shortcuts](/guide/keyboard-shortcuts): Termwire's own shortcuts, key sequences and the leader key.
- [Default terminal](/guide/default-terminal): open Termwire from other programs and the file manager.
- [App isolation](/security/app-isolation): why the quick terminal's window cannot register keys or move itself.
