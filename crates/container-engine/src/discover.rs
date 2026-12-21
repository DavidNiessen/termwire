// SPDX-License-Identifier: GPL-3.0-or-later
//! Finding the runtimes of a place and what runs in them.
//!
//! Every call starts the runtime's own tool (`docker`, `podman`, `kubectl`) where the
//! containers are, so the user's Docker context, kubeconfig, cloud login plugins and
//! permissions apply as in their terminal. A user who may not use the Docker socket but may
//! use `sudo` without a password gets the containers through `sudo -n`; Termwire never types a
//! password for sudo.

use crate::cli::{InvalidRef, tool};
use crate::exec::{Exec, ExecError, ExecOptions, Output, argv};
use crate::model::{
    Availability, Container, ContainerRef, ContainerState, Discovery, KubeContexts, Namespaces,
    Pod, Runtime, RuntimeStatus,
};
use crate::parse::{self, Failure};
use std::time::Duration;

/// Listing the containers of a daemon or the pods of a cluster.
const LIST_TIMEOUT: Duration = Duration::from_secs(25);
/// Reading kubeconfig (no network).
const CONFIG_TIMEOUT: Duration = Duration::from_secs(10);
/// What kubectl waits for a cluster (passed as `--request-timeout`).
const KUBE_REQUEST_TIMEOUT: &str = "20s";
const MAX_OUTPUT: usize = 64 * 1024 * 1024;

