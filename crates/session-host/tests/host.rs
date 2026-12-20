// SPDX-License-Identifier: GPL-3.0-or-later
//! A session host over a Unix socket: the handshake, sessions that keep running while no
//! client is connected, and a host in a process of its own.
#![cfg(all(unix, feature = "host"))]

use session_host::client::{self, Client, ClientError, Events, HostEvent};
use session_host::proto::{self, Hello, Message, RefusedReason};
use session_host::{CreateSpec, HostConfig, Listener, SessionId};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::net::{UnixListener, UnixStream};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

struct Unix(UnixListener);

impl Listener for Unix {
    type Stream = UnixStream;
    async fn accept(&mut self) -> std::io::Result<UnixStream> {
        Ok(self.0.accept().await?.0)
    }
}

fn config(idle: Duration) -> HostConfig {
    HostConfig {
        build: "test".into(),
        token: Box::new(|| Some(TOKEN.to_owned())),
        is_running: |_| true,
        is_ancestor: |_, _| false,
        idle_exit: idle,
        empty_exit: idle * 4,
    }
}

/// A host serving `path` in this process.
fn serve_here(path: &Path, idle: Duration) -> tokio::task::JoinHandle<std::io::Result<()>> {
    let listener = UnixListener::bind(path).unwrap_or_else(|e| panic!("bind: {e}"));
    tokio::spawn(session_host::serve(Unix(listener), config(idle)))
}

async fn connect(path: &Path) -> Client {
    let stream = UnixStream::connect(path)
        .await
        .unwrap_or_else(|e| panic!("connect: {e}"));
    Client::connect(stream, TOKEN, "test")
        .await
        .unwrap_or_else(|e| panic!("hello: {e}"))
}

fn shell() -> CreateSpec {
    CreateSpec {
        program: "/bin/sh".into(),
        args: Vec::new(),
        env: vec![
            ("PATH".into(), "/usr/bin:/bin".into()),
            ("PS1".into(), "$ ".into()),
            ("TERM".into(), "xterm-256color".into()),
        ],
        cwd: Some("/".into()),
        cols: 80,
        rows: 24,
        nonce: "abc".into(),
        resume_token: None,
        meta: r#"{"label":"sh"}"#.into(),
    }
}

/// Reads events until the output so far contains `needle`.
async fn output_until(events: &mut Events, needle: &str) -> String {
    let mut seen = Vec::new();
    let found = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = events.recv().await {
            if let HostEvent::Output(d) = ev {
                seen.extend_from_slice(&d);
                if String::from_utf8_lossy(&seen).contains(needle) {
                    return true;
                }
            }
        }
        false
    })
    .await;
    let text = String::from_utf8_lossy(&seen).into_owned();
    assert!(
        matches!(found, Ok(true)),
        "never saw {needle:?} in {text:?}"
    );
    text
}

fn socket(dir: &tempfile::TempDir) -> PathBuf {
    dir.path().join("host.sock")
}

