# SPDX-License-Identifier: GPL-3.0-or-later
"""A real shell with Termwire's integration script, in a PTY, for the end-to-end tests
(`real-shells.spec.ts`): as the app starts a local shell, in editor mode with Termwire's prompt.

Usage: shell-bridge.py SCRIPTS SHELL NONCE COLS ROWS DIR. Each line on stdin is JSON,
{"keys": "..."}: what the app sends to the shell. What the shell writes goes to stdout as base64,
a line for each read. When stdin ends, the shell and everything it started end, and the bridge
exits once they did: nothing writes into DIR after that. The shell starts in DIR, an empty folder of its own that is also its home,
with none of the user's startup files (the system's still run).
"""
import base64, json, os, pty, select, signal, struct, subprocess, sys, fcntl, termios

SCRIPTS, shell, nonce = sys.argv[1], sys.argv[2], sys.argv[3]
cols, rows = int(sys.argv[4]), int(sys.argv[5])
tmp = sys.argv[6]
env = dict(os.environ, TERMWIRE_SHELL_INTEGRATION=nonce, TERMWIRE_EDITOR='1', TERMWIRE_PROMPT='1',
           TERM='xterm-256color', HOME=tmp, XDG_CONFIG_HOME=tmp, LANG='C.UTF-8')
if shell == 'bash':
    rc = os.path.join(tmp, 'rc'); open(rc, 'w').write(f'source {SCRIPTS}/bash.sh\n')
    argv = ['bash', '--rcfile', rc, '-i']
elif shell == 'zsh':
    # Ubuntu's /etc/zsh/zshrc runs compinit, which asks whether to go on when a folder in
    # $fpath is neither root's nor the user's, or others can write to it (as on CI's runners), and
    # takes the next key as the answer.
    # The tests use no completion: skip it, as that file says to.
    open(os.path.join(tmp, '.zshenv'), 'w').write('skip_global_compinit=1\n')
    open(os.path.join(tmp, '.zshrc'), 'w').write(f'source {SCRIPTS}/zsh.zsh\n')
    env['ZDOTDIR'] = tmp; argv = ['zsh', '-i']
elif shell == 'fish':
    argv = ['fish', '--init-command', f'source {SCRIPTS}/fish.fish']
elif shell == 'pwsh':
    # As the app starts it: the script read and run, not dot-sourced (see `local_launch`).
    script = os.path.join(SCRIPTS, 'powershell.ps1').replace("'", "''")
    argv = ['pwsh', '-NoLogo', '-NoExit', '-Command',
            f". ([scriptblock]::Create([IO.File]::ReadAllText('{script}')))"]
else:
    sys.exit(f'unknown shell: {shell}')
pid, fd = pty.fork()
if pid == 0:
    os.chdir(tmp)
    os.execvpe(argv[0], argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
buf = b''
while True:
    r, _, _ = select.select([fd, sys.stdin], [], [])
    if fd in r:
        try: data = os.read(fd, 65536)
        except OSError: break
        if not data: break
        sys.stdout.write(base64.b64encode(data).decode() + '\n'); sys.stdout.flush()
    if sys.stdin in r:
        chunk = os.read(sys.stdin.fileno(), 65536)
        if not chunk: break
        buf += chunk
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            msg = json.loads(line)
            if 'keys' in msg: os.write(fd, msg['keys'].encode())

# The shell's session (it leads it: pty.fork started one), its jobs too; killed, so it writes
# nothing on its way out (bash its history).
subprocess.run(['pkill', '-KILL', '-s', str(pid)], check=False)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
os.waitpid(pid, 0)
