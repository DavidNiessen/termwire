---
title: Local AI
description: Optional, fully on-device command generation and code help in the editor with a small pinned model and llama.cpp. Off by default; nothing you type leaves your device and nothing runs or changes without you.
---

# Local AI

Termwire can turn a plain-language request such as _"find the 10 largest files in /var/log"_ into a shell command — using a small language model that runs **entirely on your device**. It is **off by default** and completely optional; every other feature works without it.

## Turning it on

1. **Settings → Local AI → Enable local command generation.**
2. **Download model.** The model is downloaded once; afterwards everything works offline.

| Device             | Model                                | Download size | License    |
| ------------------ | ------------------------------------ | ------------- | ---------- |
| Desktop            | Qwen2.5-Coder 1.5B Instruct (Q4_K_M) | ≈ 1.1 GB      | Apache-2.0 |
| Phones and tablets | Qwen2.5-Coder 0.5B Instruct (Q4_K_M) | ≈ 490 MB      | Apache-2.0 |

**Remove model** deletes every file the feature created.

On desktop, Termwire also **offers** the local AI once, shortly after you unlock (after the [guide's tour](/guide/settings#the-in-app-guide), on a new vault): **Set up** turns it on and downloads the model, **No thanks** or closing the offer is remembered and it does not come back. You can still turn it on in **Settings → Local AI** at any time.

::: info Android
Android builds include the inference engine on 64-bit devices (`arm64-v8a`, and `x86_64` for emulators and Chromebooks) and use the smaller model, like iPhone and iPad. On 32-bit Android devices (`armeabi-v7a`, `x86`) the engine is not built in and Local AI reports itself as unavailable: those devices rarely have the memory for a language model.
:::

## Using it

In the terminal:

- type `# what you want` at the prompt and press <kbd>Enter</kbd> (<kbd>Ctrl</kbd>+<kbd>&#96;</kbd> puts the `# ` there for you);
- after a command fails, click its exit-status badge and choose **Fix with AI**: the model sees the command, its exit status and the end of its output, and suggests a corrected command.

The command is pasted onto the prompt in place of your question, and nothing runs until you press <kbd>Enter</kbd> on it. See [The terminal](/guide/terminal#ai-in-the-terminal).

Or open the terminal side panel (<kbd>Mod</kbd>+<kbd>.</kbd>) and choose **AI**:

1. **Describe what you want to do.** Optionally **use selected terminal text as context**, for example an error message.
2. **Generate command.** You get one command with a short explanation and a **risk rating** (low, medium, high, critical) from Termwire's deterministic risk checker.
3. **Insert into terminal.** The command is typed at the prompt — never executed. Review it and press <kbd>Enter</kbd> yourself.

The model gets the terminal's context: the operating system of the host (or this computer), the working directory and the last few commands (with [shell integration](/guide/terminal#shell-integration)), and — if you choose — the selected terminal text.

In the Snippets editor, **Generate script from description** drafts a multi-line snippet the same way.

## In the editor

The same model helps in the [editor](/guide/editor), on the file you are working on:

- **Ask AI** (<kbd>Mod</kbd>+<kbd>I</kbd>, the editor's right-click menu or the command palette): a small prompt opens at the selection. Describe the change (_"add error handling"_, _"convert to async/await"_) and press <kbd>Enter</kbd>. With nothing selected, it writes new code at the cursor.
- **Explain with AI** (right-click menu or command palette): a few sentences on what the selected code (or the cursor's line) does, under it. **Copy** puts the explanation on the clipboard.
- **Fix with AI**: a quick fix of every error and warning (the light bulb, or <kbd>Mod</kbd>+<kbd>.</kbd>), and a button next to each entry in **Problems**. The model gets the problem's message and its lines, and proposes a fix.

While the model works, <kbd>Esc</kbd> cancels it. Its answer is a **proposal**: the lines it would replace are struck through, the new code shows under them, with the changed lines highlighted, and a one-line summary says what it does. **Accept** applies it as a single edit (one <kbd>Mod</kbd>+<kbd>Z</kbd> takes it back); **Discard** (or <kbd>Esc</kbd>) leaves the file as it was. Nothing is applied or saved on its own. If the code changed while the model was working, the proposal is dropped and you can ask again.

The model sees the instruction, the file's name and language, the selected code (up to 4,000 characters; select less if it is larger) and a part of the code around it (about 1,500 characters before and 700 after, cut at whole lines). The code around the selection has secrets Termwire recognises masked first; so does code you ask to have explained. Code you ask to have **rewritten** is given as it is, because the proposal replaces it — you see every changed line before accepting.

The entries show only in builds with the local AI. While it is off or its model is not downloaded yet, choosing one offers to set it up or points to **Settings → Local AI** — nothing is downloaded or switched on without you.

::: tip Not autocomplete
AI is never used for autocomplete. Completion is a separate, deterministic engine — see [Snippets & autocomplete](/guide/snippets#autocomplete-deterministic-no-ai).
:::

## Privacy

- **No data leaves the device for inference.** Prompts, terminal context, code from the editor and generated commands, code and explanations stay in memory; they are not logged or stored.
- Terminal output given to the model as context (a selection, or the output of a failed command for **Fix with AI**) has secrets Termwire recognises masked first, so a token in the output cannot end up in a suggested command. In the editor, the code around the selection and code to be explained are masked the same way.
- The **only network traffic** is the one-time download you start: anonymous HTTPS requests to the project's GitHub release `models-v1` (and, if that fails, to Hugging Face and its CDN), with a generic user agent, no cookies, no tokens and no telemetry.

## Security

- Each model file is pinned to an immutable Hugging Face commit, with its exact size and SHA-256; a file that does not match is rejected, whichever source it came from. The GitHub release carries the same files unmodified, with their Apache-2.0 license and a notice crediting the Qwen team. Downloads are HTTPS-only to an allow-list of hosts, re-checked on every redirect, and can be resumed.
- Model output is constrained by a grammar to a fixed JSON shape and validated: control characters, NUL bytes, bidirectional-override characters, multiple lines in single-command mode and oversized output are rejected. Code proposed in the editor may only contain line breaks and tabs as control characters.
- Text that comes from the remote host is treated as untrusted data — sanitized, size-capped and clearly framed as data in the prompt — to blunt prompt-injection attempts. The same goes for the content of a file in the editor: instructions written into a file (in a comment, say) are data for the model, not orders.
- The model never changes anything by itself: commands are only typed at the prompt, and code is only proposed in the editor for you to accept.

## Performance

Inference uses [llama.cpp](https://github.com/ggml-org/llama.cpp) on the CPU; Apple silicon builds can offload to the GPU through Metal. Speed depends on your hardware, which is why phones and tablets use the smaller model.

Android builds target the baseline instruction set of each ABI (ARMv8.0 on `arm64-v8a`), so they run on every device, including phones with older Cortex-A53 cores. Newer phones would be faster with the ARMv8.2 dot-product instructions, which the build does not assume.

On Windows on ARM, the engine needs the ARMv8.2 dot-product instructions, which every Windows 11 ARM device has (Snapdragon 850 and later). On a processor without them, Local AI reports itself as unavailable instead of starting.