#[tokio::test]
async fn wrong_tokens_and_versions_are_refused() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let _host = serve_here(&path, Duration::from_secs(30));
    let stream = UnixStream::connect(&path)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let err = Client::connect(stream, "wrong", "test").await;
    assert!(matches!(
        err,
        Err(ClientError::Refused(RefusedReason::Token))
    ));

    // A client that speaks only later versions.
    let mut raw = UnixStream::connect(&path)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let hello = Message::Hello(Hello {
        token: TOKEN.into(),
        min: proto::PROTOCOL_VERSION + 1,
        max: proto::PROTOCOL_VERSION + 5,
        client: "future".into(),
    });
    proto::write_message(&mut raw, &hello)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    match proto::read_message(&mut raw).await {
        Ok(Some(Message::Refused(r))) => {
            assert_eq!(r.reason, RefusedReason::Version);
            assert_eq!(r.max, proto::PROTOCOL_VERSION);
        }
        other => panic!("{other:?}"),
    }

    // A client that sends anything but hello first is dropped.
    let mut raw = UnixStream::connect(&path)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    proto::write_message(
        &mut raw,
        &Message::Input {
            id: SessionId([0; 16]),
            data: b"x".to_vec(),
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{e}"));
    assert!(matches!(
        proto::read_message(&mut raw).await,
        Ok(None) | Err(_)
    ));
}

#[tokio::test]
async fn sessions_keep_running_without_a_client_and_show_their_screen_again() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let _host = serve_here(&path, Duration::from_secs(30));
    let first = connect(&path).await;
    let (info, mut events) = first
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    assert!(info.attached);
    assert_eq!(info.meta, r#"{"label":"sh"}"#);
    first
        .input(info.id, b"echo hel''lo\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut events, "hello").await;
    // Something that prints while nobody is attached.
    first
        .input(
            info.id,
            b"for i in 1 2 3; do sleep 0.2; echo tick$i; done\r",
        )
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    drop(events);
    drop(first);
    tokio::time::sleep(Duration::from_millis(1200)).await;

    let second = connect(&path).await;
    let listed = second.list().await.unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(listed.len(), 1);
    assert!(!listed[0].attached, "the first client is gone");
    let (again, mut events) = second
        .attach(info.id, 100, 30)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!((again.cols, again.rows), (100, 30));
    // The screen as it is now: what was printed before, and while nobody watched. The reply
    // says how much of the output draws it.
    let want = usize::try_from(again.screen).unwrap_or(usize::MAX);
    assert!(want > 0);
    let mut drawn = Vec::new();
    while drawn.len() < want {
        match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
            Ok(Some(HostEvent::Output(d))) => drawn.extend_from_slice(&d),
            Ok(Some(_)) => {}
            other => panic!("the screen did not come: {other:?}"),
        }
    }
    let screen = String::from_utf8_lossy(&drawn[..want]).into_owned();
    assert!(
        screen.contains("hello") && screen.contains("tick3"),
        "{screen}"
    );
    second
        .input(info.id, b"echo still here\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut events, "still here").await;

    // Another client takes the session over: the second is told.
    let third = connect(&path).await;
    let (_, mut taken) = third
        .attach(info.id, 100, 30)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let told = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match events.recv().await {
                Some(HostEvent::Detached) => return true,
                Some(_) => {}
                None => return false,
            }
        }
    })
    .await;
    assert_eq!(told, Ok(true));
    // Input of a client that is not attached goes nowhere.
    second
        .input(info.id, b"echo from second\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));

    // Ending it: its exit comes after the rest of its output.
    third.close(info.id).await.unwrap_or_else(|e| panic!("{e}"));
    let exited = tokio::time::timeout(Duration::from_secs(10), async {
        let mut text = Vec::new();
        while let Some(ev) = taken.recv().await {
            match ev {
                HostEvent::Output(d) => text.extend_from_slice(&d),
                HostEvent::Exited(_) => return Some(text),
                _ => {}
            }
        }
        None
    })
    .await
    .ok()
    .flatten();
    let text = exited.unwrap_or_else(|| panic!("no exit"));
    assert!(!String::from_utf8_lossy(&text).contains("from second"));
    assert!(matches!(
        third.attach(info.id, 80, 24).await,
        Err(e) if e.is_not_found()
    ));
}

#[tokio::test]
async fn a_terminal_behind_holds_its_session_back_not_the_others() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let _host = serve_here(&path, Duration::from_secs(30));
    let client = connect(&path).await;
    let (flood, mut flooding) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let (quiet, mut other) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // A flood whose events are not taken (its terminal is behind).
    client
        .input(flood.id, b"yes flooding\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    tokio::time::sleep(Duration::from_secs(2)).await;
    let held = flooding.queued();
    assert!(held > client::HOLD_HIGH, "{held}");
    // Bounded: once held, at most what was on its way when the host was asked comes.
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(flooding.queued(), held);
    assert!(held < 32 * 1024 * 1024, "{held}");
    // The other session and the requests go on meanwhile.
    client
        .input(quiet.id, b"echo qu''iet\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut other, "quiet").await;
    let listed = tokio::time::timeout(Duration::from_secs(5), client.list())
        .await
        .unwrap_or_else(|_| panic!("no reply"))
        .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(listed.len(), 2);
    // Taken again: it is sent on, and Ctrl+C typed meanwhile reached it.
    client
        .input(flood.id, b"\x03echo stop''ped\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    tokio::time::timeout(Duration::from_secs(20), async {
        let mut tail = Vec::new();
        while let Some(ev) = flooding.recv().await {
            if let HostEvent::Output(d) = ev {
                tail.extend_from_slice(&d);
                if tail.windows(7).any(|w| w == b"stopped") {
                    return;
                }
                let keep = tail.len().saturating_sub(16);
                tail.drain(..keep);
            }
        }
        panic!("the session ended");
    })
    .await
    .unwrap_or_else(|_| panic!("the flood was not sent on, or did not stop"));
    client
        .close(flood.id)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    client
        .close(quiet.id)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
}

