---
title: Themes & appearance
description: "Choose, edit, import and export themes for the whole app: colours, glass or flat panels, gradients, images and animated backgrounds, fonts, and the terminal's and editor's colours."
---

# Themes & appearance

A **theme** decides how all of Termwire looks: the colours of the app, the panels (frosted glass or flat), what is behind the window, the fonts, and the colours of the terminal and the editor. Everything is in **Settings → Appearance**, with a live preview at the top and a tab for each part.

The default is **Basalt**: flat charcoal panes with a violet accent, set apart by thin gaps of the window's colour, and **Basalt Light** in light mode. It follows your system's light or dark setting. If you used Termwire before Basalt and never chose a theme, you get Basalt too; a theme you chose stays.

## Choosing a theme

**Themes** lists every theme. Filter by **Dark**, **Light**, **Animated**, **Flat** or **Custom**, and click one to use it.

- **Mode**: **System** follows your computer's light or dark setting; **Dark** and **Light** keep one. Each mode has its own theme (**Dark theme**, **Light theme**). Choosing a theme that comes as a pair (Graphite and Paper, Catppuccin Mocha and Latte, …) sets both.
- Choosing a dark theme while light mode is showing (or the other way round) switches to its mode, so you see what you picked. The message that says so has **Undo**.
- The light/dark toggle of the command palette (<kbd>Mod</kbd>+<kbd>K</kbd>) switches the mode too.

Included themes:

| Kind                              | Themes                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basalt (the default)              | Basalt and Basalt Light                                                                                                                                                                                 |
| Pulse (glass over a glow)         | Iris, Glacier, Ember, Rose, Moss and Mono, each dark and light                                                                                                                                          |
| Flat (solid panels, no animation) | Graphite, Paper, Slate, Nord, Dracula, Tokyo Night and Tokyo Night Day, Catppuccin Mocha and Latte, Gruvbox Dark and Light, Solarized Dark and Light, Everforest, High Contrast and High Contrast Light |
| Animated                          | Aurora and Aurora Light (smoke), Ember Smoke, Crimson Pixel (dithered pixel smoke), Halftone Noir, Synthwave, Deep Space (starfield), Digital Rain, Constellation, Tide (contour lines), Plasma         |
| Gradients                         | Dusk, Lagoon                                                                                                                                                                                            |

Every included theme is checked for readable text: body text has a contrast of at least 7:1 with its background, secondary text 4.5:1.

## Editing a theme

Change anything in the **Colours**, **Background**, **Terminal**, **Editor** or **Fonts** tabs and it applies at once. The included themes stay as they are: your first change saves a copy, _"Basalt (custom)"_, which takes the theme's place. Rename a copy by clicking its name above the tabs; **Reset** brings back the colours of the theme it was made from. **New theme** starts from the default, and a theme's **⋯** menu has **Edit**, **Duplicate**, **Export**, **Copy as JSON** and, for your own themes, **Delete**.

### Colours and surfaces

- **Start from one colour**: pick a colour and **Generate** a whole theme around it: background, panels and text tinted with its hue, the accent and glow in it, and every text colour made readable on the background.
- Every colour of the theme can be set on its own. Text colours show their contrast with the background (green when easy to read).
- **Panels**: **Glass** lets the background show through, blurred (set **Translucency** and **Blur**); **Solid** is flat and opaque, for a quiet look and the least work for the graphics card. **Borders** and **Shadows** too.
- **Dim inactive panes** dims the panes of a [split](/guide/workspaces) that do not have the keyboard.

If your system asks for reduced transparency, or the system's web view cannot blur, panels are solid whatever the theme says.

### Background

- **Colour**: the theme's background colour.
- **Gradient**: linear, radial or conic, with an angle and up to eight colour stops.
- **Image**: any picture, scaled down to at most 2560 pixels and saved encrypted in the vault. Fill, fit or tile it, and blur and dim it so text stays readable.
- **Animated**: the **glow**, **smoke** (like the header of this site), **pixel smoke** (dithered, in a few colours), **halftone**, **contours**, **plasma**, a **synth grid**, a **starfield**, **digital rain** or a **constellation**, each in up to four colours, with **speed**, **intensity**, **scale** and, for some, **density**.
- **Vignette** darkens the edges; **film grain** adds texture. Both work over any background.
- **Keep text readable** (on by default) stops animated effects and gradients from getting as bright as the text, or, in a light theme, as dark: body text keeps a contrast of at least 4.5:1 and secondary text 3:1, wherever it lies. Turn it off to see an effect's colours exactly as chosen.

Over an animated background or a picture, cards take a tinted shade of the panel colour, the settings list sits on a panel like the cards beside it, and page and section titles get a soft outline in the background colour, so they stay readable as the picture moves.

