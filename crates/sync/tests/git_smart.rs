// SPDX-License-Identifier: GPL-3.0-or-later
//! The smart-protocol transport against real `git upload-pack` / `git receive-pack`
//! processes on a local bare repository (the same programs a Git server runs over SSH).
//!
//! Skipped when `git` is not on `PATH`.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used)]

mod common;

use async_trait::async_trait;
use common::{add_host, labels, new_vault, replica};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use sync::backends::{
    GitBackend, GitConnector, GitService, GitTransport, ServiceConnection, SmartTransport,
};
use sync::{SyncEngine, SyncError, SyncState};
use tokio::io::AsyncReadExt;
use tokio::process::{ChildStdin, ChildStdout};

fn have_git() -> bool {
    let ok = std::process::Command::new("git")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success());
    if !ok {
        eprintln!("skipping: git is not installed");
    }
    ok
}

fn git(args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

/// Starts the service as a local process, like `sshd` would run it for a remote user.
#[derive(Debug, Clone)]
struct LocalGit {
    repo: PathBuf,
}

type Stderr = Box<dyn Fn() -> String + Send + Sync>;

impl LocalGit {
    fn start(&self, service: GitService) -> Result<(ChildStdout, ChildStdin, Stderr), SyncError> {
        let sub = match service {
            GitService::UploadPack => "upload-pack",
            GitService::ReceivePack => "receive-pack",
        };
        let mut child = tokio::process::Command::new("git")
            .arg(sub)
            .arg(&self.repo)
            .env_remove("GIT_PROTOCOL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let text = Arc::new(Mutex::new(None));
        let sink = text.clone();
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf).await;
            *sink.lock().unwrap() = Some(buf);
        });
        tokio::spawn(async move {
            let _ = child.wait().await;
        });
        let stderr: Stderr = Box::new(move || {
            // Only called on errors: give the process a moment to finish its message (over
            // SSH, stderr arrives in order with stdout).
            for _ in 0..300 {
                if let Some(buf) = text.lock().unwrap().as_ref() {
                    return String::from_utf8_lossy(buf).into_owned();
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            String::new()
        });
        Ok((stdout, stdin, stderr))
    }
}

#[async_trait]
impl GitConnector for LocalGit {
    async fn connect(&self, service: GitService) -> Result<ServiceConnection, SyncError> {
        let (stdout, stdin, stderr) = self.start(service)?;
        Ok(ServiceConnection::new(tokio::io::join(stdout, stdin)).with_stderr(stderr))
    }
}

type Hook = Pin<Box<dyn Future<Output = ()> + Send>>;

/// Runs `hook` once the first `git-receive-pack` has sent its whole ref advertisement,
/// i.e. another device pushes while this one is about to answer.
struct Racing {
    inner: LocalGit,
    hook: tokio::sync::Mutex<Option<Hook>>,
}

#[async_trait]
impl GitConnector for Racing {
    async fn connect(&self, service: GitService) -> Result<ServiceConnection, SyncError> {
        let (mut stdout, stdin, stderr) = self.inner.start(service)?;
        let Some(hook) = (match service {
            GitService::ReceivePack => self.hook.lock().await.take(),
            GitService::UploadPack => None,
        }) else {
            return Ok(ServiceConnection::new(tokio::io::join(stdout, stdin)).with_stderr(stderr));
        };
        // Read the advertisement up to its flush packet, then let the remote move.
        let mut adv = Vec::new();
        loop {
            let mut header = [0u8; 4];
            stdout.read_exact(&mut header).await?;
            adv.extend_from_slice(&header);
            let len = usize::from_str_radix(std::str::from_utf8(&header).unwrap(), 16).unwrap();
            if len == 0 {
                break;
            }
            let mut data = vec![0u8; len - 4];
            stdout.read_exact(&mut data).await?;
            adv.extend_from_slice(&data);
        }
        hook.await;
        let replay = std::io::Cursor::new(adv).chain(stdout);
        Ok(ServiceConnection::new(tokio::io::join(replay, stdin)).with_stderr(stderr))
    }
}

/// Records the result of every push.
struct Recording<T> {
    inner: T,
    pushes: Mutex<Vec<bool>>,
}

#[async_trait]
impl<T: GitTransport> GitTransport for Recording<T> {
    async fn fetch(&self, repo: &Path, refname: &str) -> Result<Option<String>, SyncError> {
        self.inner.fetch(repo, refname).await
    }

    async fn push(
        &self,
        repo: &Path,
        refname: &str,
        expected: Option<&str>,
        new: &str,
    ) -> Result<bool, SyncError> {
        let ok = self.inner.push(repo, refname, expected, new).await?;
        self.pushes.lock().unwrap().push(ok);
        Ok(ok)
    }
}

fn remote_tip(remote: &Path) -> String {
    git(&[
        "--git-dir",
        remote.to_str().unwrap(),
        "rev-parse",
        "refs/heads/vaultport-sync",
    ])
}

#[tokio::test(flavor = "multi_thread")]
async fn syncs_through_git_upload_and_receive_pack() {
    if !have_git() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let remote_path = tmp.path().join("remote.git");
    git(&["init", "--bare", "-q", remote_path.to_str().unwrap()]);
    let transport = SmartTransport::new(LocalGit {
        repo: remote_path.clone(),
    });
    let ga = GitBackend::init(tmp.path().join("a.git")).unwrap();
    let gb = GitBackend::init(tmp.path().join("b.git")).unwrap();
    let engine = SyncEngine::default();
    let mut a = new_vault(tmp.path(), "a.db");
    let mut b = replica(&a, tmp.path(), "b.db");
    let (mut sa, mut sb) = (SyncState::new(a.vault_id()), SyncState::new(b.vault_id()));

    // Nothing to fetch from an empty remote; the first push creates the branch.
    assert_eq!(
        transport.fetch(ga.path(), ga.refname()).await.unwrap(),
        None
    );
    add_host(&mut a, "a0");
    engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    let r = ga.exchange(&transport).await.unwrap();
    assert!(r.pushed && !r.received, "{r:?}");
    assert_eq!(remote_tip(&remote_path), ga.tip().await.unwrap().unwrap());
    // The user's other branches are never touched.
    assert_eq!(
        git(&[
            "--git-dir",
            remote_path.to_str().unwrap(),
            "for-each-ref",
            "--format=%(refname)"
        ]),
        "refs/heads/vaultport-sync"
    );

    // Another replica fetches it.
    let r = gb.exchange(&transport).await.unwrap();
    assert!(r.received && !r.merged && !r.pushed, "{r:?}");
    engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    assert_eq!(labels(&b), vec!["a0"]);
    // Fetching again is a no-op.
    let r = gb.exchange(&transport).await.unwrap();
    assert!(!r.received && !r.pushed, "{r:?}");

    // B pushes; A's view of the remote is now stale and its push is refused (CAS).
    let stale = remote_tip(&remote_path);
    add_host(&mut b, "b1");
    engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    assert!(gb.exchange(&transport).await.unwrap().pushed);
    add_host(&mut a, "a1");
    engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    let a_tip = ga.tip().await.unwrap().unwrap();
    assert!(
        !transport
            .push(ga.path(), ga.refname(), Some(&stale), &a_tip)
            .await
            .unwrap()
    );
    // Exchanging re-fetches, merges and pushes.
    let r = ga.exchange(&transport).await.unwrap();
    assert!(r.received && r.merged && r.pushed, "{r:?}");
    gb.exchange(&transport).await.unwrap();
    for _ in 0..2 {
        engine.sync(&mut a, &ga, &mut sa).await.unwrap();
        engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    }
    assert_eq!(labels(&a), vec!["a0", "a1", "b1"]);
    assert_eq!(labels(&b), labels(&a));

    // A race inside receive-pack: B pushes after A read the advertisement. git-receive-pack
    // refuses A's update (old value mismatch), A notices, merges and pushes again.
    ga.exchange(&transport).await.unwrap();
    gb.exchange(&transport).await.unwrap();
    add_host(&mut a, "a2");
    engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    add_host(&mut b, "b2");
    engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    let (gb2, tb2) = (gb.clone(), transport.clone());
    let racing = Recording {
        inner: SmartTransport::new(Racing {
            inner: LocalGit {
                repo: remote_path.clone(),
            },
            hook: tokio::sync::Mutex::new(Some(Box::pin(async move {
                assert!(gb2.exchange(&tb2).await.unwrap().pushed);
            }))),
        }),
        pushes: Mutex::new(Vec::new()),
    };
    let r = ga.exchange(&racing).await.unwrap();
    assert!(r.merged && r.pushed, "{r:?}");
    assert_eq!(*racing.pushes.lock().unwrap(), vec![false, true]);
    gb.exchange(&transport).await.unwrap();
    for _ in 0..2 {
        engine.sync(&mut a, &ga, &mut sa).await.unwrap();
        engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    }
    assert_eq!(labels(&a), vec!["a0", "a1", "a2", "b1", "b2"]);
    assert_eq!(labels(&b), labels(&a));
    assert_eq!(remote_tip(&remote_path), ga.tip().await.unwrap().unwrap());

    // Everything we pushed is a valid Git history.
    git(&[
        "--git-dir",
        remote_path.to_str().unwrap(),
        "fsck",
        "--strict",
        "--no-dangling",
    ]);
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_refusals_and_missing_repositories() {
    if !have_git() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let remote_path = tmp.path().join("remote.git");
    git(&["init", "--bare", "-q", remote_path.to_str().unwrap()]);
    std::fs::write(
        remote_path.join("hooks").join("pre-receive"),
        "#!/bin/sh\necho 'pushes are frozen' >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            remote_path.join("hooks").join("pre-receive"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    let transport = SmartTransport::new(LocalGit {
        repo: remote_path.clone(),
    });
    let g = GitBackend::init(tmp.path().join("local.git")).unwrap();
    sync::SyncBackend::put(&g, "x/one", b"1", None)
        .await
        .unwrap();
    // A hook refusal is an error, not a lost race (the exchange must not retry forever).
    let e = g.exchange(&transport).await.unwrap_err().to_string();
    assert!(e.contains("refused"), "{e}");

    let missing = SmartTransport::new(LocalGit {
        repo: tmp.path().join("does-not-exist.git"),
    });
    let e = g.exchange(&missing).await.unwrap_err().to_string();
    assert!(e.contains("does-not-exist"), "{e}");
}