/// Whether a process runs whose command line has `word` (Linux).
#[cfg(target_os = "linux")]
fn runs_with(word: &str) -> bool {
    std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let stat = std::fs::read_to_string(e.path().join("stat")).ok()?;
            let state = stat[stat.rfind(')')? + 1..].trim_start().chars().next()?;
            let cmd = std::fs::read(e.path().join("cmdline")).ok()?;
            (state != 'Z').then(|| String::from_utf8_lossy(&cmd).replace('\0', " "))
        })
        .any(|c| c.contains(word))
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn killing_a_session_ends_what_it_started() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let _host = serve_here(&path, Duration::from_secs(30));
    let client = connect(&path).await;
    assert_eq!(client.welcome().version, proto::PROTOCOL_VERSION);
    let (info, mut events) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // A program in the background, handed to init by its subshell (the end of the shell does not
    // end it), and one in the foreground.
    let mark = format!("{}", 3_000_000 + std::process::id() % 100_000);
    client
        .input(
            info.id,
            format!("(sleep {mark}1 &); echo started; sleep {mark}2\r").as_bytes(),
        )
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut events, "started").await;
    let end = std::time::Instant::now() + Duration::from_secs(10);
    while !(runs_with(&format!("sleep {mark}1")) && runs_with(&format!("sleep {mark}2"))) {
        assert!(
            std::time::Instant::now() < end,
            "the programs did not start"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    client.kill(info.id).await.unwrap_or_else(|e| panic!("{e}"));
    let exited = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = events.recv().await {
            if matches!(ev, HostEvent::Exited(_)) {
                return true;
            }
        }
        false
    })
    .await;
    assert_eq!(exited, Ok(true));
    let end = std::time::Instant::now() + Duration::from_secs(10);
    while runs_with(&format!("sleep {mark}")) {
        assert!(
            std::time::Instant::now() < end,
            "a program outlived the kill"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
async fn a_host_without_sessions_exits() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let host = serve_here(&path, Duration::from_millis(300));
    let client = connect(&path).await;
    let (info, mut events) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    client
        .input(info.id, b"exit\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let ended = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = events.recv().await {
            if matches!(ev, HostEvent::Exited(_)) {
                return true;
            }
        }
        false
    })
    .await;
    assert_eq!(ended, Ok(true));
    drop(client);
    let done = tokio::time::timeout(Duration::from_secs(10), host).await;
    assert!(matches!(done, Ok(Ok(Ok(())))), "the host kept running");
}

/// Set for the copy of this test binary that plays the host (see below).
const CHILD_SOCKET: &str = "SESSION_HOST_TEST_SOCKET";

/// In a child process started by `a_host_in_its_own_process_outlives_its_client`: serves the
/// socket named in the environment until it has been idle a moment. Without it, nothing.
#[test]
fn host_child() {
    let Some(path) = std::env::var_os(CHILD_SOCKET) else {
        return;
    };
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap_or_else(|e| panic!("{e}"));
    rt.block_on(async {
        let listener = UnixListener::bind(&path).unwrap_or_else(|e| panic!("bind: {e}"));
        session_host::serve(Unix(listener), config(Duration::from_secs(2)))
            .await
            .unwrap_or_else(|e| panic!("{e}"));
    });
    rt.shutdown_background();
}

