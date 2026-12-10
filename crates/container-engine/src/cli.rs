// SPDX-License-Identifier: GPL-3.0-or-later
//! The command lines (as argument vectors) that open a shell, show the logs of or run a
//! program in a container, for `docker`, `podman` and `kubectl`.

use crate::model::{ContainerRef, Runtime};

/// Picks the best shell the container has: bash, zsh, ash, then sh, each as a login shell
/// (so `/etc/profile` sets `PATH` and the prompt, as for an SSH login).
pub const PICK_SHELL: &str = "for s in bash zsh ash sh; do \
     command -v \"$s\" >/dev/null 2>&1 && exec \"$s\" -l; \
     done; \
     echo 'This container has no shell (bash, zsh, ash or sh).' >&2; exit 127";

/// Why a [`ContainerRef`] (sent by the UI, restored from a saved tab) is refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("invalid container reference: {0}")]
pub struct InvalidRef(pub &'static str);

fn plain(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && !s.contains(['\0', '\n', '\r'])
}

impl ContainerRef {
    /// Checks every word that ends up on a command line: none is empty, starts with `-` (it
    /// would be read as an option) or holds a NUL or a line break.
    pub fn validate(&self) -> Result<(), InvalidRef> {
        if !plain(&self.target) {
            return Err(InvalidRef("target"));
        }
        let optional = [
            (&self.context, "context"),
            (&self.namespace, "namespace"),
            (&self.container, "container"),
            (&self.user, "user"),
        ];
        for (value, what) in optional {
            if value.as_deref().is_some_and(|v| !plain(v)) {
                return Err(InvalidRef(what));
            }
        }
        if self.runtime == Runtime::Kubernetes && self.namespace.is_none() {
            return Err(InvalidRef("namespace"));
        }
        if self.runtime != Runtime::Kubernetes
            && (self.context.is_some() || self.namespace.is_some() || self.container.is_some())
        {
            return Err(InvalidRef("runtime"));
        }
        Ok(())
    }
}

/// The words that start a runtime's tool: `docker`, `sudo -n docker`, `kubectl --context c`.
#[must_use]
pub fn tool(runtime: Runtime, sudo: bool, context: Option<&str>) -> Vec<String> {
    let mut words = Vec::new();
    if sudo && runtime != Runtime::Kubernetes {
        words.extend(["sudo".to_owned(), "-n".to_owned()]);
    }
    words.push(runtime.program().to_owned());
    if runtime == Runtime::Kubernetes
        && let Some(c) = context
    {
        words.extend(["--context".to_owned(), c.to_owned()]);
    }
    words
}

fn tool_for(r: &ContainerRef) -> Vec<String> {
    tool(r.runtime, r.sudo, r.context.as_deref())
}

/// `exec` with `flags` up to the container, after which the program's words follow.
fn exec_words(r: &ContainerRef, flags: &str, env: &[(String, String)]) -> Vec<String> {
    let mut w = tool_for(r);
    w.push("exec".into());
    w.push(flags.into());
    match r.runtime {
        Runtime::Docker | Runtime::Podman => {
            for (k, v) in env {
                w.extend(["-e".to_owned(), format!("{k}={v}")]);
            }
            if let Some(u) = &r.user {
                w.extend(["-u".to_owned(), u.clone()]);
            }
            w.extend(["--".to_owned(), r.target.clone()]);
        }
        Runtime::Kubernetes => {
            w.extend([
                "-n".to_owned(),
                r.namespace.clone().unwrap_or_default(),
                r.target.clone(),
            ]);
            if let Some(c) = &r.container {
                w.extend(["-c".to_owned(), c.clone()]);
            }
            w.push("--".into());
            // `kubectl exec` passes no environment: `env` sets it in the container.
            if !env.is_empty() {
                w.push("env".into());
                w.extend(env.iter().map(|(k, v)| format!("{k}={v}")));
            }
        }
    }
    w
}

/// The words in front of a program that run it in the container without a terminal, its
/// stdin open (for [`crate::exec::Prefixed`]). Kubernetes cannot choose the user.
#[must_use]
pub fn exec_prefix(r: &ContainerRef) -> Vec<String> {
    exec_words(r, "-i", &[])
}

/// What an interactive shell in a container gets.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShellOptions {
    /// Environment variables (`TERM`, shell integration).
    pub env: Vec<(String, String)>,
    /// The shell to run; `None`: the best one the container has ([`PICK_SHELL`]).
    pub shell: Option<String>,
}

/// Checks a shell the user asked for (`bash`, `/bin/zsh`): one program, no options or
/// arguments, as it becomes a word of the command line.
///
/// # Errors
///
/// When it is empty, starts with `-`, or holds white space or control characters.
pub fn check_shell(shell: &str) -> Result<(), InvalidRef> {
    if plain(shell) && !shell.chars().any(|c| c.is_whitespace() || c.is_control()) {
        Ok(())
    } else {
        Err(InvalidRef(
            "the shell must be one program, such as bash or /bin/zsh",
        ))
    }
}

