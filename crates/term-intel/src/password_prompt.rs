// SPDX-License-Identifier: GPL-3.0-or-later
//! Recognises a password prompt on the last line of a terminal (`[sudo] password for me:`,
//! `Password:`, `me@host's password:`, `doas (me@host) password:`), so the saved password of
//! the host can be offered — and so the core can check that one is really showing before it
//! types the password.
//!
//! New-password prompts (`New password:`, `Retype new password:`) and key passphrases are not
//! offered: the saved login password is wrong there.

/// Longest line taken for a prompt.
const MAX_PROMPT: usize = 200;

/// Words that mean the prompt wants something other than the current login password.
const NOT_LOGIN: &[&str] = &[
    "new",
    "retype",
    "re-enter",
    "reenter",
    "again",
    "confirm",
    "verify",
    "passphrase",
    "pin",
];

/// Whether `line` (the line the cursor is on, as shown) asks for a password.
#[must_use]
pub fn is_password_prompt(line: &str) -> bool {
    let line = line.trim_end();
    if line.is_empty() || line.len() > MAX_PROMPT || !line.ends_with(':') {
        return false;
    }
    let lower = line.to_lowercase();
    // The last "password" must be at the end: `password:` or `password for me:`.
    let Some(at) = lower.rfind("password") else {
        return false;
    };
    let rest = &lower[at + "password".len()..lower.len() - 1];
    let rest = rest.trim();
    let tail_ok = rest.is_empty() || (rest.starts_with("for ") && rest.len() < 80);
    if !tail_ok {
        return false;
    }
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .filter(|w| !w.is_empty())
        .collect();
    !NOT_LOGIN.iter().any(|w| words.contains(w))
}

#[cfg(test)]
mod tests {
    use super::is_password_prompt;

    #[test]
    fn recognises_login_password_prompts() {
        for p in [
            "[sudo] password for deploy: ",
            "Password:",
            "deploy@db-1's password:",
            "doas (deploy@web) password:",
            "Password for root:",
            "[sudo: authenticate] Password:",
            "Current password:",
        ] {
            assert!(is_password_prompt(p), "{p}");
        }
    }

    #[test]
    fn ignores_other_lines() {
        for p in [
            "",
            "deploy@router:~$ ",
            "password is wrong",
            "Enter passphrase for key '/home/me/.ssh/id_ed25519':",
            "New password:",
            "Retype new password:",
            "Enter PIN:",
            "Please enter your password again:",
            "Changing password for deploy.",
            "the password: field is required, and more text after it",
        ] {
            assert!(!is_password_prompt(p), "{p}");
        }
        assert!(!is_password_prompt(&format!(
            "{}password:",
            "x".repeat(300)
        )));
    }
}