/// Why containers could not be listed or found.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ContainerError {
    #[error(transparent)]
    Exec(#[from] ExecError),
    /// The runtime's tool is not installed where it was looked for.
    #[error("{0} is not installed")]
    Missing(&'static str),
    /// The tool failed; its words.
    #[error("{0}")]
    Failed(String),
    #[error(transparent)]
    Invalid(#[from] InvalidRef),
    /// The pod is gone and no running pod of its workload has the container.
    #[error("no running pod of {kind} {name}")]
    NoPod { kind: String, name: String },
}

async fn run(exec: &dyn Exec, args: Vec<String>, timeout: Duration) -> Result<Output, ExecError> {
    exec.output(
        &args,
        ExecOptions {
            max_output: MAX_OUTPUT,
            timeout: Some(timeout),
            ..ExecOptions::default()
        },
    )
    .await
}

fn with(mut words: Vec<String>, more: &[&str]) -> Vec<String> {
    words.extend(more.iter().map(|w| (*w).to_owned()));
    words
}

fn status(runtime: Runtime, availability: Availability, message: Option<String>) -> RuntimeStatus {
    RuntimeStatus {
        runtime,
        availability,
        sudo: false,
        message,
    }
}

/// The error of a run that could not start: the tool is not on this device, or another reason.
fn not_run(runtime: Runtime, e: &ExecError) -> RuntimeStatus {
    match e {
        ExecError::NotFound(_) => status(runtime, Availability::Missing, None),
        other => status(runtime, Availability::Failed, Some(other.to_string())),
    }
}

/// The containers of Docker or Podman, through `sudo -n` when the user may not use the socket.
async fn engine(exec: &dyn Exec, runtime: Runtime) -> (RuntimeStatus, Vec<Container>) {
    let ps: &[&str] = match runtime {
        Runtime::Podman => &["ps", "-a", "--format", "json"],
        _ => &["ps", "-a", "--no-trunc", "--format", "{{json .}}"],
    };
    let parse = |out: &Output, sudo: bool| match runtime {
        Runtime::Podman => parse::podman_ps(&out.stdout, sudo),
        _ => Ok(parse::docker_ps(&out.stdout, sudo)),
    };
    let listed = |out: &Output, sudo: bool| match parse(out, sudo) {
        Ok(containers) => (
            RuntimeStatus {
                runtime,
                availability: Availability::Available,
                sudo,
                message: None,
            },
            containers,
        ),
        Err(e) => (status(runtime, Availability::Failed, Some(e)), Vec::new()),
    };
    let out = match run(exec, with(tool(runtime, false, None), ps), LIST_TIMEOUT).await {
        Ok(out) => out,
        Err(e) => return (not_run(runtime, &e), Vec::new()),
    };
    if out.success() {
        return listed(&out, false);
    }
    let msg = Some(parse::message(&out.stderr, &out.stdout));
    let availability = match parse::failure(out.exit_status, &out.stderr) {
        Failure::Missing => return (status(runtime, Availability::Missing, None), Vec::new()),
        Failure::Permission => {
            let sudo = run(exec, with(tool(runtime, true, None), ps), LIST_TIMEOUT).await;
            if let Ok(out) = sudo
                && out.success()
            {
                return listed(&out, true);
            }
            Availability::PermissionDenied
        }
        Failure::Unreachable => Availability::Unreachable,
        Failure::SudoPassword | Failure::Other => Availability::Failed,
    };
    (status(runtime, availability, msg), Vec::new())
}

/// kubectl's contexts (read from kubeconfig: no cluster is asked).
async fn kube(exec: &dyn Exec) -> (RuntimeStatus, Option<KubeContexts>) {
    let k = Runtime::Kubernetes;
    let names = run(
        exec,
        with(
            tool(k, false, None),
            &["config", "get-contexts", "-o", "name"],
        ),
        CONFIG_TIMEOUT,
    )
    .await;
    let out = match names {
        Ok(out) => out,
        Err(e) => return (not_run(k, &e), None),
    };
    if !out.success() {
        return match parse::failure(out.exit_status, &out.stderr) {
            Failure::Missing => (status(k, Availability::Missing, None), None),
            _ => (
                status(
                    k,
                    Availability::Failed,
                    Some(parse::message(&out.stderr, &out.stdout)),
                ),
                None,
            ),
        };
    }
    // Fails (and prints nothing) when no context is current.
    let current = run(
        exec,
        with(tool(k, false, None), &["config", "current-context"]),
        CONFIG_TIMEOUT,
    )
    .await
    .ok()
    .filter(Output::success)
    .map(|o| o.stdout)
    .unwrap_or_default();
    let contexts = parse::kube_contexts(&out.stdout, &current);
    let available = status(k, Availability::Available, None);
    (
        available,
        (!contexts.contexts.is_empty()).then_some(contexts),
    )
}

fn rank(c: &Container) -> u8 {
    match c.state {
        ContainerState::Running => 0,
        ContainerState::Paused | ContainerState::Restarting => 1,
        _ => 2,
    }
}

/// The runtimes of the place `exec` runs programs in, and their containers: running ones first,
/// then by Compose project and name. A container both `docker` and Podman list (Podman's
/// `docker` shim) is shown once, as Podman's.
pub async fn discover(exec: &dyn Exec) -> Discovery {
    let ((docker, dc), (podman, pc), (kube, contexts)) = tokio::join!(
        engine(exec, Runtime::Docker),
        engine(exec, Runtime::Podman),
        kube(exec),
    );
    let podman_ids: std::collections::HashSet<&str> = pc.iter().map(|c| c.id.as_str()).collect();
    let mut containers: Vec<Container> = dc
        .iter()
        .filter(|c| !podman_ids.contains(c.id.as_str()))
        .cloned()
        .chain(pc.iter().cloned())
        .collect();
    containers.sort_by(|a, b| {
        (rank(a), a.project.is_none(), &a.project, &a.name).cmp(&(
            rank(b),
            b.project.is_none(),
            &b.project,
            &b.name,
        ))
    });
    Discovery {
        runtimes: vec![docker, podman, kube],
        containers,
        kubernetes: contexts,
    }
}

fn kubectl(context: Option<&str>, more: &[&str]) -> Vec<String> {
    with(tool(Runtime::Kubernetes, false, context), more)
}

fn failed(out: &Output) -> ContainerError {
    match parse::failure(out.exit_status, &out.stderr) {
        Failure::Missing => ContainerError::Missing("kubectl"),
        _ => ContainerError::Failed(parse::message(&out.stderr, &out.stdout)),
    }
}

fn plain(word: &str, what: &'static str) -> Result<(), ContainerError> {
    if word.is_empty() || word.starts_with('-') || word.contains(['\0', '\n', '\r']) {
        return Err(InvalidRef(what).into());
    }
    Ok(())
}

/// The namespaces of `context`'s cluster (none when the user may not list them) and the
/// context's own namespace.
pub async fn namespaces(
    exec: &dyn Exec,
    context: Option<&str>,
) -> Result<Namespaces, ContainerError> {
    if let Some(c) = context {
        plain(c, "context")?;
    }
    let current = run(
        exec,
        kubectl(
            context,
            &["config", "view", "--minify", "-o", "jsonpath={..namespace}"],
        ),
        CONFIG_TIMEOUT,
    )
    .await?;
    let current = parse::names(&current.stdout, "")
        .into_iter()
        .next()
        .filter(|_| current.success())
        .unwrap_or_else(|| "default".to_owned());
    let out = run(
        exec,
        kubectl(
            context,
            &[
                "get",
                "namespaces",
                "-o",
                "name",
                "--request-timeout",
                KUBE_REQUEST_TIMEOUT,
            ],
        ),
        LIST_TIMEOUT,
    )
    .await?;
    if out.success() {
        return Ok(Namespaces {
            names: parse::names(&out.stdout, "namespace/"),
            current,
        });
    }
    // Users limited to their namespaces may not list them all.
    if String::from_utf8_lossy(&out.stderr)
        .to_ascii_lowercase()
        .contains("forbidden")
    {
        return Ok(Namespaces {
            names: Vec::new(),
            current,
        });
    }
    Err(failed(&out))
}

/// The pods of `namespace` (`None`: of all namespaces) in `context`'s cluster.
pub async fn pods(
    exec: &dyn Exec,
    context: Option<&str>,
    namespace: Option<&str>,
) -> Result<Vec<Pod>, ContainerError> {
    if let Some(c) = context {
        plain(c, "context")?;
    }
    let mut args = kubectl(
        context,
        &[
            "get",
            "pods",
            "-o",
            "json",
            "--request-timeout",
            KUBE_REQUEST_TIMEOUT,
        ],
    );
    match namespace {
        Some(ns) => {
            plain(ns, "namespace")?;
            args.extend(argv(&["-n", ns]));
        }
        None => args.push("--all-namespaces".into()),
    }
    let out = run(exec, args, LIST_TIMEOUT).await?;
    if !out.success() {
        return Err(failed(&out));
    }
    parse::pods(&out.stdout).map_err(ContainerError::Failed)
}

/// The container `r` names as it is now. A pod that is gone (a Deployment rolled out, a node
/// drained) is replaced by the newest running pod of its workload; Docker and Podman
/// containers are reached by name, which stays when they are recreated.
pub async fn locate(exec: &dyn Exec, r: &ContainerRef) -> Result<ContainerRef, ContainerError> {
    r.validate()?;
    if r.runtime != Runtime::Kubernetes {
        return Ok(r.clone());
    }
    let ns = r.namespace.as_deref().unwrap_or("default");
    let running = |p: &Pod| {
        p.phase == "Running"
            && !p.terminating
            && r.container
                .as_deref()
                .is_none_or(|c| p.containers.iter().any(|x| x.name == c && x.running))
    };
    let out = run(
        exec,
        kubectl(
            r.context.as_deref(),
            &[
                "get",
                "pods",
                "-o",
                "json",
                "--request-timeout",
                KUBE_REQUEST_TIMEOUT,
                "-n",
                ns,
            ],
        ),
        LIST_TIMEOUT,
    )
    .await?;
    if !out.success() {
        return Err(failed(&out));
    }
    let pods = parse::pods(&out.stdout).map_err(ContainerError::Failed)?;
    if pods.iter().any(|p| p.name == r.target && running(p)) {
        return Ok(r.clone());
    }
    let Some(workload) = &r.workload else {
        return Err(ContainerError::Failed(format!(
            "pod {} is not running in namespace {ns}",
            r.target
        )));
    };
    let pod = parse::pick_pod(&pods, workload, r.container.as_deref()).ok_or_else(|| {
        ContainerError::NoPod {
            kind: workload.kind.clone(),
            name: workload.name.clone(),
        }
    })?;
    let mut found = pod.reference(r.context.as_deref(), r.container.as_deref());
    found.user.clone_from(&r.user);
    Ok(found)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::exec::LocalExec;
    use std::path::PathBuf;

    /// A place whose `docker`, `podman` and `kubectl` are the scripts in `scripts` (name,
    /// body), in a fresh directory that is the whole `PATH` (with `cat` linked in), so tools
    /// installed on the machine running the tests stay out.
    fn fake(scripts: &[(&str, &str)]) -> (LocalExec, PathBuf) {
        use std::io::Write as _;
        use std::os::unix::fs::PermissionsExt;
        // A counter, not the clock: tests run in parallel, and some clocks (macOS) only count
        // microseconds.
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "tw-containers-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        // Left over from an earlier run with this process id.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        // The scripts are written by a child process, not by this one: while this process
        // holds a file open for writing, a sibling test that forks inherits that descriptor
        // until its child execs, and running the script then fails with ETXTBSY ("text file
        // busy"), which `discover` reports as a failed runtime.
        for (name, body) in scripts {
            let p = dir.join(name);
            let mut write = std::process::Command::new("/bin/sh")
                .args(["-c", "cat > \"$1\"", "sh"])
                .arg(&p)
                .stdin(std::process::Stdio::piped())
                .spawn()
                .expect("write");
            write
                .stdin
                .take()
                .expect("stdin")
                .write_all(format!("#!/bin/sh\n{body}\n").as_bytes())
                .expect("write");
            assert!(write.wait().expect("write").success(), "write {name}");
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        }
        let cat = ["/bin/cat", "/usr/bin/cat"]
            .into_iter()
            .find(|p| std::path::Path::new(p).exists())
            .expect("cat");
        std::os::unix::fs::symlink(cat, dir.join("cat")).expect("link cat");
        let path = vec![dir.clone()];
        (LocalExec::new(Vec::new(), path), dir)
    }

    #[tokio::test]
    async fn lists_through_sudo_when_the_socket_is_closed() {
        let (exec, dir) = fake(&[
            (
                "docker",
                r#"if [ "$SUDO" = 1 ]; then echo '{"ID":"abc","Names":"web","State":"running"}'; exit 0; fi
echo 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' >&2; exit 1"#,
            ),
            (
                "sudo",
                r#"[ "$1" = -n ] || exit 9; shift; SUDO=1 exec "$@""#,
            ),
            (
                "podman",
                "echo 'Error: cannot connect to Podman' >&2; exit 125",
            ),
        ]);
        let d = discover(&exec).await;
        assert_eq!(d.runtimes[0].availability, Availability::Available);
        assert!(d.runtimes[0].sudo);
        assert_eq!(d.runtimes[1].availability, Availability::Unreachable);
        // No kubectl in the fake PATH.
        assert_eq!(d.runtimes[2].availability, Availability::Missing);
        assert!(d.kubernetes.is_none());
        assert_eq!(d.containers.len(), 1);
        assert!(d.containers[0].sudo && d.containers[0].reference().sudo);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn reports_a_password_for_sudo_as_permission_denied() {
        let (exec, dir) = fake(&[
            (
                "docker",
                "echo 'permission denied while trying to connect to the Docker daemon socket' >&2; exit 1",
            ),
            ("sudo", "echo 'sudo: a password is required' >&2; exit 1"),
        ]);
        let d = discover(&exec).await;
        assert_eq!(d.runtimes[0].availability, Availability::PermissionDenied);
        assert!(
            d.runtimes[0]
                .message
                .as_deref()
                .is_some_and(|m| m.contains("permission denied"))
        );
        assert_eq!(d.runtimes[1].availability, Availability::Missing);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn shows_containers_of_podmans_docker_shim_once() {
        let (exec, dir) = fake(&[
            (
                "docker",
                r#"echo '{"ID":"same","Names":"web","State":"running"}'"#,
            ),
            (
                "podman",
                r#"echo '[{"Id":"same","Names":["web"],"State":"running"},{"Id":"other","Names":["db"],"State":"exited"}]'"#,
            ),
        ]);
        let d = discover(&exec).await;
        assert_eq!(d.containers.len(), 2);
        assert!(d.containers.iter().all(|c| c.runtime == Runtime::Podman));
        assert_eq!(d.containers[0].name, "web", "running first");
        let _ = std::fs::remove_dir_all(dir);
    }

    const KUBECTL: &str = r#"case "$*" in
  "config get-contexts -o name") printf 'dev\nprod\n' ;;
  "config current-context") echo prod ;;
  "--context prod config view --minify -o jsonpath={..namespace}") printf 'shop' ;;
  "--context prod get namespaces -o name --request-timeout 20s") echo 'Error from server (Forbidden): namespaces is forbidden' >&2; exit 1 ;;
  "--context prod get pods -o json --request-timeout 20s -n shop") cat <<'EOF'
{"items":[{"metadata":{"name":"api-6b-new","namespace":"shop","creationTimestamp":"2026-12-02T00:00:00Z","labels":{"pod-template-hash":"6b"},"ownerReferences":[{"kind":"ReplicaSet","name":"api-6b","controller":true}]},"spec":{"containers":[{"name":"app","image":"api"}]},"status":{"phase":"Running","containerStatuses":[{"name":"app","ready":true,"state":{"running":{}}}]}}]}
EOF
  ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac"#;

    #[tokio::test]
    async fn reads_contexts_namespaces_and_finds_a_new_pod() {
        let (exec, dir) = fake(&[("kubectl", KUBECTL)]);
        let d = discover(&exec).await;
        let k = d.kubernetes.expect("contexts");
        assert_eq!(k.contexts, ["dev", "prod"]);
        assert_eq!(k.current.as_deref(), Some("prod"));
        let ns = namespaces(&exec, Some("prod")).await.expect("namespaces");
        assert_eq!(ns.current, "shop");
        assert!(ns.names.is_empty(), "forbidden: none listed");
        let p = pods(&exec, Some("prod"), Some("shop")).await.expect("pods");
        assert_eq!(p.len(), 1);
        // The pod of a saved tab is gone: the Deployment's new one is opened.
        let gone = ContainerRef {
            runtime: Runtime::Kubernetes,
            target: "api-6b-old".into(),
            label: "api-6b-old".into(),
            sudo: false,
            context: Some("prod".into()),
            namespace: Some("shop".into()),
            container: Some("app".into()),
            workload: p[0].workload.clone(),
            user: None,
        };
        let found = locate(&exec, &gone).await.expect("found");
        assert_eq!(found.target, "api-6b-new");
        let orphan = ContainerRef {
            workload: None,
            ..gone
        };
        assert!(matches!(
            locate(&exec, &orphan).await,
            Err(ContainerError::Failed(_))
        ));
        assert!(matches!(
            pods(&exec, Some("--kubeconfig=/x"), None).await,
            Err(ContainerError::Invalid(_))
        ));
        let _ = std::fs::remove_dir_all(dir);
    }
}
