// SPDX-License-Identifier: GPL-3.0-or-later
//! Temporary: how Git Bash's kill reaches Windows programs (removed before merge).
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::io::Read as _;
use std::time::Duration;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

#[test]
fn diag() {
    if !cfg!(windows) {
        return;
    }
    let script = r#"
exec >"$DIAG_OUT" 2>&1
set -m
echo OSTYPE=$OSTYPE; type -a kill; ls -la /usr/bin/kill* 2>&1
ping -n 3000 ::1 >/dev/null & p=$!
sleep 1; echo winpid=$(cat /proc/$p/winpid) pgid=$(cat /proc/$p/pgid)
kill -INT -- -$p; echo builtin-rc=$?; sleep 1; kill -0 $p && echo ping-alive-after-builtin-int
/usr/bin/kill -f -s INT $p; echo f-int-rc=$?; sleep 1; kill -0 $p && echo ping-alive-after-f-int
/usr/bin/kill -f -s QUIT $p; echo f-quit-rc=$?; sleep 1; kill -0 $p && echo ping-alive-after-f-quit
/usr/bin/kill -f -s TERM $p; echo f-term-rc=$?; sleep 1; kill -0 $p && echo ping-alive-after-f-term
/usr/bin/kill -f -s KILL $p; sleep 1; kill -0 $p && echo ping-alive-after-f-kill
node -e "setTimeout(()=>{},1e6)" & q=$!
sleep 2; /usr/bin/kill -f -s INT $q; sleep 1; kill -0 $q && echo node-alive-after-f-int
/usr/bin/kill -f -s QUIT $q; sleep 1; kill -0 $q && echo node-alive-after-f-quit
/usr/bin/kill -f -s KILL $q
cmd //c "ping -n 3000 ::1 >nul" & r=$!
sleep 1; /usr/bin/kill -f -s INT $r; sleep 1; kill -0 $r && echo cmd-alive-after-f-int
/usr/bin/kill -f -s KILL $r; sleep 1; kill -0 $r && echo cmd-alive-after-f-kill
tasklist | grep -i -E "ping|node" ; echo DONE
"#;
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 30,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut cmd = CommandBuilder::new(r"C:\Program Files\Git\bin\bash.exe");
    cmd.args(["--norc", "--noprofile", "-c", script]);
    let file = std::env::temp_dir().join("termwire-diag.txt");
    cmd.env("DIAG_OUT", file.to_string_lossy().replace('\\', "/"));
    let mut child = pair.slave.spawn_command(cmd).unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().unwrap();
    let out = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = out.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            sink.lock().unwrap().extend_from_slice(&buf[..n]);
        }
    });
    for _ in 0..60 {
        std::thread::sleep(Duration::from_secs(1));
        let _ = std::io::Write::write_all(&mut writer, b"\x1b[1;1R");
        if std::fs::read_to_string(&file)
            .unwrap_or_default()
            .contains("DONE")
        {
            break;
        }
    }
    let _ = child.kill();
    panic!(
        "DIAG:\n{}\nTERM:\n{:?}",
        std::fs::read_to_string(&file).unwrap_or_default(),
        String::from_utf8_lossy(&out.lock().unwrap())
    );
}