**Motion** decides how animated backgrounds run. Every frame frosts each glass panel again, so they are drawn slowly and at a fraction of the screen's resolution: **Frame rate** is **Smooth** (about 30 frames a second), **Balanced** (15, the default) or **Saver** (6). They hold still while the window is hidden or a divider is dragged, and with **Pause when in the background**, while another window is focused. Turn **Animated background** off (or ask your system for reduced motion) and they show one still frame. Without WebGL, an effect falls back to a soft gradient in its colours.

### Terminal

- **Colour scheme**: **Theme** uses the theme's own palette, which you can **Edit colours** (all 16 ANSI colours, text, background and selection). Or choose one of the included schemes (Midnight, Daylight, Dracula, Nord, One Dark, Rosé Pine, …), drawn on its own background at the theme's minimum contrast. [Hosts, groups](/guide/hosts-and-groups#in-the-terminal) and [terminal profiles](/guide/terminal#terminal-profiles) can still choose their own.
- **Behind the text**: **Transparent** (the window's background shows through), **Tinted** (with an **Opacity**) or **Solid**. **Cursor colour** and **Minimum contrast** belong to the theme too. Text a program colours too faintly is made lighter or darker to reach the minimum contrast (4.5:1 unless the theme sets another), in the terminal and in the cards of the block view. Dim text stays fainter but keeps at least 3:1. At 1:1 every scheme's colours are drawn exactly as defined.
- **Font**, size, **line height**, **letter spacing**, cursor style and blink, and bright colours for bold text. Without a font of its own, the terminal uses the theme's monospace font.

### Editor

A preview shows a piece of code as the editor will, with every change.

- **Syntax colours**: **Start from** the terminal's colours (code looks like code in the terminal) or the app's colours. Then give any kind of code its own colour, **bold** or _italics_: comments, keywords, strings, numbers, constants, types, functions, variables, parameters, properties, tags, attributes, regular expressions, operators, punctuation and errors. Each shows its contrast with what is behind the code; **↺** lets it follow the theme again.
- **Background and highlights**: what is **behind the code** (**like the terminal**, **transparent**, **tinted** (with an opacity) or **solid**, each with a colour of its own) and the colours of the cursor, selection, current line, line numbers, indent guides, search matches and the matching bracket. Give a highlight eight digits (`#rrggbbaa`) to choose how see-through it is.
- **Bracket pairs**: colour nested pairs of brackets, in the syntax colours or six of your own.
- **Font and cursor**: the font (by default the terminal's), size, line height, ligatures, cursor style and animation.

The colours belong to the theme, so they are exported and synced with it. The rest of the editor's settings stay in **Settings → Editor**.

### Fonts

A theme has three fonts: **Interface** (everything), **Headings** (page titles and the wordmark) and **Monospace** (terminal and editor). Each can be one of the included fonts (Inter, Manrope, Archivo, JetBrains Mono), a font **installed** on your computer, or a font file you **import**. **Other…** takes any family name; Termwire says whether it can find it. Basalt uses Inter for the interface and the headings; the Pulse themes use Manrope and Archivo.

**Import font** adds `.ttf`, `.otf`, `.woff` or `.woff2` files up to 2 MB. They are saved encrypted in the vault, so they sync to your other devices and are included when you export a theme that uses them.

## Importing and exporting

**Export** (above the tabs, or in a theme's **⋯** menu) saves the theme as a `.termwire-theme.json` file, with the fonts and images it uses inside. **Copy as JSON** puts the same on the clipboard.

**Import** reads such a file; **Paste** takes its contents (or a theme as plain JSON). An imported theme is checked before it is used: unknown fields are dropped, numbers are kept in range, colours must be hex codes, and embedded files must be fonts or images of a limited size. A theme with the same name as one you have comes in as _"Name 2"_, so nothing is overwritten.

A theme file looks like this (shortened):

```json
{
  "format": "termwire-theme",
  "schema": 1,
  "theme": {
    "schema": 1,
    "id": "harbour",
    "name": "Harbour",
    "scheme": "dark",
    "colors": { "bg": "#0b1220", "text": "#e6edf7", "accent": "#4cc2ff", "…": "…" },
    "surfaces": { "style": "glass", "translucency": 1, "blur": 22, "borders": 1, "shadows": true },
    "background": {
      "kind": "animated",
      "effect": "smoke",
      "colors": ["#123a5c", "#4cc2ff"],
      "speed": 1,
      "intensity": 1,
      "scale": 1,
      "density": 0.5
    },
    "overlay": { "vignette": 0.3, "grain": 0, "readable": true },
    "fonts": { "ui": "Manrope Variable", "display": "Archivo Variable", "mono": "JetBrains Mono" },
    "terminal": {
      "palette": "pulse",
      "backdrop": "tinted",
      "opacity": 0.5,
      "cursor": null,
      "minimumContrast": 4.5
    }
  },
  "assets": {}
}
```

## Where it is stored

Your choice of themes, motion settings and your own themes are saved in the [vault](/concepts/vault), so they [sync](/guide/sync) with your other devices. A copy stays on this device so the lock screen is already in your theme before you unlock.
