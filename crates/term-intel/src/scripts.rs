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
    script_for(shell, nonce, false)
}

/// [`script_with_nonce`], also reporting directory listings (`list`, for SSH sessions).
#[must_use]
pub fn script_for(shell: Shell, nonce: &str, list: bool) -> String {
    let script = shell.script();
    if !valid_nonce(nonce) || script.is_empty() {
        return script.to_owned();
    }
    let set = match shell {
        Shell::Bash | Shell::Zsh if list => {
            format!("export {ENABLE_VAR}={nonce} {LIST_VAR}=1")
        }
        Shell::Bash | Shell::Zsh => format!("export {ENABLE_VAR}={nonce}"),
        Shell::Fish if list => format!("set -gx {ENABLE_VAR} {nonce}; set -gx {LIST_VAR} 1"),
        Shell::Fish => format!("set -gx {ENABLE_VAR} {nonce}"),
        Shell::PowerShell => format!("$env:{ENABLE_VAR} = '{nonce}'"),
        Shell::Cmd => return String::new(),
    };
    format!("{set}\n{script}")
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

/// The line that adds shell integration marks to the prompt of a running cmd.exe (see
/// [`cmd_prompt`]), keeping its `PROMPT`.
#[must_use]
pub fn cmd_loader() -> String {
    format!(
        " if defined PROMPT (prompt {}) else prompt {}\r",
        cmd_prompt(Some("%PROMPT%")),
        cmd_prompt(None)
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

/// Standard base64 (for scripts sent to a remote shell, which decodes them with `base64 -d`).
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

/// Marker the SSH start command prints (`OSC 633 ; P ; TermwireHook=<shell>;<loaded>`) before
/// it starts the login shell: `<loaded>` is `1` when the shell starts with shell integration.
pub const HOOK: &str = "TermwireHook";

/// Where the start command writes the integration files (replaced on the server).
const REMOTE_DIR: &str = "@TWDIR@";

/// The command an SSH session starts with instead of the plain login shell, the way Warp's SSH
/// wrapper does it: nothing is typed into the shell, so nothing is echoed or saved in history.
///
/// It runs in `sh` (whatever the login shell is: the line has no single quotes, `!`, double
/// backslashes or newlines, so bash, zsh, fish and csh pass it on unchanged). For bash, zsh and
/// fish it writes the integration to a private temporary directory, which the shell removes
/// once it has read it, and starts the login shell with it — bash with `--rcfile` (after the
/// login startup files), zsh with a temporary `ZDOTDIR` (its startup files source the user's
/// own), fish with `--init-command`. It prints [`HOOK`] with the shell's name first. Any other
/// shell, or a server without `mktemp` or `base64`, starts as usual (`<loaded>` is `0`).
#[must_use]
pub fn ssh_start_command(nonce: &str) -> String {
    use std::fmt::Write as _;
    let nonce = if valid_nonce(nonce) { nonce } else { "1" };
    let dir = Path::new(REMOTE_DIR);
    let mut writes = String::new();
    let mut starts = String::new();
    for (name, shell) in [
        ("bash", Shell::Bash),
        ("zsh", Shell::Zsh),
        ("fish", Shell::Fish),
    ] {
        let launch = local_launch(shell, dir, None, nonce);
        let mut files = launch.files;
        // The last startup file the shell reads removes the directory.
        let cleanup = format!("command rm -rf -- \"{REMOTE_DIR}\" 2>/dev/null\n");
        if let Some(last) = files
            .iter_mut()
            .find(|(p, _)| p.ends_with("bashrc") || p.ends_with(".zshrc"))
        {
            last.1.push_str(&cleanup);
        }
        let mut write = String::new();
        for (path, content) in &files {
            let file = path
                .file_name()
                .map(|f| f.to_string_lossy().into_owned())
                .unwrap_or_default();
            // A decoder that fails still leaves `sed` succeeding: an empty file means it failed.
            _ = write!(
                write,
                "tw_dec {} > \"$tw_d/{file}\" && [ -s \"$tw_d/{file}\" ] && ",
                base64(content.as_bytes())
            );
        }
        _ = write!(writes, "{name}) {write}tw_ok=1 ;; ");
        let mut args: Vec<String> = launch
            .args
            .iter()
            .map(|a| format!("\"{}\"", a.replace(REMOTE_DIR, "$tw_d")))
            .collect();
        if shell == Shell::Fish
            && let Some(init) = args.last_mut()
        {
            // fish reads the script, then the directory goes.
            "\"source $tw_d/fish.fish; command rm -rf -- $tw_d\"".clone_into(init);
        }
        let mut env = String::new();
        for (k, v) in launch.env.iter().filter(|(k, _)| k != ENABLE_VAR) {
            _ = write!(env, "{k}=\"{}\" ", v.replace(REMOTE_DIR, "$tw_d"));
        }
        _ = write!(
            starts,
            "{name}) {env}exec \"$SHELL\" {} ;; ",
            args.join(" ")
        );
    }
    // The startup files name the directory: it is put in when they are written.
    let script = format!(
        "tw_s=${{SHELL##*/}}; tw_ok=0; \
         tw_dec() {{ {{ printf %s \"$1\" | base64 -d 2>/dev/null || printf %s \"$1\" | base64 -D 2>/dev/null; }} | sed \"s|{REMOTE_DIR}|$tw_d|g\"; }}; \
         export {ENABLE_VAR}={nonce} {LIST_VAR}=1; \
         tw_d=$(umask 077 && mktemp -d \"${{TMPDIR:-/tmp}}/termwire.XXXXXXXX\" 2>/dev/null) && \
         case $tw_s in {writes}esac; \
         [ $tw_ok = 1 ] || {{ [ -n \"$tw_d\" ] && rm -rf -- \"$tw_d\"; }}; \
         printf \"\\033]633;P;{HOOK}=%s;%s\\007\" \"$tw_s\" $tw_ok; \
         [ $tw_ok = 1 ] && case $tw_s in {starts}esac; \
         exec \"${{SHELL:-/bin/sh}}\" -l"
    );
    format!("sh -c '{script}'")
}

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
    let path = |name: &str| dir.join(name);
    let script = |name: &str| path(name).to_string_lossy().into_owned();
    let nonce = if valid_nonce(nonce) { nonce } else { "1" };
    let mut env = vec![(ENABLE_VAR.to_owned(), nonce.to_owned())];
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
            assert!(s.len() < 4096, "keep scripts small");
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
            format!("export {ENABLE_VAR}={}\n{BASH}", crate::test_nonce())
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

    /// The path of `bin` on `PATH`, if it is installed.
    fn which(bin: &str) -> Option<String> {
        let out = std::process::Command::new("sh")
            .args(["-c", &format!("command -v {bin}")])
            .output()
            .ok()?;
        let path = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        (out.status.success() && path.starts_with('/')).then_some(path)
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
    /// skips commands that bash leaves out of its history.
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
                    .write_all(b"echo a; echo 'b\\c'\n echo hidden\necho again\nprintf '\\e]633;E;forged\\a'\nexit\n")?;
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
                "exit"
            ]
        );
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

    fn base64(data: &[u8]) -> String {
        super::base64(data)
    }

    /// The SSH start command passes through any login shell unchanged and parses in each.
    #[test]
    fn ssh_start_command_is_safe_for_any_login_shell() {
        use std::process::{Command, Stdio};
        let cmd = ssh_start_command(crate::test_nonce());
        let inner = cmd
            .strip_prefix("sh -c '")
            .and_then(|c| c.strip_suffix('\''))
            .unwrap();
        // No quote, history `!`, newline or `\\` that bash, zsh, fish or csh would change.
        assert!(!inner.contains(['\'', '!', '\n', '\r']));
        assert!(!inner.contains("\\\\"));
        assert!(cmd.len() < 16 * 1024, "{} bytes", cmd.len());
        assert!(inner.contains(crate::test_nonce()) && inner.contains(HOOK));
        for bin in ["sh", "bash", "zsh", "fish"] {
            if usable(bin) {
                let script = if bin == "sh" { inner } else { cmd.as_str() };
                let out = Command::new(bin)
                    .args(["-n", "-c", script])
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
    }

    /// Runs the start command the way sshd does (`$SHELL -c …`) with bash as the login shell:
    /// it reports bash, loads the user's startup files and the integration, and leaves no files.
    #[test]
    fn ssh_start_command_starts_bash_with_integration() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let Some(bash) = which("bash") else { return };
        if bash_version().is_none_or(|v| v < (4, 4)) {
            return;
        }
        let base = std::env::temp_dir().join(format!("sshc-start-{}", std::process::id()));
        let (home, tmp) = (base.join("home"), base.join("tmp"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(home.join(".bash_profile"), "echo user-profile\n").unwrap();
        let mut child = Command::new(&bash)
            .args(["-c", &ssh_start_command(crate::test_nonce())])
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap_or_default())
            .env("HOME", &home)
            .env("SHELL", &bash)
            .env("TMPDIR", &tmp)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"echo si=$__sshc_si v=$TERMWIRE_SHELL_INTEGRATION\nexit\n")
            .unwrap();
        let out = child.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let _ = std::fs::remove_dir_all(&base);
        assert!(text.contains(&format!("{HOOK}=bash;1")), "{text}");
        assert!(text.contains("user-profile"), "{text}");
        assert!(
            text.contains(&format!("si=1 v={}", crate::test_nonce())),
            "{text}"
        );
        assert!(std::fs::read_dir(&tmp).map_or(true, |mut d| d.next().is_none()));
    }

    /// Types the loader into an interactive bash, answers with the script and checks that the
    /// shell reported itself and loaded it; zsh and fish (which read piped input ahead) only
    /// parse the line.
    #[test]
    fn posix_loader_loads_the_script() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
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
        assert_eq!(line.matches(['\r', '\n']).count(), 1);
        for user in [Some("$P$G"), Some("[$P]$G"), None] {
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
                    let input = format!("{line}\nexit\r\n");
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
            if user == Some("[$P]$G") {
                assert!(
                    all.contains("\x1b\\[") && all.contains("]>\x1b]633;B"),
                    "{all:?}"
                );
            }
        }
    }
}
