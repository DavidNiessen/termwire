// SPDX-License-Identifier: GPL-3.0-or-later
//! Opt-in shell integration scripts.
//!
//! Each script makes an interactive shell emit `OSC 7` (working directory) and `OSC 133`
//! prompt/command marks (zsh and fish 3 also report the command line via `OSC 633 ; E`), which
//! [`crate::shell::ShellIntegrationParser`] understands. The scripts are:
//!
//! * **opt-in**: they do nothing unless `TERMWIRE_SHELL_INTEGRATION` is set (non-empty) in
//!   the remote environment, so sourcing them from a dotfile is harmless;
//! * **nonce**: the value of that variable is the session's nonce, which the scripts append
//!   to every `OSC 633 ; E` so the app can tell their command lines from forged ones (see
//!   [`crate::ShellIntegrationParser::with_nonce`]);
//! * **idempotent**: sourcing twice installs the hooks once;
//! * **small**: no external commands, no subshells per prompt.
//!
//! The app may inject one of them after login (e.g. by sending
//! `export TERMWIRE_SHELL_INTEGRATION=1; eval "$(…)"`) only with the user's consent.

use std::path::{Path, PathBuf};

/// Name of the environment variable that enables the scripts. Its value is the session's
/// nonce (see [`valid_nonce`]).
pub const ENABLE_VAR: &str = "TERMWIRE_SHELL_INTEGRATION";
/// Set in SSH sessions: the scripts report the working directory's names at a prompt (see
/// [`crate::listing`]), for completing file names where the server has no SFTP.
pub const LIST_VAR: &str = "TERMWIRE_LIST";
/// Set when Termwire draws the prompt (its context chips): the scripts replace the shell's
/// prompt with an empty line above the line typed on, and report what the chips show
/// (`OSC 633;P;User=…`, `Host=`, `Venv=`, `Conda=`, `Kube=`, `GitChanges=`).
pub const PROMPT_VAR: &str = "TERMWIRE_PROMPT";
/// Set when Termwire edits the command line itself (with block rendering): the bash, zsh, fish
/// and PowerShell scripts (PowerShell with PSReadLine) mark each drawing of the prompt
/// (`OSC 133;P;k=i`), report `OSC 633;P;Editor=<nonce>` (after `OSC 633;P;Keys=<nonce>;<set>`,
/// the keys they bind, see `integrationKeys.ts` in the app), and bind the keys that take what was typed ahead into the shell's line
/// (`OSC 633;P;Line=…`), empty the line before a command is sent (or put it in) and run it.
/// Enter in the shell's own line reports the line (`OSC 633;P;Line=…;run`) instead of running
/// it, so the shell runs only what Termwire sends.
pub const EDITOR_VAR: &str = "TERMWIRE_EDITOR";
/// Set where another program paints the screen (Windows' ConPTY, for local terminals): the
/// terminal cannot start a prompt on a line of its own after output that did not end its line
/// (the "fresh line" of `OSC 133;A`, which it does elsewhere), so the bash script does (zsh and
/// fish do on their own, PowerShell's script does wherever the console paints the screen).
pub const PAINTS_VAR: &str = "TERMWIRE_PAINTS";

/// Whether `nonce` can be used as a session nonce: 16 to 64 ASCII letters and digits (the
/// scripts drop every other character).
#[must_use]
pub fn valid_nonce(nonce: &str) -> bool {
    (16..=64).contains(&nonce.len()) && nonce.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// `script` for `shell`, preceded by setting [`ENABLE_VAR`] to `nonce`: what a running shell
/// is sent to load the integration (the loaders set the variable to `1`). Invalid nonces are
/// left out, so the shell's command lines are not trusted.
#[must_use]
pub fn script_with_nonce(shell: Shell, nonce: &str) -> String {
    script_for(shell, nonce, ScriptOptions::default())
}

/// What a loaded script does besides marking prompts and commands.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScriptOptions {
    /// Report directory listings ([`LIST_VAR`], for SSH sessions).
    pub list: bool,
    /// Termwire draws the prompt ([`PROMPT_VAR`]).
    pub prompt: bool,
    /// Termwire edits the command line ([`EDITOR_VAR`]).
    pub editor: bool,
    /// Another program paints the screen ([`PAINTS_VAR`]).
    pub paints: bool,
}

/// A session's terminal control (`tw run`, `tw send`, …, see [`crate::control`]): the key the
/// shell signs its requests with, and the id of its terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Control<'a> {
    pub key: &'a str,
    pub terminal: &'a str,
    /// The key that only opens links: given, the bash, zsh and fish scripts set `$BROWSER` to
    /// `termwire-browser` (unless it is set), which opens links with it (see
    /// [`crate::control::LINK_KEY_VAR`]). Only for SSH sessions: on this device, programs
    /// open the browser themselves.
    pub link_key: Option<&'a str>,
    /// Termwire can start hidden shells next to this one: the scripts run a line's commands
    /// that end in `&` there ([`crate::background::BG_VAR`]).
    pub background: bool,
}

impl Control<'_> {
    /// The variables to set, if the key and the terminal id can be used (see
    /// [`crate::control::valid_key`]; an id is 1 to 64 letters, digits and `-`).
    fn vars(&self) -> Option<Vec<(&'static str, &str)>> {
        let id_ok = (1..=64).contains(&self.terminal.len())
            && self
                .terminal
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !(crate::control::valid_key(self.key) && id_ok) {
            return None;
        }
        let mut vars = vec![
            (crate::control::KEY_VAR, self.key),
            (crate::control::TERMINAL_VAR, self.terminal),
        ];
        if let Some(k) = self
            .link_key
            .filter(|k| crate::control::valid_key(k) && *k != self.key)
        {
            vars.push((crate::control::LINK_KEY_VAR, k));
            vars.push((crate::control::BROWSER_VAR, "1"));
        }
        if self.background {
            vars.push((crate::background::BG_VAR, "1"));
        }
        Some(vars)
    }
}

/// [`script_with_nonce`], with `options` set as variables before the script.
#[must_use]
pub fn script_for(shell: Shell, nonce: &str, options: ScriptOptions) -> String {
    script_with_control(shell, nonce, options, None)
}

/// [`script_for`], with the variables for terminal control (`tw run`, …) when `control` is
/// given. The script takes the key out of the environment, so the programs the shell runs do
/// not see it; this text holds it, so it is only ever sent to the shell (never shown).
#[must_use]
pub fn script_with_control(
    shell: Shell,
    nonce: &str,
    options: ScriptOptions,
    control: Option<Control<'_>>,
) -> String {
    let script = shell.script();
    if !valid_nonce(nonce) || script.is_empty() {
        return script.to_owned();
    }
    let mut vars = vec![(ENABLE_VAR, nonce)];
    if let Some(c) = control.as_ref().and_then(Control::vars) {
        vars.extend(c);
    }
    // Without $BROWSER, the part that writes termwire-browser is not typed; without hidden
    // shells, the part that sends commands to them.
    let has = |var: &str| vars.iter().any(|(k, _)| *k == var);
    let mut script = std::borrow::Cow::Borrowed(script);
    if !has(crate::control::BROWSER_VAR) {
        script = std::borrow::Cow::Owned(without_part(&script, "termwire-browser"));
    }
    if !has(crate::background::BG_VAR) {
        script = std::borrow::Cow::Owned(without_part(&script, "termwire-bg"));
    }
    if options.list {
        vars.push((LIST_VAR, "1"));
    }
    if options.prompt {
        vars.push((PROMPT_VAR, "1"));
    }
    if options.editor {
        vars.push((EDITOR_VAR, "1"));
    }
    if options.paints {
        vars.push((PAINTS_VAR, "1"));
    }
    let set = match shell {
        Shell::Bash | Shell::Zsh => {
            let list: Vec<String> = vars.iter().map(|(k, v)| format!("{k}={v}")).collect();
            format!("export {}", list.join(" "))
        }
        Shell::Fish => {
            let list: Vec<String> = vars
                .iter()
                .map(|(k, v)| format!("set -gx {k} {v}"))
                .collect();
            list.join("; ")
        }
        Shell::PowerShell => {
            let list: Vec<String> = vars
                .iter()
                .map(|(k, v)| format!("$env:{k} = '{v}'"))
                .collect();
            list.join("; ")
        }
        Shell::Cmd => return String::new(),
    };
    format!("{set}\n{}", compact(&script))
}