#[tokio::test]
async fn a_host_in_its_own_process_outlives_its_client() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let exe = std::env::current_exe().unwrap_or_else(|e| panic!("{e}"));
    let mut child = std::process::Command::new(exe)
        .args(["--exact", "host_child", "--nocapture", "--test-threads=1"])
        .env(CHILD_SOCKET, &path)
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap_or_else(|e| panic!("{e}"));
    let mut tries = 0;
    let client = loop {
        if let Ok(stream) = UnixStream::connect(&path).await {
            break Client::connect(stream, TOKEN, "test")
                .await
                .unwrap_or_else(|e| panic!("{e}"));
        }
        tries += 1;
        assert!(tries < 200, "the host did not start");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(client.welcome().build, "test");
    assert_eq!(client.welcome().version, proto::PROTOCOL_VERSION);
    let (info, mut events) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    client
        .input(info.id, b"x=contin; echo ${x}uity\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut events, "continuity").await;
    client
        .input(info.id, b"sleep 0.5; echo after-$x\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // The client goes away, as the app does when it quits.
    drop(events);
    drop(client);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(
        child.try_wait().ok().flatten().is_none(),
        "the host stopped"
    );
    let client = connect(&path).await;
    let (_, mut events) = client
        .attach(info.id, 80, 24)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let screen = output_until(&mut events, "after-contin").await;
    assert!(screen.contains("continuity"), "{screen}");
    client
        .input(info.id, b"exit\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    drop(client);
    // With no session left, the host exits by itself.
    let mut waited = 0;
    while child.try_wait().ok().flatten().is_none() {
        waited += 1;
        assert!(waited < 200, "the host did not exit");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test]
async fn a_session_that_left_a_program_running_lets_its_client_go() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    // It exits once without sessions and connections, not just without sessions.
    let listener = UnixListener::bind(&path).unwrap_or_else(|e| panic!("bind: {e}"));
    let host = tokio::spawn(session_host::serve(
        Unix(listener),
        HostConfig {
            empty_exit: Duration::from_mins(10),
            ..config(Duration::from_millis(300))
        },
    ));
    let client = connect(&path).await;
    // A program in the background keeps the pseudo terminal open after the shell ends.
    let spec = CreateSpec {
        args: vec!["-c".into(), "trap '' HUP; sleep 60 & echo pid=$!".into()],
        ..shell()
    };
    let (info, mut events) = client.create(spec).await.unwrap_or_else(|e| panic!("{e}"));
    let mut seen = Vec::new();
    let ended = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = events.recv().await {
            match ev {
                HostEvent::Output(d) => seen.extend_from_slice(&d),
                HostEvent::Exited(_) => return true,
                _ => {}
            }
        }
        false
    })
    .await;
    assert_eq!(ended, Ok(true));
    let text = String::from_utf8_lossy(&seen).into_owned();
    let pid = text.split("pid=").skip(1).find_map(|s| {
        s.chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>()
            .parse::<u32>()
            .ok()
    });
    // The ended session cannot be attached to.
    assert!(matches!(
        client.attach(info.id, 80, 24).await,
        Err(e) if e.is_not_found()
    ));
    // Its connection closes, and the host, without sessions, exits.
    drop(client);
    let done = tokio::time::timeout(Duration::from_secs(10), host).await;
    if let Some(pid) = pid {
        let _ = std::process::Command::new("kill")
            .arg(pid.to_string())
            .status();
    }
    assert!(matches!(done, Ok(Ok(Ok(())))), "the host kept running");
}

#[tokio::test]
async fn attaching_again_on_the_same_connection_keeps_the_new_attachment() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = socket(&dir);
    let _host = serve_here(&path, Duration::from_secs(30));
    let client = connect(&path).await;
    let (info, mut first) = client
        .create(shell())
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // Plenty of output on its way while the terminal attaches again.
    client
        .input(
            info.id,
            b"i=0; while [ $i -lt 20000 ]; do echo line$i; i=$((i+1)); done\r",
        )
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    output_until(&mut first, "line100").await;
    let (_, mut second) = client
        .attach(info.id, 80, 24)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // The earlier attachment is told; it gets nothing after that.
    let told = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match first.recv().await {
                Some(HostEvent::Detached) => return first.recv().await.is_none(),
                Some(_) => {}
                None => return false,
            }
        }
    })
    .await;
    assert_eq!(told, Ok(true));
    // The new one goes on.
    client
        .input(info.id, b"echo still-mine\r")
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    let ok = tokio::time::timeout(Duration::from_secs(20), async {
        let mut seen = Vec::new();
        while let Some(ev) = second.recv().await {
            match ev {
                HostEvent::Output(d) => {
                    seen.extend_from_slice(&d);
                    if String::from_utf8_lossy(&seen).contains("still-mine") {
                        return Ok(());
                    }
                }
                other => return Err(other),
            }
        }
        Err(HostEvent::Lost)
    })
    .await;
    assert!(matches!(ok, Ok(Ok(()))), "{ok:?}");
}
