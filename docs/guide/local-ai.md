---
title: Local AI
description: Optional, fully on-device command generation with a small pinned model and llama.cpp. Off by default; nothing you type leaves your device and nothing runs without you.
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

::: tip Not autocomplete
AI is never used for autocomplete. Completion is a separate, deterministic engine — see [Snippets & autocomplete](/guide/snippets#autocomplete-deterministic-no-ai).
:::

## Privacy

- **No data leaves the device for inference.** Prompts, terminal context and generated commands stay in memory; they are not logged or stored.
- Terminal output given to the model as context (a selection, or the output of a failed command for **Fix with AI**) has secrets Termwire recognises masked first, so a token in the output cannot end up in a suggested command.
- The **only network traffic** is the one-time download you start: anonymous HTTPS requests to the project's GitHub release `models-v1` (and, if that fails, to Hugging Face and its CDN), with a generic user agent, no cookies, no tokens and no telemetry.

## Security

- Each model file is pinned to an immutable Hugging Face commit, with its exact size and SHA-256; a file that does not match is rejected, whichever source it came from. The GitHub release carries the same files unmodified, with their Apache-2.0 license and a notice crediting the Qwen team. Downloads are HTTPS-only to an allow-list of hosts, re-checked on every redirect, and can be resumed.
- Model output is constrained by a grammar to a fixed JSON shape and validated: control characters, NUL bytes, bidirectional-override characters, multiple lines in single-command mode and oversized output are rejected.
- Text that comes from the remote host is treated as untrusted data — sanitized, size-capped and clearly framed as data in the prompt — to blunt prompt-injection attempts.

## Performance

Inference uses [llama.cpp](https://github.com/ggml-org/llama.cpp) on the CPU; Apple silicon builds can offload to the GPU through Metal. Speed depends on your hardware, which is why phones and tablets use the smaller model.

Android builds target the baseline instruction set of each ABI (ARMv8.0 on `arm64-v8a`), so they run on every device, including phones with older Cortex-A53 cores. Newer phones would be faster with the ARMv8.2 dot-product instructions, which the build does not assume.

On Windows on ARM, the engine needs the ARMv8.2 dot-product instructions, which every Windows 11 ARM device has (Snapdragon 850 and later). On a processor without them, Local AI reports itself as unavailable instead of starting.