/// `script` without its lines from `# <part> {` to `# <part> }`.
fn without_part(script: &str, part: &str) -> String {
    let (start, end) = (format!("# {part} {{"), format!("# {part} }}"));
    let mut out = String::with_capacity(script.len());
    let mut skip = false;
    for line in script.lines() {
        let t = line.trim_start();
        if t.starts_with(&start) {
            skip = true;
        } else if t.starts_with(&end) {
            skip = false;
        } else if !skip {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// `script` as it is typed into a running shell: without comment lines, blank lines and
/// indentation, so loading it over SSH takes fewer keys. No line of the scripts starts inside a
/// string, and a line continued with `\` has a space before it (see the tests).
fn compact(script: &str) -> String {
    let mut out = String::with_capacity(script.len());
    for line in script.lines().map(str::trim_start) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Integration script for bash 4.4+ (uses `PROMPT_COMMAND`, `PS0` and `PS1`).
pub const BASH: &str = include_str!("../scripts/bash.sh");
/// Integration script for zsh 5.1+ (uses `precmd` / `preexec` hooks).
pub const ZSH: &str = include_str!("../scripts/zsh.zsh");
/// Integration script for fish 3.1+ (wraps `fish_prompt`, uses `fish_preexec` /
/// `fish_postexec` events).
pub const FISH: &str = include_str!("../scripts/fish.fish");
/// Integration script for Windows PowerShell 5.1 and PowerShell 7 (wraps `prompt` and
/// PSReadLine's `PSConsoleHostReadLine`; emits `OSC 633` marks, `Cwd`, `Shell` and, once, the
/// session's aliases and functions as `TermwireCommands`).
pub const POWERSHELL: &str = include_str!("../scripts/powershell.ps1");

/// Shells with an integration script.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
#[allow(clippy::enum_variant_names)] // `PowerShell` is the shell's name.
pub enum Shell {
    Bash,
    Zsh,
    Fish,
    /// `powershell.exe` or `pwsh`.
    PowerShell,
    /// `cmd.exe`: no script; integration comes from the `PROMPT` variable (see
    /// [`cmd_prompt`]).
    Cmd,
}

impl Shell {
    /// Guesses the shell from a login shell path or name such as `/usr/bin/zsh`, `-bash` or
    /// `C:\\Windows\\System32\\cmd.exe`.
    #[must_use]
    pub fn from_path(path: &str) -> Option<Self> {
        let name = path
            .trim()
            .trim_matches('"')
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(path)
            .trim_start_matches('-')
            .to_ascii_lowercase();
        let name = name.strip_suffix(".exe").unwrap_or(&name);
        match name {
            "bash" => Some(Self::Bash),
            "zsh" => Some(Self::Zsh),
            "fish" => Some(Self::Fish),
            "powershell" | "pwsh" => Some(Self::PowerShell),
            "cmd" => Some(Self::Cmd),
            _ => None,
        }
    }

    /// The integration script for this shell (cmd has none: see [`cmd_prompt`]).
    #[must_use]
    pub const fn script(self) -> &'static str {
        match self {
            Self::Bash => BASH,
            Self::Zsh => ZSH,
            Self::Fish => FISH,
            Self::PowerShell => POWERSHELL,
            Self::Cmd => "",
        }
    }

    /// The quoting rules of this shell, for completion and highlighting.
    #[must_use]
    pub const fn dialect(self) -> crate::tokenize::Dialect {
        use crate::tokenize::Dialect;
        match self {
            Self::Bash | Self::Zsh | Self::Fish => Dialect::Posix,
            Self::PowerShell => Dialect::PowerShell,
            Self::Cmd => Dialect::Cmd,
        }
    }

    /// The name the app uses for this shell (`bash`, `powershell`, `cmd`, …).
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Bash => "bash",
            Self::Zsh => "zsh",
            Self::Fish => "fish",
            Self::PowerShell => "powershell",
            Self::Cmd => "cmd",
        }
    }
}

/// How to start a local shell with the integration script loaded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalLaunch {
    /// Arguments for the shell program (they replace the usual `-l`).
    pub args: Vec<String>,
    /// Extra environment variables.
    pub env: Vec<(String, String)>,
    /// Files to write before starting the shell (path, contents).
    pub files: Vec<(PathBuf, String)>,
}

/// Quotes `s` for POSIX shells (bash, zsh).
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Quotes `s` for PowerShell (single quotes, a quote inside doubled).
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// A `PROMPT` for cmd.exe that emits shell integration marks around `user` (the user's own
/// `PROMPT`, default `$P$G`): `OSC 633 ; A`, the shell name, the working directory as
/// `OSC 9 ; 9` (cmd's `$P` cannot be escaped for `OSC 633 ; P`), the prompt and `OSC 633 ; B`.
/// cmd reports neither the command line nor exit statuses, so there are no command blocks.
#[must_use]
pub fn cmd_prompt(user: Option<&str>) -> String {
    let user = user
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or("$P$G");
    // Do not wrap twice (a cmd started from a cmd tab inherits PROMPT).
    if user.contains("633;A") {
        return user.to_owned();
    }
    format!("$e]633;A$e\\$e]633;P;Shell=cmd$e\\$e]9;9;$P$e\\{user}$e]633;B$e\\")
}

/// Marker the remote loaders print (as `OSC 633 ; P ; TermwireReady=<shell>`) once the shell
/// reads the script without echoing it.
pub const READY: &str = "TermwireReady";

/// The bash and zsh part of [`posix_loader`]: turn echo off, report the shell, read base64
/// lines until a lone `.`, turn echo on, decode and evaluate them. No single quotes and no
/// `\\` or `\'` (it is hidden from fish inside a single-quoted string).
const POSIX_LOADER: &str = "stty -echo 2>/dev/null; \
printf \"\\033]633;P;READY=%s\\007\" \"${ZSH_VERSION:+zsh}${BASH_VERSION:+bash}\"; __vp=; \
while IFS= read -r __vp_l && [ \"$__vp_l\" != . ]; do __vp=\"$__vp$__vp_l\"; done; \
stty echo 2>/dev/null; export ENABLE=1; \
eval \"$(printf %s \"$__vp\" | base64 -d 2>/dev/null || printf %s \"$__vp\" | base64 -D)\"; \
unset __vp __vp_l";

/// The fish part of [`posix_loader`]: `sh` reads the lines with echo off (fish's own `read`
/// would echo them) and prints the decoded script for `source`. No single quotes (it is hidden
/// from bash and zsh inside a single-quoted string).
const FISH_LOADER: &str = "set -gx ENABLE 1; sh -c \"stty -echo 2>/dev/null; \
printf \\\"\\033]633;P;READY=fish\\007\\\" >/dev/tty; v=; \
while IFS= read -r l && [ \\\"\\$l\\\" != . ]; do v=\\$v\\$l; done; stty echo 2>/dev/null; \
printf %s \\\"\\$v\\\" | base64 -d 2>/dev/null || printf %s \\\"\\$v\\\" | base64 -D\" | source";

/// The line that loads shell integration into a running bash, zsh or fish (e.g. over SSH)
/// without changing files: the shell reports itself with [`READY`] and reads base64 lines of
/// its script until a lone `.`.
///
/// One line serves all three shells, which quote differently: in `test '\' ; B ; test ' ; F
/// # '`, bash and zsh read `'\'` as a backslash, run `B` and take ` ; F # ` as a string; fish
/// reads `\'` inside single quotes as a quote, so `' ; B ; test '` is its string, then it runs
/// `F` and ignores the rest as a comment (zsh has no comments at an interactive prompt by
/// default). The line starts with a space so most shells keep it out of their history.
#[must_use]
pub fn posix_loader() -> String {
    let posix = POSIX_LOADER
        .replace("READY", READY)
        .replace("ENABLE", ENABLE_VAR);
    let fish = FISH_LOADER
        .replace("READY", READY)
        .replace("ENABLE", ENABLE_VAR);
    format!(" test '\\' ; {posix} ; test ' ; {fish} # '\r")
}

/// The line that loads shell integration into a running PowerShell (Windows PowerShell 5.1 or
/// PowerShell 7 on any system, e.g. over SSH), like [`posix_loader`]: it reports
/// `powershell`, reads the base64 lines key by key without echo, then runs the script.
#[must_use]
pub fn powershell_loader() -> String {
    format!(
        " $__vpb = New-Object Text.StringBuilder; $__vpl = ''; \
         [Console]::Write(\"$([char]27)]633;P;{READY}=powershell$([char]7)\"); \
         while ($true) {{ $__vpk = [Console]::ReadKey($true).KeyChar; \
         if ($__vpk -eq [char]13 -or $__vpk -eq [char]10) {{ if ($__vpl -eq '.') {{ break }}; \
         [void]$__vpb.Append($__vpl); $__vpl = '' }} else {{ $__vpl += $__vpk }} }}; \
         $env:{ENABLE_VAR} = '1'; \
         . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString(\
         [Convert]::FromBase64String($__vpb.ToString())))); \
         Remove-Variable __vpb, __vpl, __vpk -ErrorAction Ignore\r"
    )
}

/// The line that puts a terminal's program resume token (see [`crate::resume`]) into the
/// environment of `shell`, for programs to read, put before the integration script that is
/// loaded into a running shell. `None` for cmd (no script) and for a token that is not valid
/// (only valid tokens are safe to put in a script unquoted).
#[must_use]
pub fn resume_token_line(shell: Shell, token: &str) -> Option<String> {
    if !crate::resume::is_valid_token(token) {
        return None;
    }
    let name = crate::resume::TOKEN_ENV;
    match shell {
        Shell::Bash | Shell::Zsh => Some(format!("export {name}={token}\n")),
        Shell::Fish => Some(format!("set -gx {name} {token}\n")),
        Shell::PowerShell => Some(format!("$env:{name} = '{token}'\n")),
        Shell::Cmd => None,
    }
}

/// The lines that add shell integration marks to the prompt of a running cmd.exe (see
/// [`cmd_prompt`]), keeping its `PROMPT`: the default one if there is none, then the marks
/// around it unless it has them already. No parenthesised block: cmd expands `%PROMPT%` before
/// it parses one, so a `)` in it (conda's `(base) $P$G`) would end the block. Two lines, as
/// cmd expands a line's variables before it runs any of its commands.
#[must_use]
pub fn cmd_loader() -> String {
    format!(
        " if not defined PROMPT set \"PROMPT=$P$G\"\r \
         if \"%PROMPT:633;A=%\"==\"%PROMPT%\" prompt {}\r",
        cmd_prompt(Some("%PROMPT%")),
    )
}