/// The command line of an interactive shell in the container, to run in a terminal.
#[must_use]
pub fn shell_argv(r: &ContainerRef, opts: &ShellOptions) -> Vec<String> {
    let mut w = exec_words(r, "-it", &opts.env);
    match opts
        .shell
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(shell) => w.push(shell.to_owned()),
        None => w.extend(["sh".to_owned(), "-c".to_owned(), PICK_SHELL.to_owned()]),
    }
    w
}

/// The command line that follows the container's logs, starting with the last `tail` lines.
#[must_use]
pub fn logs_argv(r: &ContainerRef, tail: u32) -> Vec<String> {
    let mut w = tool_for(r);
    w.extend([
        "logs".to_owned(),
        "-f".to_owned(),
        "--tail".to_owned(),
        tail.to_string(),
    ]);
    match r.runtime {
        Runtime::Docker | Runtime::Podman => w.extend(["--".to_owned(), r.target.clone()]),
        Runtime::Kubernetes => {
            w.extend([
                "-n".to_owned(),
                r.namespace.clone().unwrap_or_default(),
                r.target.clone(),
            ]);
            if let Some(c) = &r.container {
                w.extend(["-c".to_owned(), c.clone()]);
            }
        }
    }
    w
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Workload;

    fn docker() -> ContainerRef {
        ContainerRef {
            runtime: Runtime::Docker,
            target: "web".into(),
            label: "web".into(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        }
    }

    fn pod() -> ContainerRef {
        ContainerRef {
            runtime: Runtime::Kubernetes,
            target: "api-7d9f-abcde".into(),
            label: "api-7d9f-abcde/app".into(),
            sudo: false,
            context: Some("prod".into()),
            namespace: Some("shop".into()),
            container: Some("app".into()),
            workload: Some(Workload {
                kind: "Deployment".into(),
                name: "api".into(),
            }),
            user: None,
        }
    }

    #[test]
    fn a_shell_is_one_program() {
        assert!(check_shell("bash").is_ok());
        assert!(check_shell("/bin/zsh").is_ok());
        for bad in ["", "-c", "bash -l", "sh\nrm", "a\tb", "fish\0"] {
            assert!(check_shell(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn docker_shell() {
        let r = ContainerRef {
            user: Some("root".into()),
            sudo: true,
            ..docker()
        };
        let opts = ShellOptions {
            env: vec![("TERM".into(), "xterm-256color".into())],
            shell: None,
        };
        assert_eq!(
            shell_argv(&r, &opts),
            [
                "sudo",
                "-n",
                "docker",
                "exec",
                "-it",
                "-e",
                "TERM=xterm-256color",
                "-u",
                "root",
                "--",
                "web",
                "sh",
                "-c",
                PICK_SHELL
            ]
        );
    }

    #[test]
    fn kubernetes_shell_sets_the_environment_with_env() {
        let opts = ShellOptions {
            env: vec![("TERM".into(), "xterm".into())],
            shell: Some("/bin/bash".into()),
        };
        assert_eq!(
            shell_argv(&pod(), &opts),
            [
                "kubectl",
                "--context",
                "prod",
                "exec",
                "-it",
                "-n",
                "shop",
                "api-7d9f-abcde",
                "-c",
                "app",
                "--",
                "env",
                "TERM=xterm",
                "/bin/bash"
            ]
        );
    }

    #[test]
    fn prefixes_and_logs() {
        assert_eq!(
            exec_prefix(&docker()),
            ["docker", "exec", "-i", "--", "web"]
        );
        assert_eq!(
            exec_prefix(&pod()),
            [
                "kubectl",
                "--context",
                "prod",
                "exec",
                "-i",
                "-n",
                "shop",
                "api-7d9f-abcde",
                "-c",
                "app",
                "--"
            ]
        );
        assert_eq!(
            logs_argv(&docker(), 500),
            ["docker", "logs", "-f", "--tail", "500", "--", "web"]
        );
        assert_eq!(
            logs_argv(&pod(), 10),
            [
                "kubectl",
                "--context",
                "prod",
                "logs",
                "-f",
                "--tail",
                "10",
                "-n",
                "shop",
                "api-7d9f-abcde",
                "-c",
                "app"
            ]
        );
    }

    #[test]
    fn refuses_words_read_as_options_or_lines() {
        assert!(docker().validate().is_ok());
        assert!(pod().validate().is_ok());
        let bad = |f: fn(&mut ContainerRef)| {
            let mut r = pod();
            f(&mut r);
            r.validate().is_err()
        };
        assert!(bad(|r| r.target = "--privileged".into()));
        assert!(bad(|r| r.target = String::new()));
        assert!(bad(|r| r.namespace = Some("a\nb".into())));
        assert!(bad(|r| r.container = Some("-c".into())));
        assert!(bad(|r| r.context = Some("x\0".into())));
        assert!(bad(|r| r.user = Some("-u".into())));
        assert!(bad(|r| r.namespace = None));
        let mut r = docker();
        r.namespace = Some("x".into());
        assert!(r.validate().is_err());
    }
}
