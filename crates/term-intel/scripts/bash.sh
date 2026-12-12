# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for bash >= 4.4 (opt-in).
# Emits OSC 7 (cwd), OSC 133 A/B/C/D (prompt / command marks) and OSC 633;E (command line,
# with the nonce from TERMWIRE_SHELL_INTEGRATION so other output cannot forge it).
# Safe to source twice. `tw run|send|key|capture|wait|events|ls|close` ask Termwire to control
# terminals, with the key from TERMWIRE_CTL_KEY (moved out of the environment, never printed);
# `tw open URL` opens links in the browser of Termwire's device. With TERMWIRE_BROWSER=1,
# $BROWSER (unless set) is termwire-browser, which opens links with TERMWIRE_LINK_KEY.
# With TERMWIRE_EDITOR=1 Termwire edits the command line itself: the
# shell runs what it is sent, and each drawing of the prompt is marked where it starts
# (OSC 133;P;k=i), so that output of a process in the background is told from it.
if [[ $- == *i* && -n ${TERMWIRE_SHELL_INTEGRATION-} && -z ${__sshc_si-} ]]; then
  __sshc_si=1
  __sshc_first=1
  __sshc_n=${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}
  __sshc_osc7() {
    local LC_ALL=C s=$PWD out= c i
    # Git Bash may report C:/Users/…: the path of a file URL starts with a slash.
    [[ $s == /* ]] || s=/$s
    for ((i = 0; i < ${#s}; i++)); do
      c=${s:i:1}
      case $c in
        [-/._~A-Za-z0-9]) out+=$c ;;
        *) printf -v c '%%%02X' "'$c"; out+=$c ;;
      esac
    done
    printf '\e]7;file://%s%s\a' "${HOSTNAME-}" "$out"
  }
  # Number of the newest history entry (in __sshc_hn), so __sshc_preexec can tell a new command
  # from one bash did not record (HISTCONTROL=ignorespace, set +o history). From bash 5.1, while
  # history is on, it is one less than HISTCMD, which takes no process (before, HISTCMD is 1 at
  # a prompt).
  __sshc_histno() {
    if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501)) &&
      [[ -o history && ${HISTCMD:-x} != *[!0-9]* ]]; then
      __sshc_hn=$((HISTCMD - 1))
    else
      local h
      h=$(HISTTIMEFORMAT= builtin history 1)
      [[ $h =~ ^[[:space:]]*([0-9]+) ]] && __sshc_hn=${BASH_REMATCH[1]} || __sshc_hn=
    fi
  }
  # Runs from PS0 in a subshell, after a command is read and before it runs.
  __sshc_preexec() {
    local h n c
    h=$(HISTTIMEFORMAT= builtin history 1)
    [[ $h =~ ^[[:space:]]*([0-9]+)[*]?[[:space:]]+(.*)$ ]] || return 0
    n=${BASH_REMATCH[1]} c=${BASH_REMATCH[2]}
    [[ $n == "${__sshc_hn-}" ]] && return 0
    __sshc_cmdesc "$c"
    printf '\e]633;E;%s;%s\a' "$REPLY" "$__sshc_n"
  }
  # A command line escaped for a mark (in REPLY): `\`, `;` and control characters as \xHH.
  __sshc_cmdesc() {
    REPLY=${1//\\/\\\\}
    REPLY=${REPLY//;/\\x3b}
    REPLY=${REPLY//$'\n'/\\x0a}
    REPLY=${REPLY//$'\r'/\\x0d}
    REPLY=${REPLY//$'\a'/\\x07}
    REPLY=${REPLY//$'\e'/\\x1b}
  }
  # Termwire edits the line (TERMWIRE_EDITOR=1): a key it sends takes what was typed ahead
  # into the shell's line (reported, and taken out of the line). Enter there runs nothing: the
  # line is reported to run (`;run`), and Termwire sends it back with the key that runs it.
  __sshc_take() {
    __sshc_cmdesc "$READLINE_LINE"
    printf '\e]633;P;Line=%s;%s%s\a' "$__sshc_n" "$REPLY" "${1-}"
    READLINE_LINE= READLINE_POINT=0
  }
  __sshc_enter() { __sshc_take ';run'; }
  # Where another program paints the screen (Windows' console), Termwire cannot move the prompt
  # under output of a process in the background: a key it sends has bash draw it again there.
  # bash clears the row the cursor is on and draws the prompt's last line there after a command
  # bound to a key ran: the command prints the lines before it.
  __sshc_redraw() {
    local p=${PS1@P}
    p=${p//[$'\001\002']/}
    [[ $p == *$'\n'* ]] && printf '%s\n' "${p%$'\n'*}"
    return 0
  }
  # A name escaped for a mark (in REPLY): backslash doubled, `;` as \x3b.
  __sshc_esc() {
    REPLY=${1//\\/\\\\}
    REPLY=${REPLY//;/\\x3b}
  }
  # The cwd's names (TERMWIRE_LIST: no SFTP to list them), at most 500, dirs end in `/`.
  __sshc_list() {
    [[ -n ${TERMWIRE_LIST-} ]] || return 0
    [[ $PWD == "${__sshc_ld-}" && ${__sshc_hn-} == "${__sshc_lh-}" ]] && return 0
    __sshc_ld=$PWD __sshc_lh=${__sshc_hn-}
    local f out= n=0 REPLY
    for f in * .[!.]* ..?*; do
      [[ -e $f || -L $f ]] || continue
      [[ $f == *[$'\001'-$'\037'$'\177']* ]] && continue
      ((++n > 500)) && break
      __sshc_esc "$f"
      [[ -d $f ]] && REPLY+=/
      out+=";$REPLY"
    done
    local dir home
    __sshc_esc "$PWD"; dir=$REPLY
    __sshc_esc "${HOME-}"; home=$REPLY
    printf '\e]633;P;Files=%s;%s;%s%s\a' "$__sshc_n" \
      "$dir" "$home" "$out"
  }
  # Termwire draws the prompt (TERMWIRE_PROMPT=1): what its context chips show.
  __sshc_prop() {
    local REPLY
    __sshc_esc "$2"
    printf '\e]633;P;%s=%s\a' "$1" "$REPLY"
  }
  # Git for the chips runs in whatever folder the user is in, which may be a repository from
  # anywhere (a download, a shared server): nothing in it may make git run a program. No
  # fsmonitor, hooks, external diff, lazy fetches or optional locks; filter drivers are turned
  # off by name (__sshc_gitc), and without that the changes are not counted.
  __sshc_git() {
    GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 command git --no-pager \
      --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null \
      -c protocol.allow=never -c diff.external= -c status.submoduleSummary=false "$@"
  }
  # Whether git may find a work tree from here: GIT_DIR, or a .git in this folder or one above.
  # Elsewhere the chips start no git at all.
  __sshc_repo() {
    [[ ${GIT_DIR-} ]] && return
    local d=$PWD/
    while [[ $d == */* ]]; do
      d=${d%/*}
      [[ -e $d/.git ]] && return
    done
    return 1
  }
  # The changes (in REPLY), unless that might run a filter driver: when the filters cannot be
  # listed (git before 2.6 has no --name-only) or turned off by name, nothing is counted.
  __sshc_gitc() {
    local -a off=()
    local f names
    names=$(__sshc_git config --name-only --get-regexp '^filter\.')
    (($? <= 1)) || return
    names+=${names:+$'\n'}
    while [[ $names ]]; do
      f=${names%%$'\n'*} names=${names#*$'\n'}
      f=${f#filter.} f=${f%.*}
      [[ $f == *[=\"[:space:]]* ]] && return 1
      off+=(-c "filter.$f.clean=" -c "filter.$f.smudge=" -c "filter.$f.process=" \
        -c "filter.$f.required=false")
    done
    REPLY=$(__sshc_git "${off[@]}" status --porcelain --ignore-submodules=all | wc -l)
    REPLY=${REPLY//[^0-9]/}
  }
  __sshc_ctx() {
    [[ ${TERMWIRE_PROMPT-} == 1 ]] || return 0
    local REPLY
    [[ -n ${__sshc_user-} ]] || __sshc_user=${USER:-$(id -un 2>/dev/null)}
    __sshc_prop User "$__sshc_user"
    __sshc_prop Host "${HOSTNAME%%.*}"
    __sshc_prop Shell bash
    __sshc_prop Venv "${VIRTUAL_ENV##*/}"
    __sshc_prop Conda "${CONDA_DEFAULT_ENV-}"
    local cfg=${KUBECONFIG%%:*} kube= branch= changes=
    cfg=${cfg:-${HOME-}/.kube/config}
    if [[ -r $cfg ]]; then
      kube=$(sed -n 's/^current-context:[[:space:]]*//p' "$cfg" 2>/dev/null)
      kube=${kube%%$'\n'*} kube=${kube//\"/}
    fi
    __sshc_prop Kube "$kube"
    # Errors hidden around all of it: a $(…) with its own redirection takes a process more.
    if __sshc_repo && command -v git >/dev/null; then
      branch=$(__sshc_git symbolic-ref --short -q HEAD)
      # 1: HEAD is a commit (detached); more: git finds no repository it may read here.
      (($? == 1)) && branch=$(__sshc_git rev-parse --short HEAD)
      [[ $branch ]] && __sshc_gitc && changes=$REPLY
    fi 2>/dev/null
    __sshc_prop Git "$branch"
    __sshc_prop GitChanges "$changes"
  }
  # Last in PROMPT_COMMAND (after themes): a line for the chips and one of space, then the line
  # typed on. PS2 (a command left open) marks its input too; Termwire's prompt shows none.
  # When Termwire edits the line, every drawing of the prompt is marked where it starts.
  __sshc_ps1() {
    [[ ${TERMWIRE_PROMPT-} == 1 ]] && PS1='\n\n\[\e]133;B\a\]' PS2='\[\e]133;B\a\]'
    [[ $PS2 == *'\e]133;B'* ]] || PS2+='\[\e]133;B\a\]'
    if [[ -n ${__sshc_editor-} && $PS1 != *'\e]133;P;k=i'* ]]; then
      PS1='\[\e]133;P;k=i\a\]'$PS1
    fi
    return 0
  }
  # The background jobs still running (their process group ids), for Termwire to pin.
  __sshc_jobs() {
    local p q= n='\j'
    # \j: how many jobs there are. With none, there is nothing to look up (a process less).
    n=${n@P}
    ((n)) && for p in $(jobs -p); do kill -0 "$p" 2>/dev/null && q+=${q:+,}$p; done
    printf '\e]633;P;Jobs=%s\a' "$q"
  }
  # The key that stops a background job (it sets __sshc_left), then data keys: ESC [2440~ to
  # ESC [2455~, a half byte each (see integrationKeys.ts in the app), for its process group id
  # (8, the high half first) and the signal (0 INT, 1 TERM, 2 KILL). readline hands them to
  # __sshc_data in the order they came; one without the key before it does nothing, and none is
  # ever typed into the line. Nothing is read from the terminal: readline may have read it
  # already. Only a job of this shell is stopped, and the line typed stays.
  __sshc_left=0 __sshc_v=0
  __sshc_data() {
    ((__sshc_left)) || return 0
    ((--__sshc_left)) && { ((__sshc_v = __sshc_v * 16 + $1)); return 0; }
    local p=$__sshc_v j sig ok= i w=
    case $1 in 0) sig=INT ;; 1) sig=TERM ;; 2) sig=KILL ;; *) return 0 ;; esac
    for j in $(jobs -p); do [[ $j == "$p" ]] && ok=1; done
    if [[ -n $ok ]]; then
      # windows { (local terminals on Windows only) Git Bash and Cygwin cannot signal a Windows
      # program (node, under npm's script): its processes in the job are found first (their
      # names are not where Git Bash's are).
      [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]] && for i in /proc/[0-9]*; do
        j=$(<$i/exename) && [[ $(<$i/pgid) == "$p" && $j != /usr/* && $j != /bin/* ]] && w+=" ${i#/proc/}"
      done 2>/dev/null
      # windows }
      kill -s "$sig" -- "-$p" 2>/dev/null || kill -s "$sig" "$p" 2>/dev/null
      __sshc_wait "$p" 5 .1
      # windows { Ctrl+Break for them (a job's Ctrl+C is off in Windows), or ended with what they
      # started.
      for i in $w; do
        if [[ $sig == KILL ]]; then MSYS_NO_PATHCONV=1 taskkill /F /T /PID "$(<"/proc/$i/winpid")"
        else /usr/bin/kill -f -s QUIT "$i"; fi
        __sshc_wait "$i" 5 .1
      done >/dev/null 2>&1
      # windows }
      for i in $p $w; do kill -0 "$i" 2>/dev/null && __sshc_watch "$p" $w && break; done
    fi
    __sshc_jobs
  }
  # A job asked to stop that still runs (it cleans up first; $2…: its Windows programs, in Git
  # Bash): reported once it ended, from a process of its own, as bash runs no trap while readline
  # waits (the jobs that ran when it was asked to stop and still run then; at most two minutes
  # on). Started from a subshell, it is no job of this shell's.
  __sshc_watch() {
    local p=$1 a= j
    for j in $(jobs -p); do [[ $j != "$p" ]] && a+=" $j"; done
    ( (
      for j; do __sshc_wait "$j" 600 .2; done
      p+=$a a=
      for j in $p; do kill -0 "$j" 2>/dev/null && a+=${a:+,}$j; done
      printf '\e]633;P;Jobs=%s\a' "$a"
    ) & ) 2>/dev/null
  }
  # Waits until process $1 ended, at most $2 times $3 seconds.
  __sshc_wait() {
    local i
    for ((i = 0; i < $2; i++)); do kill -0 "$1" 2>/dev/null && sleep "$3" 2>/dev/null || return 0; done
  }
  # Where another program paints the screen (TERMWIRE_PAINTS: Windows' ConPTY, for Git Bash and
  # WSL), the terminal cannot start the prompt on a line of its own after output that did not
  # end its line (the fresh line of the prompt mark, which it does elsewhere): bash does, as zsh
  # does with PROMPT_SP. A row of spaces wraps onto the next row only when the cursor is not at
  # the start of its row; back to its start, they are cleared.
  [[ ${TERMWIRE_PAINTS-} == 1 ]] && shopt -s checkwinsize
  __sshc_prompt() {
    local ec=$?
    [[ ${TERMWIRE_PAINTS-} == 1 ]] && printf '%*s\r\e[K' "${COLUMNS:-80}" ''
    [[ -z $__sshc_first ]] && printf '\e]133;D;%s\a' "$ec"
    __sshc_first=
    __sshc_osc7
    printf '\e]133;A\a'
    # The keys bound below (with the nonce): what the app sends goes with them.
    [[ -n ${__sshc_stops-}${__sshc_editor-} ]] && printf '\e]633;P;Keys=%s;csi\a' "$__sshc_n"
    [[ -n ${__sshc_editor-} ]] && printf '\e]633;P;Editor=%s;redraw\a' "$__sshc_n"
    [[ -n ${__sshc_stops-} ]] && __sshc_jobs
    [[ -n ${__sshc_nl-} ]] && printf '\e]633;P;Newline=key\a'
    [[ $PS1 == *'\e]133;B'* ]] || PS1+='\[\e]133;B\a\]'
    # Slow (git): after the prompt mark, not holding up the card of the command.
    __sshc_histno
    __sshc_list
    __sshc_ctx
    return "$ec"
  }
  # Keys no keyboard sends, which the app sends: on Shift+Enter to put a line feed into the
  # line (quoted-insert), to stop a background job (with its data keys), and while it edits the
  # line itself, to take what was typed ahead into the shell's line, to draw the prompt again
  # under output of the background, to empty the line before a command is sent and to run it. From bash 5.1, a command bound to a key draws just the line
  # again after it ran (not the prompt on a new line), which stopping a job needs.
  for __sshc_km in emacs vi-insert vi-command; do
    __sshc_i=0
    ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501)) &&
      while ((__sshc_i < 16)) &&
        bind -m $__sshc_km -x "\"\\e[$((2440 + __sshc_i))~\": __sshc_data $__sshc_i"; do
        ((++__sshc_i))
      done
    ((__sshc_i == 16)) && bind -m $__sshc_km -x '"\e[2428~": __sshc_left=9 __sshc_v=0' &&
      __sshc_stops=1
    # Not before bash 4.4 (macOS's 3.2): its commands bound to keys of a keymap fail when the key
    # comes, and it reports no command line (PS0).
    [[ ${TERMWIRE_EDITOR-} == 1 ]] && ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404)) &&
      bind -m $__sshc_km -x '"\e[2429~": __sshc_take' &&
      bind -m $__sshc_km -x '"\e[2431~": __sshc_redraw' &&
      bind -m $__sshc_km -x '"\C-m": __sshc_enter' &&
      bind -m $__sshc_km '"\e[2430~": kill-whole-line' '"\e[2432~": accept-line' \
        '"\C-j": "\C-m"' && __sshc_editor=1
    bind -m $__sshc_km '"\e[2427~": quoted-insert' '"\e[2426~": "\e[2427~\C-j"' &&
      __sshc_nl=1
  done 2>/dev/null
  unset __sshc_km __sshc_i
  # `tw [open] [--wait] FILE[:LINE[:COL]]…`, `tw files|folder|diff|log …`: opened in Termwire.
  # With --wait, returns once the files are closed there (Termwire deletes the marker). Links
  # (scheme://…, mailto:…) among the files go to `tw open` for the browser.
  termwire-open() {
    local c=open f o m= t REPLY r=0
    local -a u=() a=()
    case ${1-} in open | files | folder | diff | log) c=$1; shift ;; esac
    if [[ $c == open ]]; then
      for f; do
        if [[ $f =~ ^[A-Za-z][-A-Za-z0-9+.]*:// || $f =~ ^[Mm][Aa][Ii][Ll][Tt][Oo]: ]]; then u+=("$f"); else a+=("$f"); fi
      done
      if ((${#u[@]})); then
        set -- "${a[@]}"
        [[ $# == 0 || ( $# == 1 && ( ${1-} == --wait || ${1-} == -w ) ) ]] && { termwire-ctl open "${u[@]}"; return; }
      fi
    fi
    if [[ $c == open && ( ${1-} == --wait || ${1-} == -w ) ]]; then
      shift
      t=${TMPDIR:-/tmp}
      m=$(mktemp "${t%/}/termwire-wait-XXXXXXXXXX") || return 1
      c=wait
    fi
    __sshc_esc "$PWD"; o="$c;$REPLY"
    for f in ${m:+"$m"} "$@"; do __sshc_esc "$f"; o+=";$REPLY"; done
    printf '\e]633;P;TermwireOpen=%s;%s\a' "$__sshc_n" "$o"
    ((${#u[@]})) && { termwire-ctl open "${u[@]}"; r=$?; }
    [[ -z $m ]] && return $r
    while [[ -e $m ]]; do sleep 0.2 2>/dev/null || sleep 1; done
    return $r
  }
  # The key for `tw` control requests: in this shell only, not handed to the programs it runs.
  __sshc_ck=${TERMWIRE_CTL_KEY-}
  unset TERMWIRE_CTL_KEY
  # Waits for Termwire's answer in folder $1 (a POSIX sh script, also termwire-browser's end):
  # prints o.1, o.2, … in order, last exits with x's status and its message on standard error.
  # Ctrl+C removes the folder.
  __sshc_w='d=$1 i=1 n=0 w=0; q() { rm -rf -- "$d"; exit "$1"; }; trap "q 130" INT TERM HUP; while :; do if [ -e "$d/o.$i" ]; then cat -- "$d/o.$i"; rm -f -- "$d/o.$i"; i=$((i + 1)) w=0; elif [ -e "$d/x" ]; then [ -e "$d/o.$i" ] && continue; { read -r n; cat >&2; } <"$d/x"; q "${n:-1}"; elif [ -e "$d/q" ] && [ $((n += 1)) -gt 50 ]; then echo "tw: Termwire did not answer" >&2; q 1; elif [ $((w += 1)) -gt 30 ]; then sleep 0.5 2>/dev/null || sleep 1; else sleep 0.1 2>/dev/null || sleep 1; fi; done'
  # termwire-browser { (left out of the script without TERMWIRE_BROWSER)
  # termwire-browser (in REPLY), the $BROWSER of SSH sessions: a POSIX sh script that asks to
  # open its links as `tw open` does, with the key for links (it cannot do anything else). The
  # same in a folder of this user's for all shells (not readable by others), written when it
  # is missing or another.
  __sshc_browser() {
    local d=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}} t x=
    d=${d%/}/termwire-browser-$UID
    mkdir -m 700 -- "$d" 2>/dev/null || [[ -d $d && ! -L $d && -O $d ]] || return 1
    printf -v t '%s\n' '#!/bin/sh' \
      '# Termwire: tw open for programs (the $BROWSER of SSH sessions).' \
      'k=${TERMWIRE_LINK_KEY-} n=$(printf %s "${TERMWIRE_SHELL_INTEGRATION-}" | tr -cd A-Za-z0-9) b=$(printf "\134") t=${TMPDIR:-/tmp}' \
      '[ -n "$k" ] && [ -n "$n" ] && [ $# -gt 0 ] || { echo "usage: termwire-browser URL... (in Termwire)" >&2; exit 2; }' \
      'e() { printf "%s\n" "$1" | sed -e "s/[$b$b]/&&/g" -e "s/;/$b${b}x3b/g"; }' \
      'd=$(mktemp -d "${t%/}/termwire-ctl-XXXXXXXXXX") || exit 2' \
      '{ printf "tw1\n%s\nopen\n" "$k"; for a; do e "$a"; done; } >"$d/q"' \
      'printf "\033]633;P;TermwireCtl=%s;%s\007" "$n" "$(e "$d")" 2>/dev/null >/dev/tty || { rm -rf -- "$d"; echo "tw: no terminal to reach Termwire through" >&2; exit 2; }' \
      'set -- "$d"' "$__sshc_w"
    REPLY=$d/termwire-browser
    [[ ! -L $REPLY && -O $REPLY ]] && IFS= read -r -d '' x <"$REPLY"
    [[ $x == "$t" ]] && return 0
    printf '%s' "$t" >|"$d/.b$$" && chmod 700 "$d/.b$$" && mv -f -- "$d/.b$$" "$REPLY"
  }
  if [[ ${TERMWIRE_BROWSER-} == 1 && -z ${BROWSER-} && -n ${TERMWIRE_LINK_KEY-} ]] && __sshc_browser 2>/dev/null; then
    export BROWSER=$REPLY
  else
    unset TERMWIRE_LINK_KEY
  fi
  unset TERMWIRE_BROWSER
  # termwire-browser }
  # `tw run|send|key|capture|wait|events|ls|close|help|open …` (see control.rs in term-intel): the
  # request goes into a private folder (mktemp -d) with the key, and only the folder is named
  # to Termwire. Termwire takes the request from there and answers into it: o.1, o.2, … to
  # print, last x (the exit status, then a message). `tw send` without text sends standard
  # input. A POSIX sh waits, so that Ctrl+C leaves no folder behind.
  termwire-ctl() {
    local d a p= s=1 t=${TMPDIR:-/tmp} REPLY
    [[ $__sshc_ck ]] || { echo 'tw: this terminal cannot be controlled' >&2; return 2; }
    d=$(mktemp -d "${t%/}/termwire-ctl-XXXXXXXXXX") || return 2
    { printf 'tw1\n%s\n' "$__sshc_ck"; for a; do __sshc_cmdesc "$a"; printf '%s\n' "$REPLY"; done; } >"$d/q"
    if [[ ${1-} == send && ! -t 0 ]]; then
      for a in "${@:2}"; do
        if [[ $p ]]; then p=; elif [[ $a == -t || $a == --target ]]; then p=1; elif [[ $a != -* ]]; then s=; fi
      done
      [[ $s ]] && head -c 65537 >"$d/i"
    fi
    __sshc_esc "$d"
    printf '\e]633;P;TermwireCtl=%s;%s\a' "$__sshc_n" "$REPLY" 2>/dev/null >/dev/tty ||
      { rm -rf -- "$d"; echo 'tw: no terminal to reach Termwire through' >&2; return 2; }
    sh -c "$__sshc_w" sh "$d"
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  [[ -z $(type -t tw) || ( $(type -t tw) == file && $(type -P tw) -ef $(type -P termwire) ) ]] &&
    tw() {
      case ${1-} in
        '' | run | send | key | keys | capture | wait | events | ls | list | close | help | --help | -h) termwire-ctl "$@" ;;
        *) termwire-open "$@" ;;
      esac
    }
  PROMPT_COMMAND="__sshc_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND};__sshc_ps1"
  PS0='$(__sshc_preexec)\e]133;C\a'"${PS0-}"
fi