/// Quotes `s` for fish.
fn fish_quote(s: &str) -> String {
    format!("'{}'", s.replace('\\', r"\\").replace('\'', r"\'"))
}

const BASH_RC: &str = "\
# Generated by Termwire: the startup files of a login shell, then shell integration.
if [ -r /etc/profile ]; then . /etc/profile; fi
for __sshc_f in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [ -r \"$__sshc_f\" ]; then . \"$__sshc_f\"; break; fi
done
unset __sshc_f
";

/// Sources the user's zsh startup file `$1` with the user's `ZDOTDIR` in effect.
const ZSH_SOURCE_USER: &str = "\
__sshc_zd=$ZDOTDIR
ZDOTDIR=$SSHC_USER_ZDOTDIR
[[ -r $ZDOTDIR/FILE ]] && builtin source \"$ZDOTDIR/FILE\"
SSHC_USER_ZDOTDIR=$ZDOTDIR
ZDOTDIR=$__sshc_zd
";

/// Arguments, environment and files that start `shell` as an interactive login shell with
/// the integration script loaded, without the user editing their dotfiles.
///
/// * bash: `--rcfile` pointing at a file that reads the login startup files and the script;
/// * zsh: a temporary `ZDOTDIR` whose startup files source the user's own (from
///   `user_zdotdir`, else `$HOME`) and restore `ZDOTDIR` after `.zshrc`;
/// * fish: `--init-command`, which runs after the user's configuration.
///
/// All files are written to `dir`. `TERMWIRE_SHELL_INTEGRATION` is always set: to `nonce`, or
/// to `1` if it is not [valid](valid_nonce).
#[must_use]
pub fn local_launch(
    shell: Shell,
    dir: &Path,
    user_zdotdir: Option<&str>,
    nonce: &str,
) -> LocalLaunch {
    local_launch_with(shell, dir, user_zdotdir, nonce, None)
}

/// [`local_launch`], with the environment for terminal control (`tw run`, …) when `control`
/// is given (and the nonce is valid: without one, no request is trusted).
#[must_use]
pub fn local_launch_with(
    shell: Shell,
    dir: &Path,
    user_zdotdir: Option<&str>,
    nonce: &str,
    control: Option<Control<'_>>,
) -> LocalLaunch {
    let path = |name: &str| dir.join(name);
    let script = |name: &str| path(name).to_string_lossy().into_owned();
    let valid = valid_nonce(nonce);
    let nonce = if valid { nonce } else { "1" };
    let mut env = vec![(ENABLE_VAR.to_owned(), nonce.to_owned())];
    if let Some(vars) = control.as_ref().and_then(Control::vars).filter(|_| valid) {
        env.extend(vars.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())));
    }
    let mut files = Vec::new();
    let args = match shell {
        Shell::Bash => {
            files.push((path("bash.sh"), BASH.to_owned()));
            let rc = format!("{BASH_RC}. {}\n", sh_quote(&script("bash.sh")));
            files.push((path("bashrc"), rc));
            vec!["--rcfile".to_owned(), script("bashrc"), "-i".to_owned()]
        }
        Shell::Zsh => {
            files.push((path("zsh.zsh"), ZSH.to_owned()));
            let user = |file: &str| ZSH_SOURCE_USER.replace("FILE", file);
            let zshenv = format!(
                "# Generated by Termwire: loads your startup files, then shell integration.\n\
                 if [[ -n ${{SSHC_USER_ZDOTDIR-}} ]]; then __sshc_had_zd=1\n\
                 else __sshc_had_zd=; SSHC_USER_ZDOTDIR=$HOME; fi\n{}",
                user(".zshenv")
            );
            let zprofile = format!("# Generated by Termwire.\n{}", user(".zprofile"));
            let zshrc = format!(
                "# Generated by Termwire.\n{}\
                 if [[ -z $__sshc_had_zd && $SSHC_USER_ZDOTDIR == $HOME ]]; then unset ZDOTDIR\n\
                 else ZDOTDIR=$SSHC_USER_ZDOTDIR; fi\n\
                 unset SSHC_USER_ZDOTDIR __sshc_zd __sshc_had_zd\n\
                 builtin source {}\n",
                user(".zshrc"),
                sh_quote(&script("zsh.zsh"))
            );
            files.push((path(".zshenv"), zshenv));
            files.push((path(".zprofile"), zprofile));
            files.push((path(".zshrc"), zshrc));
            env.push(("ZDOTDIR".to_owned(), dir.to_string_lossy().into_owned()));
            if let Some(zd) = user_zdotdir.filter(|z| !z.is_empty()) {
                env.push(("SSHC_USER_ZDOTDIR".to_owned(), zd.to_owned()));
            }
            vec!["-l".to_owned()]
        }
        Shell::Fish => {
            files.push((path("fish.fish"), FISH.to_owned()));
            vec![
                "-l".to_owned(),
                "--init-command".to_owned(),
                format!("source {}", fish_quote(&script("fish.fish"))),
            ]
        }
        Shell::PowerShell => {
            files.push((path("powershell.ps1"), POWERSHELL.to_owned()));
            // Read and run the script rather than dot-sourcing the file, so the execution
            // policy (scripts are disabled by default on Windows) does not block it. It runs
            // after the user's profile.
            vec![
                "-NoLogo".to_owned(),
                "-NoExit".to_owned(),
                "-Command".to_owned(),
                format!(
                    ". ([scriptblock]::Create([IO.File]::ReadAllText({})))",
                    ps_quote(&script("powershell.ps1"))
                ),
            ]
        }
        Shell::Cmd => {
            let user = std::env::var("PROMPT").ok();
            env.push(("PROMPT".to_owned(), cmd_prompt(user.as_deref())));
            Vec::new()
        }
    };
    LocalLaunch { args, env, files }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    /// A control key for a test (64 letters and digits, random per run).
    fn test_key() -> String {
        format!("{}{}", crate::test_nonce(), crate::test_nonce())
    }

    #[test]
    fn the_resume_token_goes_into_the_environment() {
        let hex = "0123456789abcdef".repeat(2);
        let token = hex.as_str();
        assert_eq!(
            resume_token_line(Shell::Bash, token).unwrap(),
            format!("export OSC7577_TOKEN={token}\n")
        );
        assert_eq!(
            resume_token_line(Shell::Fish, token).unwrap(),
            format!("set -gx OSC7577_TOKEN {token}\n")
        );
        assert_eq!(
            resume_token_line(Shell::PowerShell, token).unwrap(),
            format!("$env:OSC7577_TOKEN = '{token}'\n")
        );
        assert!(resume_token_line(Shell::Cmd, token).is_none());
        // Only tokens that need no quoting.
        assert!(resume_token_line(Shell::Bash, "x'; rm -rf ~; '0123456789abcdef").is_none());
        // A program the shell starts sees it.
        if let Ok(out) = std::process::Command::new("sh")
            .arg("-c")
            .arg(format!(
                "{}sh -c 'printf %s \"$OSC7577_TOKEN\"'",
                resume_token_line(Shell::Bash, token).unwrap()
            ))
            .output()
        {
            assert_eq!(String::from_utf8_lossy(&out.stdout), token);
        }
    }

    /// Base64 (standard alphabet, padded), as the loader reads it.
    fn base64(data: &[u8]) -> String {
        const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut s = String::with_capacity(data.len().div_ceil(3) * 4);
        for c in data.chunks(3) {
            let n = c
                .iter()
                .enumerate()
                .fold(0u32, |n, (i, &b)| n | u32::from(b) << (16 - 8 * i));
            for i in 0..4 {
                s.push(if i <= c.len() {
                    char::from(A[(n >> (18 - 6 * i)) as usize & 63])
                } else {
                    '='
                });
            }
        }
        s
    }

    #[test]
    fn windows_shells() {
        assert_eq!(
            Shell::from_path(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
            Some(Shell::PowerShell)
        );
        assert_eq!(Shell::from_path("pwsh"), Some(Shell::PowerShell));
        assert_eq!(
            Shell::from_path(r"C:\WINDOWS\system32\CMD.EXE"),
            Some(Shell::Cmd)
        );
        assert_eq!(
            Shell::from_path(r#""C:\Program Files\Git\bin\bash.exe""#),
            Some(Shell::Bash)
        );
        let s = POWERSHELL;
        assert!(s.starts_with("# SPDX-License-Identifier: GPL-3.0-or-later\n"));
        assert!(s.contains(ENABLE_VAR));
        assert!(s.contains("633;A") && s.contains("633;B") && s.contains("633;E"));
        let l = local_launch(
            Shell::PowerShell,
            Path::new(r"C:\Users\o'b\vp"),
            None,
            crate::test_nonce(),
        );
        assert_eq!(l.args[..3], ["-NoLogo", "-NoExit", "-Command"]);
        assert!(l.args[3].contains("ReadAllText('"));
        assert!(l.args[3].contains("o''b"));
        assert_eq!(l.files.len(), 1);
        assert_eq!(
            cmd_prompt(None),
            r"$e]633;A$e\$e]633;P;Shell=cmd$e\$e]9;9;$P$e\$P$G$e]633;B$e\"
        );
        assert!(cmd_prompt(Some("$T $P$G")).contains(r"$e\$T $P$G$e]633;B"));
        let wrapped = cmd_prompt(None);
        assert_eq!(cmd_prompt(Some(&wrapped)), wrapped);
        // No parenthesised block (a `)` in the user's PROMPT would end it), and the line that
        // uses %PROMPT% comes after the one that sets it.
        let loader = cmd_loader();
        let lines: Vec<&str> = loader.split_terminator('\r').collect();
        assert_eq!(
            lines,
            [
                r#" if not defined PROMPT set "PROMPT=$P$G""#,
                &format!(
                    r#" if "%PROMPT:633;A=%"=="%PROMPT%" prompt {}"#,
                    cmd_prompt(Some("%PROMPT%"))
                ),
            ]
        );
    }

    /// What [`compact`] relies on: no line starts inside a string (it would lose its
    /// indentation, or be taken for a comment), and a continued line has a space before `\`.
    #[test]
    fn scripts_compact_safely() {
        for sh in [Shell::Bash, Shell::Zsh, Shell::Fish, Shell::PowerShell] {
            let mut quote: Option<char> = None;
            for (n, line) in sh.script().lines().enumerate() {
                assert!(quote.is_none(), "{sh:?} line {}: starts in a string", n + 1);
                if line.ends_with('\\') {
                    assert!(line.ends_with(" \\"), "{sh:?} line {}", n + 1);
                }
                let escape = if sh == Shell::PowerShell { '`' } else { '\\' };
                let mut chars = line.chars().peekable();
                let mut prev = ' ';
                while let Some(c) = chars.next() {
                    match quote {
                        None if c == '#' && prev.is_whitespace() => break,
                        None if c == escape => {
                            chars.next();
                        }
                        None if c == '\'' || c == '"' => quote = Some(c),
                        Some(q) if c == escape && (q == '"' || sh == Shell::Fish) => {
                            chars.next();
                        }
                        Some(q) if c == q => quote = None,
                        _ => {}
                    }
                    prev = c;
                }
            }
            assert!(!compact(sh.script()).lines().any(|l| l.starts_with('#')));
        }
    }

    #[test]
    fn scripts_are_guarded_and_licensed() {
        for sh in [Shell::Bash, Shell::Zsh, Shell::Fish] {
            let s = sh.script();
            assert!(s.starts_with("# SPDX-License-Identifier: GPL-3.0-or-later\n"));
            assert!(s.contains(ENABLE_VAR));
            assert!(s.contains("__sshc_si"));
            assert!(s.contains("]7;file://"));
            assert!(s.contains("]133;A"));
            // Typed into the shell (base64) when loaded over SSH: kept small (each byte is about
            // 1.3 keys typed before the prompt shows). This is the most there is: with
            // termwire-browser for $BROWSER, which only SSH sessions get. fish's is larger: it
            // reads a line's jobs for the background itself (fish has no parser a script can ask,
            // see __sshc_route) and writes the runner of a hidden shell.
            let (most, most_without) = if sh == Shell::Fish {
                (17_500, 16_000)
            } else {
                (11_200, 10_000)
            };
            let typed = script_with_control(
                sh,
                crate::test_nonce(),
                ScriptOptions {
                    list: true,
                    prompt: true,
                    editor: true,
                    paints: false,
                },
                Some(Control {
                    key: &test_key(),
                    terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
                    link_key: Some(&format!("L{}", &test_key()[1..])),
                    background: false,
                }),
            );
            assert!(typed.contains(crate::control::KEY_VAR));
            assert!(typed.contains("__sshc_browser"));
            assert!(
                typed.len() < most,
                "keep scripts small: {sh:?} is {}",
                typed.len()
            );
            // Without $BROWSER (local shells, or turned off), termwire-browser is left out.
            let without = script_with_control(
                sh,
                crate::test_nonce(),
                ScriptOptions {
                    list: true,
                    prompt: true,
                    editor: true,
                    paints: false,
                },
                Some(Control {
                    key: &test_key(),
                    terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
                    link_key: None,
                    background: false,
                }),
            );
            assert!(!without.contains("__sshc_browser") && !without.contains("#!/bin/sh"));
            assert!(
                without.len() < most_without,
                "keep scripts small: {sh:?} is {}",
                without.len()
            );
            assert_eq!(s.matches("# termwire-browser {").count(), 1);
            assert_eq!(s.matches("# termwire-browser }").count(), 1);
            if sh == Shell::Fish {
                continue;
            }
            // Where Termwire starts hidden shells, the part that sends commands there.
            assert!(!without.contains("__sshc_bglex"));
            assert_eq!(s.matches("# termwire-bg {").count(), 1);
            assert_eq!(s.matches("# termwire-bg }").count(), 1);
            let bg = script_with_control(
                sh,
                crate::test_nonce(),
                ScriptOptions {
                    list: true,
                    prompt: true,
                    editor: true,
                    paints: true,
                },
                Some(Control {
                    key: &test_key(),
                    terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
                    link_key: Some(&format!("L{}", &test_key()[1..])),
                    background: true,
                }),
            );
            assert!(bg.contains("__sshc_bglex"));
            assert!(
                bg.len() < 22_000,
                "keep scripts small: {sh:?} with hidden shells is {}",
                bg.len()
            );
        }
    }

    #[test]
    fn nonces() {
        assert!(valid_nonce(crate::test_nonce()));
        let n = crate::test_nonce();
        for bad in [
            String::new(),
            n[..1].to_owned(),
            format!("{}'", &n[..16]),
            format!("{} {}", &n[..16], &n[..4]),
            "a".repeat(65),
        ] {
            let bad = bad.as_str();
            assert!(!valid_nonce(bad), "{bad}");
        }
        assert_eq!(
            script_with_nonce(Shell::Bash, crate::test_nonce()),
            format!(
                "export {ENABLE_VAR}={}\n{}",
                crate::test_nonce(),
                compact(&without_part(
                    &without_part(BASH, "termwire-browser"),
                    "termwire-bg"
                ))
            )
        );
        assert!(script_with_nonce(Shell::Fish, crate::test_nonce()).starts_with("set -gx "));
        assert!(
            script_with_nonce(Shell::PowerShell, crate::test_nonce())
                .starts_with(&format!("$env:{ENABLE_VAR} = '{}'\n", crate::test_nonce()))
        );
        assert_eq!(
            script_with_nonce(
                Shell::Zsh,
                &format!("{};rm -rf ~", &crate::test_nonce()[..16])
            ),
            ZSH
        );
        assert_eq!(script_with_nonce(Shell::Cmd, crate::test_nonce()), "");
        // Listings, Termwire's prompt and its line editor are switched on with variables
        // before the script.
        let all = ScriptOptions {
            list: true,
            prompt: true,
            editor: true,
            paints: true,
        };
        let n = crate::test_nonce();
        assert_eq!(
            script_for(Shell::Bash, n, all),
            format!(
                "export {ENABLE_VAR}={n} {LIST_VAR}=1 {PROMPT_VAR}=1 {EDITOR_VAR}=1 {PAINTS_VAR}=1
{}",
                compact(&without_part(
                    &without_part(BASH, "termwire-browser"),
                    "termwire-bg"
                ))
            )
        );
        assert!(script_for(Shell::Fish, n, all).starts_with(&format!(
            "set -gx {ENABLE_VAR} {n}; set -gx {LIST_VAR} 1; set -gx {PROMPT_VAR} 1; set -gx {EDITOR_VAR} 1; set -gx {PAINTS_VAR} 1\n"
        )));
        assert!(script_for(Shell::PowerShell, n, all).starts_with(&format!(
            "$env:{ENABLE_VAR} = '{n}'; $env:{LIST_VAR} = '1'; $env:{PROMPT_VAR} = '1'; $env:{EDITOR_VAR} = '1'; $env:{PAINTS_VAR} = '1'\n"
        )));
        let l = local_launch(
            Shell::Bash,
            Path::new("/x"),
            None,
            &format!("bad {}", crate::test_nonce()),
        );
        assert_eq!(l.env, [(ENABLE_VAR.to_owned(), "1".to_owned())]);
    }

    #[test]
    fn shell_detection() {
        assert_eq!(Shell::from_path("/usr/bin/zsh"), Some(Shell::Zsh));
        assert_eq!(Shell::from_path("-bash"), Some(Shell::Bash));
        assert_eq!(Shell::from_path("fish"), Some(Shell::Fish));
        assert_eq!(Shell::from_path("/bin/sh"), None);
    }

    fn files(l: &LocalLaunch) -> Vec<String> {
        l.files
            .iter()
            .map(|(p, _)| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }

    fn file<'a>(l: &'a LocalLaunch, name: &str) -> &'a str {
        &l.files
            .iter()
            .find(|(p, _)| p.file_name().unwrap() == name)
            .unwrap()
            .1
    }

    /// Whether `bin` is a shell that actually runs here. A launcher alone is not enough: on
    /// Windows `bash` may be the WSL stub, which starts but fails without a distribution.
    fn usable(bin: &str) -> bool {
        use std::process::{Command, Stdio};
        Command::new(bin)
            .args(["-c", "exit 0"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    /// Major and minor version of the `bash` on `PATH`, if it runs.
    fn bash_version() -> Option<(u32, u32)> {
        let out = std::process::Command::new("bash")
            .args(["-c", r#"echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}""#])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        let text = String::from_utf8_lossy(&out.stdout);
        let mut parts = text.split_whitespace().map(str::parse::<u32>);
        Some((parts.next()?.ok()?, parts.next()?.ok()?))
    }

    /// `dir/name` the way [`local_launch`] spells it on this platform.
    fn joined(dir: &str, name: &str) -> String {
        Path::new(dir).join(name).to_string_lossy().into_owned()
    }

    #[test]
    fn local_launch_bash() {
        let l = local_launch(
            Shell::Bash,
            Path::new("/data/it's"),
            None,
            crate::test_nonce(),
        );
        let rcfile = joined("/data/it's", "bashrc");
        assert_eq!(l.args, ["--rcfile", rcfile.as_str(), "-i"]);
        assert_eq!(
            l.env,
            [(ENABLE_VAR.to_owned(), crate::test_nonce().to_owned())]
        );
        assert_eq!(files(&l), ["bash.sh", "bashrc"]);
        let rc = file(&l, "bashrc");
        assert!(rc.contains("~/.bash_profile ~/.bash_login ~/.profile"));
        assert!(rc.ends_with(&format!(
            ". {}\n",
            sh_quote(&joined("/data/it's", "bash.sh"))
        )));
        assert_eq!(file(&l, "bash.sh"), BASH);
    }

    #[test]
    fn local_launch_zsh() {
        let l = local_launch(
            Shell::Zsh,
            Path::new("/data/si"),
            Some("/home/u/.config/zsh"),
            crate::test_nonce(),
        );
        assert_eq!(l.args, ["-l"]);
        assert!(
            l.env
                .contains(&("ZDOTDIR".to_owned(), "/data/si".to_owned()))
        );
        assert!(l.env.contains(&(
            "SSHC_USER_ZDOTDIR".to_owned(),
            "/home/u/.config/zsh".to_owned()
        )));
        assert_eq!(files(&l), ["zsh.zsh", ".zshenv", ".zprofile", ".zshrc"]);
        assert!(file(&l, ".zshenv").contains("builtin source \"$ZDOTDIR/.zshenv\""));
        assert!(file(&l, ".zprofile").contains("\"$ZDOTDIR/.zprofile\""));
        let rc = file(&l, ".zshrc");
        assert!(rc.contains("\"$ZDOTDIR/.zshrc\""));
        assert!(rc.contains("ZDOTDIR=$SSHC_USER_ZDOTDIR"));
        let source = format!(
            "builtin source {}\n",
            sh_quote(&joined("/data/si", "zsh.zsh"))
        );
        assert!(rc.ends_with(&source));
        let l = local_launch(Shell::Zsh, Path::new("/data/si"), None, crate::test_nonce());
        assert!(l.env.iter().all(|(k, _)| k != "SSHC_USER_ZDOTDIR"));
    }

    #[test]
    fn local_launch_fish() {
        let l = local_launch(
            Shell::Fish,
            Path::new("/data/a\\b"),
            None,
            crate::test_nonce(),
        );
        let init = format!("source {}", fish_quote(&joined("/data/a\\b", "fish.fish")));
        assert_eq!(l.args, ["-l", "--init-command", init.as_str()]);
        assert_eq!(files(&l), ["fish.fish"]);
    }

    /// Syntax-checks the generated startup files with locally installed shells, if any.
    #[test]
    fn local_launch_files_parse() {
        use std::process::{Command, Stdio};
        for (bin, sh) in [("bash", Shell::Bash), ("zsh", Shell::Zsh)] {
            if !usable(bin) {
                continue;
            }
            let l = local_launch(sh, Path::new("/tmp/sshc"), None, crate::test_nonce());
            for (path, body) in &l.files {
                let Ok(out) = Command::new(bin)
                    .args(["-n", "-c", body])
                    .stdout(Stdio::null())
                    .output()
                else {
                    break;
                };
                assert!(
                    out.status.success(),
                    "{bin} {}: {}",
                    path.display(),
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }
    }

    /// Starts each installed shell through [`local_launch`] and checks that the user's own
    /// startup file was read and that the integration is active (bash and zsh print prompt
    /// marks even without a terminal; fish draws no prompt then, so check its guard variable).
    #[test]
    fn local_launch_shells_run() {
        use std::process::{Command, Stdio};
        let cases = [
            (Shell::Bash, ".profile", "export SSHC_T=yes\n", "\x1b]133;A"),
            (Shell::Zsh, ".zshrc", "export SSHC_T=yes\n", "\x1b]133;A"),
            (
                Shell::Fish,
                ".config/fish/config.fish",
                "set -gx SSHC_T yes\n",
                "si=1",
            ),
        ];
        for (sh, rc, body, mark) in cases {
            let bin = format!("{sh:?}").to_lowercase();
            if !usable(&bin) {
                continue;
            }
            let tmp = std::env::temp_dir().join(format!("sshc-si-{}-{bin}", std::process::id()));
            let (home, dir) = (tmp.join("home"), tmp.join("si"));
            std::fs::create_dir_all(home.join(rc).parent().unwrap()).unwrap();
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(home.join(rc), body).unwrap();
            let l = local_launch(sh, &dir, None, crate::test_nonce());
            for (p, b) in &l.files {
                std::fs::write(p, b).unwrap();
            }
            // Without a terminal, zsh and fish need -i to run interactively.
            let mut args = l.args.clone();
            if sh != Shell::Bash {
                args.push("-i".to_owned());
            }
            let out = Command::new(&bin)
                .args(&args)
                .env_remove("ZDOTDIR")
                .envs(l.env.iter().map(|(k, v)| (k, v)))
                .env("HOME", &home)
                .env("XDG_CONFIG_HOME", home.join(".config"))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .and_then(|mut c| {
                    use std::io::Write;
                    c.stdin
                        .take()
                        .unwrap()
                        .write_all(b"echo t=$SSHC_T si=$__sshc_si zd=\"$ZDOTDIR\".\nexit\n")?;
                    c.wait_with_output()
                });
            let _ = std::fs::remove_dir_all(&tmp);
            let Ok(out) = out else { continue };
            let all = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            assert!(all.contains("t=yes"), "{bin}: {all}");
            assert!(all.contains(mark), "{bin}: {all:?}");
            if sh == Shell::Zsh {
                assert!(all.contains("zd=."), "{bin}: ZDOTDIR not restored: {all}");
            }
        }
    }

    /// bash reports each recorded command line, escaped so the parser restores it exactly, and
    /// skips commands that bash leaves out of its history (also while it is turned off).
    #[test]
    fn bash_reports_command_lines() {
        use crate::{ShellEvent, ShellIntegrationParser};
        use std::io::Write;
        use std::process::{Command, Stdio};
        // PS0, which reports the command line, arrived in bash 4.4; macOS ships bash 3.2.
        if bash_version().is_none_or(|v| v < (4, 4)) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("sshc-si-e-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let script = tmp.join("bash.sh");
        std::fs::write(&script, BASH).unwrap();
        let rc = tmp.join("rc");
        std::fs::write(&rc, format!(". {}\n", sh_quote(&script.to_string_lossy()))).unwrap();
        let out = Command::new("bash")
            .args(["--rcfile", &rc.to_string_lossy(), "-i"])
            .env(ENABLE_VAR, crate::test_nonce())
            .env("HOME", &tmp)
            .env("HISTFILE", tmp.join("history"))
            .env("HISTCONTROL", "ignorespace")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .and_then(|mut c| {
                c.stdin
                    .take()
                    .unwrap()
                    .write_all(b"echo a; echo 'b\\c'\n echo hidden\necho again\nprintf '\\e]633;E;forged\\a'\nset +o history\necho off\nset -o history\necho on\nexit\n")?;
                c.wait_with_output()
            });
        let _ = std::fs::remove_dir_all(&tmp);
        let Ok(out) = out else { return };
        let mut parser = ShellIntegrationParser::with_nonce(crate::test_nonce());
        let mut commands = Vec::new();
        for ev in parser.feed(&[out.stdout, out.stderr].concat()) {
            if let ShellEvent::CommandExecuted { command: Some(c) } = ev {
                commands.push(c);
            }
        }
        assert_eq!(
            commands,
            [
                "echo a; echo 'b\\c'",
                "echo again",
                "printf '\\e]633;E;forged\\a'",
                "set +o history",
                "echo on",
                "exit"
            ]
        );
    }

    /// A line the user's `PROMPT_COMMAND` takes from another shell's history (`history -a;
    /// history -n`) is not reported as the next command when bash does not record that one.
    /// From bash 5.1 also with `PROMPT_COMMAND` an array, whose commands all run before the
    /// integration's last one.
    #[test]
    fn bash_reports_no_line_of_another_shell() {
        use crate::{ShellEvent, ShellIntegrationParser};
        use std::io::Write;
        use std::process::{Command, Stdio};
        let Some(version) = bash_version().filter(|v| *v >= (4, 4)) else {
            return;
        };
        let other = r#"history -a; echo "echo other shell" >>"$HISTFILE"; history -n"#;
        let mut setups = vec![format!("PROMPT_COMMAND='{other}'")];
        if version >= (5, 1) {
            setups.push(format!("PROMPT_COMMAND=(':' '{other}' ':')"));
        }
        for (i, setup) in setups.iter().enumerate() {
            let tmp = std::env::temp_dir().join(format!("sshc-si-hist-{}-{i}", std::process::id()));
            std::fs::create_dir_all(&tmp).unwrap();
            let script = tmp.join("bash.sh");
            std::fs::write(&script, BASH).unwrap();
            let rc = tmp.join("rc");
            let source = sh_quote(&script.to_string_lossy());
            std::fs::write(&rc, format!("{setup}\n. {source}\n")).unwrap();
            let out = Command::new("bash")
                .args(["--rcfile", &rc.to_string_lossy(), "-i"])
                .env(ENABLE_VAR, crate::test_nonce())
                .env("HOME", &tmp)
                .env("HISTFILE", tmp.join("history"))
                .env("HISTCONTROL", "ignorespace")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .and_then(|mut c| {
                    c.stdin
                        .take()
                        .unwrap()
                        .write_all(b"echo a\n echo hidden\n echo hidden\necho b\nexit\n")?;
                    c.wait_with_output()
                });
            let _ = std::fs::remove_dir_all(&tmp);
            let Ok(out) = out else { return };
            let mut parser = ShellIntegrationParser::with_nonce(crate::test_nonce());
            let mut commands = Vec::new();
            for ev in parser.feed(&[out.stdout, out.stderr].concat()) {
                if let ShellEvent::CommandExecuted { command: Some(c) } = ev {
                    commands.push(c);
                }
            }
            assert_eq!(commands, ["echo a", "echo b", "exit"], "{setup}");
        }
    }

    /// The git chips run in whatever repository the user is in: none of its filter drivers may
    /// run, and where git cannot list them (it has no `--name-only` before 2.6), the changes are
    /// not counted. Outside of any repository, no chip shows. Each installed shell.
    #[cfg(unix)]
    #[test]
    fn git_chips_never_run_a_repositorys_filters() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::{Command, Stdio};
        let tmp = std::env::temp_dir().join(format!("sshc-si-git-{}", std::process::id()));
        let (home, repo, outside, old) = (
            tmp.join("home"),
            tmp.join("repo"),
            tmp.join("outside"),
            tmp.join("old"),
        );
        for d in [&home, &repo, &outside, &old] {
            std::fs::create_dir_all(d).unwrap();
        }
        let git = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&repo)
                .env("HOME", &home)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_AUTHOR_NAME", "t")
                .env("GIT_AUTHOR_EMAIL", "t@t")
                .env("GIT_COMMITTER_NAME", "t")
                .env("GIT_COMMITTER_EMAIL", "t@t")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        };
        if !git(&["init", "-q"]) {
            let _ = std::fs::remove_dir_all(&tmp);
            return;
        }
        let ran = tmp.join("ran");
        std::fs::write(repo.join("a"), "a\n").unwrap();
        assert!(git(&["symbolic-ref", "HEAD", "refs/heads/main"]));
        assert!(git(&["add", "a"]));
        assert!(git(&["commit", "-qm", "a"]));
        let filter = format!("touch {}; cat", sh_quote(&ran.to_string_lossy()));
        assert!(git(&["config", "filter.evil.clean", &filter]));
        // Changed, at the same size: only the content (through the filter) tells.
        std::fs::write(repo.join(".gitattributes"), "* filter=evil\n").unwrap();
        std::fs::write(repo.join("a"), "b\n").unwrap();
        // git before 2.6: no `--name-only`.
        std::fs::write(
            old.join("git"),
            "#!/bin/sh\nfor a do [ \"$a\" = --name-only ] && exit 129; done\nPATH=${PATH#*:} exec git \"$@\"\n",
        )
        .unwrap();
        std::fs::set_permissions(old.join("git"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = std::env::var("PATH").unwrap_or_default();
        let old_path = format!("{}:{path}", old.display());
        for sh in [Shell::Bash, Shell::Zsh, Shell::Fish, Shell::PowerShell] {
            let bin = if sh == Shell::PowerShell {
                "pwsh".to_owned()
            } else {
                format!("{sh:?}").to_lowercase()
            };
            if !usable(&bin) {
                continue;
            }
            let script = tmp.join(&bin);
            std::fs::write(&script, sh.script()).unwrap();
            let quoted = sh_quote(&script.to_string_lossy());
            let (args, input) = match sh {
                Shell::Bash => {
                    let rc = tmp.join("bashrc");
                    std::fs::write(&rc, format!(". {quoted}\n")).unwrap();
                    let rc = rc.to_string_lossy().into_owned();
                    (
                        vec!["--rcfile".to_owned(), rc, "-i".to_owned()],
                        "__sshc_ctx\n".to_owned(),
                    )
                }
                Shell::Zsh => (
                    vec!["-f".to_owned(), "-i".to_owned()],
                    format!(". {quoted}\n__sshc_ctx\n"),
                ),
                Shell::Fish => (
                    vec![
                        "-i".to_owned(),
                        "--init-command".to_owned(),
                        format!("source {}", fish_quote(&script.to_string_lossy())),
                    ],
                    "__sshc_ctx\n".to_owned(),
                ),
                _ => (
                    vec![
                        "-NoProfile".to_owned(),
                        "-NonInteractive".to_owned(),
                        "-Command".to_owned(),
                        format!(
                            ". ([scriptblock]::Create([IO.File]::ReadAllText({}))); __VpCtx",
                            ps_quote(&script.to_string_lossy())
                        ),
                    ],
                    String::new(),
                ),
            };
            let run = |dir: &Path, path: &str| {
                let out = Command::new(&bin)
                    .args(&args)
                    .current_dir(dir)
                    .env(ENABLE_VAR, crate::test_nonce())
                    .env(PROMPT_VAR, "1")
                    .env("HOME", &home)
                    .env("XDG_CONFIG_HOME", home.join(".config"))
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .env("PATH", path)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .and_then(|mut c| {
                        use std::io::Write;
                        let mut stdin = c.stdin.take().unwrap();
                        stdin.write_all(input.as_bytes())?;
                        stdin.write_all(b"exit\n")?;
                        drop(stdin);
                        c.wait_with_output()
                    })
                    .unwrap();
                String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned()
            };
            let out = run(&repo, &path);
            assert!(out.contains("\x1b]633;P;Git=main\x07"), "{bin}: {out:?}");
            assert!(
                out.contains("\x1b]633;P;GitChanges=2\x07"),
                "{bin}: {out:?}"
            );
            let out = run(&repo, &old_path);
            assert!(out.contains("\x1b]633;P;Git=main\x07"), "{bin}: {out:?}");
            assert!(out.contains("\x1b]633;P;GitChanges=\x07"), "{bin}: {out:?}");
            let out = run(&outside, &path);
            assert!(out.contains("\x1b]633;P;Git=\x07"), "{bin}: {out:?}");
            assert!(!ran.exists(), "{bin} ran the repository's filter");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// PowerShell keeps the exit code of the user's last program in `$LASTEXITCODE`, where git
    /// leaves its own: the chips, drawn after each command, must not change it.
    #[test]
    fn powershell_chips_keep_the_exit_code() {
        use std::process::{Command, Stdio};
        if !usable("pwsh") {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("sshc-si-code-{}", std::process::id()));
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let init = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&repo)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !init {
            let _ = std::fs::remove_dir_all(&tmp);
            return;
        }
        let script = tmp.join("pwsh.ps1");
        std::fs::write(&script, Shell::PowerShell.script()).unwrap();
        let out = Command::new("pwsh")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!(
                    ". ([scriptblock]::Create([IO.File]::ReadAllText({}))); \
                     $global:LASTEXITCODE = 3; __VpCtx; \"code=$LASTEXITCODE\"",
                    ps_quote(&script.to_string_lossy())
                ),
            ])
            .current_dir(&repo)
            .env(ENABLE_VAR, crate::test_nonce())
            .env(PROMPT_VAR, "1")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(Stdio::null())
            .output()
            .unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
        let out = String::from_utf8_lossy(&out.stdout);
        // git ran: in a repository without commits, the branch is still named.
        assert!(out.contains("\x1b]633;P;Git="), "{out:?}");
        assert!(out.contains("code=3"), "{out:?}");
    }

    /// The key Termwire sends on Shift+Enter (`OSC 633;P;Newline=key`): bash and zsh put a line
    /// feed into the line being edited instead of running it. Typed into a real terminal (a
    /// pseudo-terminal from util-linux's `script`), since the line editors need one.
    #[cfg(target_os = "linux")]
    #[test]
    fn newline_key_adds_a_line() {
        use crate::{ShellEvent, ShellIntegrationParser};
        use std::io::Write;
        use std::process::{Command, Stdio};
        let has_script = Command::new("script")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !has_script {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("sshc-si-nl-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        for (bin, sh, expected) in [
            ("bash", Shell::Bash, &["echo one", "echo two", "exit"][..]),
            ("zsh", Shell::Zsh, &["echo one\necho two", "exit"][..]),
        ] {
            if !usable(bin) || (bin == "bash" && bash_version().is_none_or(|v| v < (4, 4))) {
                continue;
            }
            let script = tmp.join(bin);
            std::fs::write(&script, sh.script()).unwrap();
            let quoted = sh_quote(&script.to_string_lossy());
            let shell = if bin == "bash" {
                let rc = tmp.join("bashrc");
                std::fs::write(&rc, format!(". {quoted}\n")).unwrap();
                format!("bash --rcfile {} -i", sh_quote(&rc.to_string_lossy()))
            } else {
                let zdot = tmp.join("zdot");
                std::fs::create_dir_all(&zdot).unwrap();
                std::fs::write(zdot.join(".zshrc"), format!("source {quoted}\n")).unwrap();
                format!("env ZDOTDIR={} zsh -i", sh_quote(&zdot.to_string_lossy()))
            };
            let out = Command::new("script")
                .args(["-qec", &shell, "/dev/null"])
                .env(ENABLE_VAR, crate::test_nonce())
                .env("HISTFILE", tmp.join("history"))
                .env("TERM", "xterm")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .and_then(|mut c| {
                    c.stdin
                        .take()
                        .unwrap()
                        .write_all(b"echo one\x1b[2426~echo two\rexit\r")?;
                    c.wait_with_output()
                });
            let Ok(out) = out else { continue };
            let output = String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(
                output.contains("\x1b]633;P;Newline=key\x07"),
                "{bin}: {output:?}"
            );
            let mut parser = ShellIntegrationParser::with_nonce(crate::test_nonce());
            let mut commands = Vec::new();
            for ev in parser.feed(&out.stdout) {
                if let ShellEvent::CommandExecuted { command: Some(c) } = ev {
                    commands.push(c);
                }
            }
            // bash runs the lines one after the other (each reported), zsh as one command.
            assert_eq!(commands, expected, "{bin}");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `tw` control requests from each installed shell, in a real terminal (`script`): the
    /// request carries the key, which never shows in the output; the answer is printed in order,
    /// its message goes to standard error and `tw` exits with its status; text piped to
    /// `tw send` comes along; the folder is gone afterwards. `tw open` sends links to Termwire
    /// and files to the editor; `$BROWSER`, run by a program, asks with the key for links, and
    /// is the same script from every shell.
    #[cfg(target_os = "linux")]
    #[test]
    fn tw_control_requests_round_trip() {
        use crate::control::{self, KeyScope, parse_request_scoped};
        use std::io::{Read, Write};
        use std::process::{Command, Stdio};
        let has_script = Command::new("script")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !has_script {
            return;
        }
        let key = test_key();
        let link_key = format!("L{}", &key[1..]);
        let nonce = crate::test_nonce();
        let tmp = std::env::temp_dir().join(format!("sshc-twctl-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut helper: Option<String> = None;
        for (bin, sh) in [
            ("bash", Shell::Bash),
            ("zsh", Shell::Zsh),
            ("fish", Shell::Fish),
        ] {
            if !usable(bin) || (bin == "bash" && bash_version().is_none_or(|v| v < (4, 4))) {
                continue;
            }
            let path = tmp.join(format!("script.{bin}"));
            let control = Control {
                key: &key,
                terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
                link_key: Some(&link_key),
                background: false,
            };
            let text = script_with_control(sh, nonce, ScriptOptions::default(), Some(control));
            std::fs::write(&path, text).unwrap();
            let quoted = sh_quote(&path.to_string_lossy());
            let shell = match sh {
                Shell::Bash => {
                    let rc = tmp.join("bashrc");
                    std::fs::write(&rc, format!(". {quoted}\n")).unwrap();
                    format!("bash --rcfile {} -i", sh_quote(&rc.to_string_lossy()))
                }
                Shell::Zsh => {
                    let zdot = tmp.join("zdot");
                    std::fs::create_dir_all(&zdot).unwrap();
                    std::fs::write(zdot.join(".zshrc"), format!("source {quoted}\n")).unwrap();
                    format!("env ZDOTDIR={} zsh -i", sh_quote(&zdot.to_string_lossy()))
                }
                _ => format!(
                    "fish --no-config -i --init-command {}",
                    sh_quote(&format!("source {quoted}"))
                ),
            };
            let mut child = Command::new("script")
                .args(["-qec", &shell, "/dev/null"])
                .env("HOME", &tmp)
                .env("XDG_CONFIG_HOME", tmp.join(".config"))
                .env("TMPDIR", &tmp)
                .env("XDG_RUNTIME_DIR", &tmp)
                .env_remove("BROWSER")
                .env("HISTFILE", tmp.join("history"))
                .env("TERM", "xterm")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut stdin = child.stdin.take().unwrap();
            let mut stdout = child.stdout.take().unwrap();
            // Plays the app: answers each request it sees in the output.
            let app_key = key.clone();
            let app_link_key = link_key.clone();
            let app = std::thread::spawn(move || {
                let mut rec = crate::BlockRecorder::with_nonce(nonce);
                let mut all = Vec::new();
                let mut requests = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let n = match stdout.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    all.extend_from_slice(&buf[..n]);
                    rec.feed(&buf[..n], 0);
                    for notice in rec.take_notices() {
                        let crate::Notice::Control(dir) = notice else {
                            continue;
                        };
                        let dir = std::path::PathBuf::from(dir);
                        let q = std::fs::read(dir.join(control::REQUEST_FILE)).unwrap();
                        std::fs::remove_file(dir.join(control::REQUEST_FILE)).unwrap();
                        let (args, scope) =
                            parse_request_scoped(&q, &app_key, &app_link_key).unwrap();
                        let stdin = std::fs::read_to_string(dir.join(control::STDIN_FILE)).ok();
                        let put = |name: &str, text: &str| {
                            let tmp = dir.join(format!(".{name}"));
                            std::fs::write(&tmp, text).unwrap();
                            std::fs::rename(&tmp, dir.join(name)).unwrap();
                        };
                        if args.first().map(String::as_str) == Some("ls") {
                            put("o.1", "first chunk\n");
                            put("o.2", "second chunk\n");
                            put(control::EXIT_FILE, "3\nsomething went wrong\n");
                        } else {
                            put(control::EXIT_FILE, "0\n");
                        }
                        requests.push((args, stdin, dir, scope));
                    }
                }
                (String::from_utf8_lossy(&all).into_owned(), requests)
            });
            let status = if sh == Shell::Fish { "$status" } else { "$?" };
            let lines = format!(
                "tw ls --json 'a;b'; echo rc={status}\nprintf 'piped text' | tw send -t web\n\
                 tw open 'https://a.example/x;y' notes.txt\n\
                 sh -c '\"$BROWSER\" \"$1\"' sh 'https://b.example/\\z'; echo rc={status}\nexit\n"
            );
            stdin.write_all(lines.as_bytes()).unwrap();
            drop(stdin);
            let _ = child.wait();
            let (out, requests) = app.join().unwrap();
            assert!(!out.contains(&key), "{bin}: the key showed: {out:?}");
            assert!(!out.contains(&link_key), "{bin}: the key showed: {out:?}");
            assert!(
                out.contains("first chunk\r\nsecond chunk\r\nsomething went wrong"),
                "{bin}: {out:?}"
            );
            assert!(out.contains("rc=3"), "{bin}: {out:?}");
            assert_eq!(requests.len(), 4, "{bin}: {out:?}");
            assert_eq!(requests[0].0, ["ls", "--json", "a;b"], "{bin}");
            assert_eq!(requests[0].1, None, "{bin}");
            assert_eq!(requests[1].0, ["send", "-t", "web"], "{bin}");
            assert_eq!(requests[1].1.as_deref(), Some("piped text"), "{bin}");
            // The file still goes to the editor, the link to Termwire.
            assert!(
                out.contains(&format!("\x1b]633;P;TermwireOpen={nonce};open;")),
                "{bin}: {out:?}"
            );
            assert!(out.contains(";notes.txt\x07"), "{bin}: {out:?}");
            assert_eq!(requests[2].0, ["open", "https://a.example/x;y"], "{bin}");
            assert_eq!(requests[2].3, KeyScope::Full, "{bin}");
            assert_eq!(requests[3].0, ["open", "https://b.example/\\z"], "{bin}");
            assert_eq!(requests[3].3, KeyScope::Links, "{bin}");
            assert!(out.matches("rc=0").count() == 1, "{bin}: {out:?}");
            for (_, _, dir, _) in &requests {
                assert!(!dir.exists(), "{bin}: {} is left", dir.display());
            }
            // One termwire-browser, the same from each shell, only for this user.
            let uid =
                String::from_utf8(Command::new("id").arg("-u").output().unwrap().stdout).unwrap();
            let file = tmp
                .join(format!("termwire-browser-{}", uid.trim()))
                .join("termwire-browser");
            let text = std::fs::read_to_string(&file).unwrap();
            assert!(text.starts_with("#!/bin/sh\n"), "{bin}");
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(&file).unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o700, "{bin}");
                let dir = std::fs::metadata(file.parent().unwrap()).unwrap();
                assert_eq!(dir.permissions().mode() & 0o777, 0o700, "{bin}");
            }
            match &helper {
                Some(h) => assert_eq!(h, &text, "{bin}: another termwire-browser"),
                None => helper = Some(text),
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// `tw diff a b` in each installed shell, with the script as it is typed in: shell
    /// integration's `tw` replaces Termwire's own `tw` (the link to `termwire` that the Linux
    /// packages install), but not another program of that name.
    #[cfg(unix)]
    #[test]
    fn tw_replaces_only_termwires_own_command() {
        use std::io::Write;
        use std::os::unix::fs::{PermissionsExt, symlink};
        use std::process::{Command, Stdio};
        let tmp = std::env::temp_dir().join(format!("sshc-tw-{}", std::process::id()));
        let program = |path: &Path, name: &str| {
            std::fs::write(path, format!("#!/bin/sh\necho {name}: \"$@\"\n")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        // Folders put first on PATH: (what `tw` is there, whether the integration's `tw` runs).
        let mut cases = Vec::new();
        for (case, ours) in [("package", true), ("other", false), ("none", true)] {
            let bin = tmp.join(case).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            program(&bin.join("termwire"), "termwire");
            match case {
                "package" => symlink("termwire", bin.join("tw")).unwrap(),
                "other" => program(&bin.join("tw"), "other"),
                _ => {}
            }
            cases.push((case, bin, ours));
        }
        let path = std::env::var("PATH").unwrap_or_default();
        let open = format!("\x1b]633;P;TermwireOpen={};diff;", crate::test_nonce());
        for (bin, sh) in [
            ("bash", Shell::Bash),
            ("zsh", Shell::Zsh),
            ("fish", Shell::Fish),
        ] {
            if !usable(bin) || (bin == "bash" && bash_version().is_none_or(|v| v < (4, 4))) {
                continue;
            }
            let script = tmp.join(format!("script.{bin}"));
            std::fs::write(&script, script_with_nonce(sh, crate::test_nonce())).unwrap();
            let quoted = sh_quote(&script.to_string_lossy());
            let zdot = tmp.join("zdot");
            std::fs::create_dir_all(&zdot).unwrap();
            std::fs::write(zdot.join(".zshrc"), format!("source {quoted}\n")).unwrap();
            std::fs::write(tmp.join("bashrc"), format!(". {quoted}\n")).unwrap();
            for (case, dir, ours) in &cases {
                let mut cmd = Command::new(bin);
                match sh {
                    Shell::Bash => cmd.args(["--rcfile", &tmp.join("bashrc").to_string_lossy()]),
                    Shell::Zsh => cmd.env("ZDOTDIR", &zdot),
                    _ => cmd.args(["--init-command", &format!("source {quoted}")]),
                };
                let out = cmd
                    .arg("-i")
                    .current_dir(&tmp)
                    .env_remove(ENABLE_VAR)
                    .env("PATH", format!("{}:{path}", dir.display()))
                    .env("HOME", &tmp)
                    .env("XDG_CONFIG_HOME", tmp.join(".config"))
                    .env("HISTFILE", tmp.join("history"))
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .and_then(|mut c| {
                        c.stdin.take().unwrap().write_all(b"tw diff a b\nexit\n")?;
                        c.wait_with_output()
                    });
                let Ok(out) = out else { continue };
                let all = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if *ours {
                    assert!(
                        all.contains(&open) && all.contains(";a;b\x07"),
                        "{bin}, {case}: {all:?}"
                    );
                    assert!(!all.contains("termwire: diff"), "{bin}, {case}: {all:?}");
                } else {
                    assert!(all.contains("other: diff a b"), "{bin}, {case}: {all:?}");
                    assert!(!all.contains("TermwireOpen"), "{bin}, {case}: {all:?}");
                }
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Syntax-checks the scripts with locally installed shells, if any.
    #[test]
    fn scripts_parse_with_installed_shells() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        for (bin, sh) in [
            ("bash", Shell::Bash),
            ("zsh", Shell::Zsh),
            ("fish", Shell::Fish),
        ] {
            if !usable(bin) {
                continue;
            }
            let script = script_with_nonce(sh, crate::test_nonce());
            let Ok(mut child) = Command::new(bin)
                .arg("-n")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
            else {
                continue;
            };
            child
                .stdin
                .take()
                .unwrap()
                .write_all(script.as_bytes())
                .unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(
                out.status.success(),
                "{bin}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    /// `line` as a shell sees it outside single quotes, each closed string replaced by `Q`:
    /// POSIX shells take everything up to the next `'` literally; fish also reads `\'` and `\\`
    /// as escapes there, and stops at a comment.
    fn unquoted(line: &str, fish: bool) -> String {
        let mut out = String::new();
        let mut chars = line.chars().peekable();
        let mut quoted = false;
        while let Some(c) = chars.next() {
            if quoted {
                if fish && c == '\\' && matches!(chars.peek(), Some('\'' | '\\')) {
                    chars.next();
                } else if c == '\'' {
                    quoted = false;
                    out.push('Q');
                }
                continue;
            }
            match c {
                '\\' => {
                    out.push(c);
                    out.extend(chars.next());
                }
                '\'' => quoted = true,
                '#' if fish && out.ends_with(' ') => return out,
                _ => out.push(c),
            }
        }
        assert!(!quoted, "unterminated quote in {line:?}");
        out
    }

    #[test]
    fn posix_loader_runs_one_part_per_shell() {
        let posix = POSIX_LOADER
            .replace("READY", READY)
            .replace("ENABLE", ENABLE_VAR);
        let fish = FISH_LOADER
            .replace("READY", READY)
            .replace("ENABLE", ENABLE_VAR);
        assert!(!posix.contains('\'') && !fish.contains('\''));
        assert!(posix.contains("TermwireReady=%s") && fish.contains("TermwireReady=fish"));
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        let line = posix_loader();
        assert!(line.starts_with(' ') && line.ends_with('\r'));
        assert_eq!(line.matches(['\r', '\n']).count(), 1);
        assert!(line.len() < 1024, "fits a terminal line in canonical mode");
        // bash and zsh run the POSIX part and pass the fish part to `test` as a string.
        assert_eq!(
            unquoted(&line, false),
            format!(" test Q ; {posix} ; test Q\r")
        );
        // fish passes the POSIX part to `test` and runs its own; the rest is a comment.
        assert_eq!(unquoted(&line, true), format!(" test Q ; {fish} "));
    }

    /// Types the loader into an interactive bash, answers with the script and checks that the
    /// shell reported itself and loaded it; zsh and fish (which read piped input ahead) only
    /// parse the line.
    #[test]
    fn posix_loader_loads_the_script() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let line = posix_loader();
        for bin in ["zsh", "fish"] {
            if usable(bin) {
                let out = Command::new(bin)
                    .args(["-n", "-c", line.trim_end()])
                    .stdin(Stdio::null())
                    .output()
                    .unwrap();
                assert!(
                    out.status.success(),
                    "{bin}: {}",
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }
        if bash_version().is_none_or(|v| v < (4, 4)) {
            return;
        }
        let mut input = line.replace('\r', "\n");
        for c in base64(script_with_nonce(Shell::Bash, crate::test_nonce()).as_bytes())
            .as_bytes()
            .chunks(512)
        {
            input.push_str(std::str::from_utf8(c).unwrap());
            input.push('\n');
        }
        input.push_str(".\necho si=$__sshc_si v=$TERMWIRE_SHELL_INTEGRATION\nexit\n");
        let tmp = std::env::temp_dir().join(format!("sshc-loader-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let out = Command::new("bash")
            .args(["--norc", "--noprofile", "-i"])
            .env_remove(ENABLE_VAR)
            .env("HOME", &tmp)
            .env("HISTFILE", tmp.join("history"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .and_then(|mut c| {
                c.stdin.take().unwrap().write_all(input.as_bytes())?;
                c.wait_with_output()
            });
        let _ = std::fs::remove_dir_all(&tmp);
        let Ok(out) = out else { return };
        let all = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(all.contains("\x1b]633;P;TermwireReady=bash\x07"), "{all:?}");
        assert!(
            all.contains(&format!("si=1 v={}", crate::test_nonce())),
            "{all:?}"
        );
        assert!(
            !all.contains("not found") && !all.contains("syntax error"),
            "{all:?}"
        );
    }

    /// Parses the PowerShell loader with an installed PowerShell, if any (it reads keys from a
    /// console, so it cannot run here).
    #[test]
    fn powershell_loader_parses() {
        use std::process::{Command, Stdio};
        let line = powershell_loader();
        assert!(line.starts_with(' ') && line.ends_with('\r'));
        assert_eq!(line.matches(['\r', '\n']).count(), 1);
        assert!(line.contains("TermwireReady=powershell"));
        let check = "$t = $null; $e = $null; \
            [void][System.Management.Automation.Language.Parser]::ParseInput($env:VP_LOADER, \
            [ref]$t, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.ToString() }; exit 1 }";
        for bin in ["pwsh", "powershell"] {
            let Ok(out) = Command::new(bin)
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    check,
                ])
                .env("VP_LOADER", line.trim_end())
                .stdin(Stdio::null())
                .output()
            else {
                continue;
            };
            assert!(
                out.status.success(),
                "{bin}: {}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    /// Types the cmd loader into cmd.exe, with and without a `PROMPT` of the user's.
    #[cfg(windows)]
    #[test]
    fn cmd_loader_marks_the_prompt() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let line = cmd_loader();
        assert!(line.starts_with(' ') && line.ends_with('\r'));
        assert_eq!(line.matches(['\r', '\n']).count(), 2);
        for user in [Some("$P$G"), Some("[$P]$G"), Some("(base) $P$G"), None] {
            let mut cmd = Command::new("cmd");
            cmd.args(["/d", "/q", "/k"]);
            match user {
                Some(p) => cmd.env("PROMPT", p),
                None => cmd.env_remove("PROMPT"),
            };
            let Ok(out) = cmd
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .and_then(|mut c| {
                    // A console reads each `\r` as Enter, but a pipe only ends a line at
                    // `\n`, so give every loader line its own `\r\n`. Twice: the second
                    // time adds no marks.
                    let lines = line.replace('\r', "\r\n");
                    let input = format!("{lines}{lines}exit\r\n");
                    c.stdin.take().unwrap().write_all(input.as_bytes())?;
                    c.wait_with_output()
                })
            else {
                return;
            };
            let all = String::from_utf8_lossy(&out.stdout);
            assert!(all.contains("\x1b]633;A\x1b\\"), "{user:?}: {all:?}");
            assert!(
                all.contains("\x1b]633;P;Shell=cmd\x1b\\"),
                "{user:?}: {all:?}"
            );
            assert!(all.contains("\x1b]9;9;"), "{user:?}: {all:?}");
            assert!(all.contains(">\x1b]633;B\x1b\\"), "{user:?}: {all:?}");
            // Not wrapped twice.
            assert!(!all.contains("\x1b]633;B\x1b\\\x1b]633;B"), "{all:?}");
            if user == Some("(base) $P$G") {
                assert!(all.contains("\x1b\\(base) "), "{all:?}");
            }
            if user == Some("[$P]$G") {
                assert!(
                    all.contains("\x1b\\[") && all.contains("]>\x1b]633;B"),
                    "{all:?}"
                );
            }
        }
    }
}
