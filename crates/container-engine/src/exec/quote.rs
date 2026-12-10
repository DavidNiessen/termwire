// SPDX-License-Identifier: GPL-3.0-or-later
//! POSIX shell quoting for programs started over SSH, whose servers read every command
//! through the login shell.

/// Quotes `s` as one word for a POSIX shell (no expansion of any kind happens inside).
#[must_use]
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// `args` as a command line of quoted words.
#[must_use]
pub fn sh_words<S: AsRef<str>>(args: &[S]) -> String {
    args.iter()
        .map(|a| sh_quote(a.as_ref()))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_words() {
        assert_eq!(sh_quote(""), "''");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_words(&["a b", "$x"]), "'a b' '$x'");
    }

    #[test]
    fn quoted_words_reach_the_program_unchanged() {
        if cfg!(windows) || !std::path::Path::new("/bin/sh").exists() {
            return;
        }
        let hostile = [
            "$(echo pwned)",
            "`echo pwned`",
            "'; echo pwned; '",
            "a\nb",
            "\\'\"$HOME*",
            "-n",
        ];
        let script = format!("printf '%s\\0' {}\n", sh_words(&hostile));
        let out = std::process::Command::new("/bin/sh")
            .args(["-c", &script])
            .output()
            .expect("sh runs");
        let words: Vec<&[u8]> = out.stdout.split(|&b| b == 0).collect();
        let expected: Vec<&[u8]> = hostile.iter().map(|s| s.as_bytes()).collect();
        assert_eq!(&words[..hostile.len()], &expected[..]);
    }
}
