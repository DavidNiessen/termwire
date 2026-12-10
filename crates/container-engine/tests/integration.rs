// SPDX-License-Identifier: GPL-3.0-or-later
//! Against a real Docker daemon: an Alpine container (BusyBox) and a Debian one (GNU
//! coreutils), started and removed by the tests. Run with
//! `cargo test -p container-engine --features integration --test integration`.

use container_engine::exec::{Exec, ExecOptions, InContainer, LocalExec, Prefixed, argv};
use container_engine::files::ExecFs;
use container_engine::{ContainerRef, ContainerState, Runtime, cli, discover};
use sftp_engine::{EntryKind, FileSystem, FsError, RemoveLimits, WriteMode};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const IMAGES: [&str; 2] = ["alpine:3.21", "debian:bookworm-slim"];

/// A container that is removed when the test ends.
struct Running {
    name: String,
}

impl Running {
    fn start(image: &str) -> Self {
        // Tests run in parallel, several on one image: each gets a container of its own.
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let name = format!(
            "tw-it-{}-{}-{}",
            image.split(':').next().unwrap_or("c"),
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        Self::named(image, name)
    }

    /// Starts a container of `image` called `name`, removing one left with that name.
    fn named(image: &str, name: String) -> Self {
        let _ = std::process::Command::new("docker")
            .args(["rm", "-f", &name])
            .output();
        let out = std::process::Command::new("docker")
            .args(["run", "-d", "--name", &name, image, "sleep", "600"])
            .output()
            .expect("docker runs");
        assert!(
            out.status.success(),
            "docker run: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        Self { name }
    }

    fn reference(&self) -> ContainerRef {
        ContainerRef {
            runtime: Runtime::Docker,
            target: self.name.clone(),
            label: self.name.clone(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        }
    }

    fn fs(&self) -> ExecFs {
        let local: Arc<dyn Exec> = Arc::new(LocalExec::new(Vec::new(), Vec::new()));
        ExecFs::new(Arc::new(Prefixed::new(
            local,
            cli::exec_prefix(&self.reference()),
        )))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = std::process::Command::new("docker")
            .args(["rm", "-f", &self.name])
            .output();
    }
}

async fn write(fs: &ExecFs, path: &str, data: &[u8], mode: WriteMode) -> Result<(), FsError> {
    let mut w = fs.open_write(path, mode).await?;
    w.write_all(data)
        .await
        .map_err(|e| FsError::Io(e.to_string()))?;
    w.shutdown().await.map_err(|e| FsError::Io(e.to_string()))
}

async fn read(fs: &ExecFs, path: &str, offset: u64) -> Result<Vec<u8>, FsError> {
    let mut r = fs.open_read(path, offset).await?;
    let mut v = Vec::new();
    r.read_to_end(&mut v)
        .await
        .map_err(|e| FsError::Io(e.to_string()))?;
    Ok(v)
}

#[tokio::test(flavor = "multi_thread")]
async fn lists_running_containers() {
    let c = Running::start(IMAGES[0]);
    let d = discover(&LocalExec::new(Vec::new(), Vec::new())).await;
    let found = d
        .containers
        .iter()
        .find(|x| x.name == c.name)
        .expect("listed");
    assert_eq!(found.runtime, Runtime::Docker);
    assert_eq!(found.state, ContainerState::Running);
    assert_eq!(found.reference(), c.reference());
}

#[tokio::test(flavor = "multi_thread")]
async fn picks_a_shell_the_container_has() {
    for (image, shell) in [(IMAGES[0], "ash"), (IMAGES[1], "bash")] {
        let c = Running::start(image);
        // As in a terminal, minus the terminal: the commands come on stdin.
        let mut args = cli::exec_prefix(&c.reference());
        args.extend(argv(&["sh", "-c", cli::PICK_SHELL]));
        let out = LocalExec::new(Vec::new(), Vec::new())
            .output(
                &args,
                ExecOptions {
                    stdin: Some(b"echo \"shell=$0\"\n".to_vec()),
                    timeout: Some(Duration::from_mins(1)),
                    ..ExecOptions::default()
                },
            )
            .await
            .expect("runs");
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(said.contains(shell), "{image}: {said:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn browses_and_changes_files() {
    for image in IMAGES {
        let container = Running::start(image);
        let fs = container.fs();
        let etc = fs.list("/etc").await.expect("list /etc");
        assert!(
            etc.iter()
                .any(|e| e.name == "passwd" && e.kind == EntryKind::File),
            "{image}"
        );
        assert_eq!(fs.home().await.expect("home"), "/root");

        let dir = "/tmp/tw test";
        fs.mkdir(dir).await.expect("mkdir");
        for name in ["-dash", "it's", "*", ".hidden", "with space"] {
            write(
                &fs,
                &format!("{dir}/{name}"),
                name.as_bytes(),
                WriteMode::CreateNew,
            )
            .await
            .expect("create");
        }
        let mut names: Vec<String> = fs
            .list(dir)
            .await
            .expect("list")
            .into_iter()
            .map(|e| e.name)
            .collect();
        names.sort();
        assert_eq!(
            names,
            ["*", "-dash", ".hidden", "it's", "with space"],
            "{image}"
        );

        let big: Vec<u8> = (0..300_000u32).map(|i| (i % 253) as u8).collect();
        let file = format!("{dir}/big");
        write(&fs, &file, &big, WriteMode::Truncate)
            .await
            .expect("write");
        assert_eq!(read(&fs, &file, 0).await.expect("read"), big, "{image}");
        assert_eq!(
            read(&fs, &file, 299_000).await.expect("tail"),
            &big[299_000..]
        );
        write(&fs, &file, b"!", WriteMode::Resume { offset: 10 })
            .await
            .expect("resume");
        assert_eq!(fs.stat(&file).await.expect("stat").size, 11);

        fs.chmod(&file, 0o640).await.expect("chmod");
        let when = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
        fs.set_times(&file, when, None).await.expect("touch");
        let meta = fs.lstat(&file).await.expect("lstat");
        assert_eq!(
            (meta.permissions, meta.modified),
            (Some(0o640), Some(when)),
            "{image}"
        );

        let renamed = format!("{dir}/renamed");
        fs.rename(&file, &renamed).await.expect("rename");
        assert!(matches!(fs.stat(&file).await, Err(FsError::NotFound(_))));
        assert_eq!(
            fs.canonicalize("/tmp/../tmp/tw test/renamed")
                .await
                .expect("canonical"),
            renamed
        );
        assert!(fs.disk_usage("/").await.expect("df").is_some(), "{image}");
        let stats = fs
            .remove_dir_recursive(dir, RemoveLimits::default())
            .await
            .expect("rm -r");
        assert_eq!((stats.files, stats.dirs), (6, 1), "{image}");
        assert!(matches!(fs.list(dir).await, Err(FsError::NotFound(_))));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_container_reads_as_a_lost_connection() {
    let c = Running::start(IMAGES[0]);
    let fs = c.fs();
    let _ = std::process::Command::new("docker")
        .args(["stop", "-t", "0", &c.name])
        .output();
    let e = fs.list("/").await.expect_err("stopped");
    assert!(matches!(e, FsError::ConnectionLost(_)), "{e:?}");
}

#[tokio::test]
async fn runs_programs_in_a_container_that_was_recreated() {
    let first = Running::start(IMAGES[0]);
    let local: Arc<dyn Exec> = Arc::new(LocalExec::new(Vec::new(), Vec::new()));
    let c = InContainer::new(local, first.reference()).expect("valid");
    let hostname = || async {
        c.output(&argv(&["cat", "/etc/hostname"]), ExecOptions::default())
            .await
            .expect("runs")
    };
    let before = hostname().await;
    assert!(before.success());
    // Recreated with the same name (as Compose does): another container, found by name.
    let name = first.name.clone();
    drop(first);
    let again = hostname().await;
    assert!(!again.success(), "the container is gone");
    let second = Running::named(IMAGES[0], name);
    let after = hostname().await;
    assert!(
        after.success(),
        "{}",
        String::from_utf8_lossy(&after.stderr)
    );
    assert_ne!(
        before.stdout, after.stdout,
        "a new container has a new hostname"
    );
    drop(second);
}
