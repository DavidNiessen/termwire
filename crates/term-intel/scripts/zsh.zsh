# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for zsh >= 5.1 (opt-in).
# Emits OSC 7 (cwd), OSC 133 A/B/C/D and OSC 633 E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION so other output cannot forge it). Safe to source twice.
# `tw run|send|key|capture|wait|events|ls|close` ask Termwire to control terminals, with the key
# from TERMWIRE_CTL_KEY (moved out of the environment, never printed); `tw open URL` opens links
# in the browser of Termwire's device. With TERMWIRE_BROWSER=1, $BROWSER (unless set) is
# termwire-browser, which opens links with TERMWIRE_LINK_KEY.
# With TERMWIRE_EDITOR=1 Termwire edits the command line itself: the shell runs what it is
# sent, and each drawing of the prompt is marked where it starts (OSC 133;P;k=i), so that
# output of a process in the background is told from it.
if [[ -o interactive && -n ${TERMWIRE_SHELL_INTEGRATION-} && -z ${__sshc_si-} ]]; then
  typeset -g __sshc_si=1 __sshc_ran=
  __sshc_osc7() {
    emulate -L zsh
    setopt no_multibyte
    local s=$PWD out= c
    local -i i
    for (( i = 1; i <= $#s; i++ )); do
      c=$s[i]
      case $c in
        ([-/._~A-Za-z0-9]) out+=$c ;;
        (*) out+=%${(l:2::0:)$(( [##16] #c ))} ;;
      esac
    done
    printf '\e]7;file://%s%s\a' "$HOST" "$out"
  }
  # The working directory's names, for completing file names where the app cannot list them
  # itself (an SSH server without SFTP): only with TERMWIRE_LIST set, after a command or a
  # change of directory, at most 500 names (directories end in `/`).
  __sshc_list() {
    [[ -n ${TERMWIRE_LIST-} ]] || return 0
    [[ $PWD == "${__sshc_ld-}" && -z $1 ]] && return 0
    emulate -L zsh
    typeset -g __sshc_ld=$PWD
    local f e out= dir home
    local -a names
    names=( *(DN[1,500]) )
    for f in $names; do
      [[ $f == *[$'\001'-$'\037'$'\177']* ]] && continue
      e=${f//\\/\\\\}
      e=${e//;/\\x3b}
      [[ -d $f ]] && e+=/
      out+=";$e"
    done
    dir=${PWD//\\/\\\\}
    dir=${dir//;/\\x3b}
    home=${HOME//\\/\\\\}
    home=${home//;/\\x3b}
    printf '\e]633;P;Files=%s;%s;%s%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" \
      "$dir" "$home" "$out"
  }
  # Termwire draws the prompt (TERMWIRE_PROMPT=1): what its context chips show.
  __sshc_prop() {
    emulate -L zsh
    local v=${2//\\/\\\\}
    v=${v//;/\\x3b}
    printf '\e]633;P;%s=%s\a' "$1" "$v"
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
    [[ -n ${GIT_DIR-} ]] && return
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
    local -a off
    local f names
    names=$(__sshc_git config --name-only --get-regexp '^filter\.')
    (( $? <= 1 )) || return
    for f in ${(f)names}; do
      f=${f#filter.} f=${f%.*}
      [[ $f == *[=\"[:space:]]* ]] && return 1
      off+=(-c "filter.$f.clean=" -c "filter.$f.smudge=" -c "filter.$f.process=" \
        -c "filter.$f.required=false")
    done
    REPLY=$(__sshc_git "${off[@]}" status --porcelain --ignore-submodules=all | wc -l)
    REPLY=${REPLY//[^0-9]/}
  }
  __sshc_ctx() {
    emulate -L zsh
    [[ ${TERMWIRE_PROMPT-} == 1 ]] || return 0
    __sshc_prop User "${USERNAME-}"
    __sshc_prop Host "${HOST%%.*}"
    __sshc_prop Shell zsh
    __sshc_prop Venv "${VIRTUAL_ENV:t}"
    __sshc_prop Conda "${CONDA_DEFAULT_ENV-}"
    local cfg=${KUBECONFIG%%:*} kube= branch= changes= REPLY
    cfg=${cfg:-${HOME-}/.kube/config}
    if [[ -r $cfg ]]; then
      kube=$(sed -n 's/^current-context:[[:space:]]*//p' "$cfg" 2>/dev/null)
      kube=${${kube%%$'\n'*}//\"/}
    fi
    __sshc_prop Kube "$kube"
    if (( $+commands[git] )) && __sshc_repo; then
      branch=$(__sshc_git symbolic-ref --short -q HEAD)
      # 1: HEAD is a commit (detached); more: git finds no repository it may read here.
      (( $? == 1 )) && branch=$(__sshc_git rev-parse --short HEAD)
      [[ -n $branch ]] && __sshc_gitc && changes=$REPLY
    fi 2>/dev/null
    __sshc_prop Git "$branch"
    __sshc_prop GitChanges "$changes"
  }
  # The background jobs still running (their process group ids), for Termwire to pin.
  zmodload -i zsh/parameter 2>/dev/null
  __sshc_jobs() {
    emulate -L zsh
    local e q=
    for e in ${(v)jobstates}; do
      [[ $e == running:* ]] && q+=${q:+,}${${e#*:*:}%%=*}
    done
    printf '\e]633;P;Jobs=%s\a' "$q"
  }
  # The key that stops a background job (__sshc_stop_key), then data keys: ESC [2440~ to
  # ESC [2455~, a half byte each (see integrationKeys.ts in the app), for its process group id
  # (8, the high half first) and the signal (0 INT, 1 TERM, 2 KILL). zle hands them to
  # __sshc_data in the order they came; one without the key before it does nothing, and none is
  # ever typed into the line. Nothing is read from the terminal: zle may have read it already.
  # Only a job of this shell is stopped, and the line typed stays.
  typeset -gi __sshc_left=0 __sshc_v=0
  __sshc_stop_key() { __sshc_left=9 __sshc_v=0; }
  __sshc_data() {
    emulate -L zsh
    (( __sshc_left )) || return 0
    local d=$(( ${KEYS[3,6]} - 2440 )) p=$__sshc_v e sig ok= i
    (( --__sshc_left )) && { (( __sshc_v = __sshc_v * 16 + d )); return 0; }
    case $d in (0) sig=INT ;; (1) sig=TERM ;; (2) sig=KILL ;; (*) return 0 ;; esac
    for e in ${(v)jobstates}; do [[ ${${e#*:*:}%%=*} == $p ]] && ok=1; done
    if [[ -n $ok ]]; then
      kill -s $sig -- -$p 2>/dev/null || kill -s $sig $p 2>/dev/null
      for i in {1..5}; do kill -0 $p 2>/dev/null || break; sleep 0.1 2>/dev/null || break; done
    fi
    __sshc_jobs
  }
  # A job that ends while the prompt waits is reported then (unless a trap of the user's is set).
  if (( ! $+functions[TRAPCHLD] )); then
    TRAPCHLD() { [[ -n ${__sshc_idle-} ]] && __sshc_jobs; return 0 }
  fi
  __sshc_precmd() {
    local ec=$?
    [[ -n $__sshc_ran ]] && printf '\e]133;D;%s\a' "$ec"
    __sshc_osc7
    printf '\e]133;A\a\e]633;P;Newline=key\a'
    # The keys bound below (with the nonce): what the app sends goes with them.
    printf '\e]633;P;Keys=%s;csi\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
    [[ ${TERMWIRE_EDITOR-} == 1 ]] &&
      printf '\e]633;P;Editor=%s;redraw\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
    __sshc_jobs
    # Slow (git): after the prompt mark, not holding up the card of the command.
    __sshc_list "$__sshc_ran"
    __sshc_ran=
    __sshc_ctx
  }
  # A command line escaped for a mark (in REPLY): `\`, `;` and control characters as \xHH.
  __sshc_cmdesc() {
    emulate -L zsh
    REPLY=${1//\\/\\\\}
    REPLY=${REPLY//;/\\x3b}
    REPLY=${REPLY//$'\n'/\\x0a}
    REPLY=${REPLY//$'\r'/\\x0d}
    REPLY=${REPLY//$'\a'/\\x07}
    REPLY=${REPLY//$'\e'/\\x1b}
  }
  # Keys no keyboard sends, which the app sends: on Shift+Enter to put a new line into the
  # command, to stop a background job, and while it edits the command line itself, to take
  # what was typed ahead into the shell's line (reported, and taken out of the line), to draw
  # the prompt again under output of the background, to empty the line before a command is
  # sent and to run it. Enter in the shell's own line then runs nothing: the line is reported
  # to run (`;run`), and Termwire sends it back to run.
  __sshc_newline() { LBUFFER+=$'\n'; }
  __sshc_take() {
    emulate -L zsh
    local REPLY
    __sshc_cmdesc "$BUFFER"
    printf '\e]633;P;Line=%s;%s%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" "$REPLY" "${1-}"
    BUFFER=
  }
  __sshc_enter() { __sshc_take ';run'; }
  # Where another program paints the screen (Windows' console), Termwire cannot move the prompt
  # under output of a process in the background: zle draws it again on the next row (as after
  # its own report that a job ended), the output above it kept.
  __sshc_redraw() { zle -I; }
  zle -N __sshc_newline
  zle -N __sshc_stop_key
  zle -N __sshc_data
  zle -N __sshc_take
  zle -N __sshc_enter
  zle -N __sshc_redraw
  () {
    local km i
    for km in emacs viins vicmd; do
      bindkey -M $km '\e[2426~' __sshc_newline
      bindkey -M $km '\e[2428~' __sshc_stop_key
      for i in {0..15}; do bindkey -M $km "\e[$(( 2440 + i ))~" __sshc_data; done
      bindkey -M $km '\e[2429~' __sshc_take
      bindkey -M $km '\e[2430~' kill-buffer
      if [[ ${TERMWIRE_EDITOR-} == 1 ]]; then
        bindkey -M $km '\e[2431~' __sshc_redraw
        bindkey -M $km '\e[2432~' accept-line
        bindkey -M $km '^M' __sshc_enter
        bindkey -M $km '^J' __sshc_enter
      fi
    done
  }
  __sshc_mark_b() {
    # The prompt waits from here (see TRAPCHLD).
    typeset -g __sshc_idle=1
    # Termwire draws the prompt: a line for its chips and one of space, then the line typed on.
    # PS2 (a command left open) marks its input too; Termwire's prompt shows none.
    if [[ ${TERMWIRE_PROMPT-} == 1 ]]; then
      PS1=$'\n\n%{\e]133;B\a%}' PS2=$'%{\e]133;B\a%}' RPS1=
    else
      [[ $PS1 == *$'\e]133;B'* ]] || PS1+=$'%{\e]133;B\a%}'
      [[ $PS2 == *$'\e]133;B'* ]] || PS2+=$'%{\e]133;B\a%}'
    fi
    # Termwire edits the line: every drawing of the prompt is marked where it starts, and
    # nothing is drawn on its right (the line typed on is Termwire's).
    if [[ ${TERMWIRE_EDITOR-} == 1 ]]; then
      [[ $PS1 == *$'\e]133;P;k=i'* ]] || PS1=$'%{\e]133;P;k=i\a%}'$PS1
      RPS1= RPROMPT=
    fi
  }
  __sshc_preexec() {
    emulate -L zsh
    __sshc_ran=1
    __sshc_idle=
    local REPLY
    __sshc_cmdesc "$1"
    printf '\e]633;E;%s;%s\a\e]133;C\a' "$REPLY" "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
  }
  # `tw [open] [--wait] FILE[:LINE[:COL]]…`, `tw files|folder [DIR]`, `tw diff A B`, `tw log FILE`: opened in
  # Termwire. With --wait, returns once the files are closed there (Termwire deletes the marker).
  termwire-open() {
    emulate -L zsh
    local c=open f o e m= t r=0
    local -a u a
    case ${1-} in open|files|folder|diff|log) c=$1; shift ;; esac
    # Links (scheme://…, mailto:…) among the files go to `tw open` for the browser.
    if [[ $c == open ]]; then
      for f in "$@"; do
        if [[ $f =~ '^[A-Za-z][-A-Za-z0-9+.]*://' || $f =~ '^[Mm][Aa][Ii][Ll][Tt][Oo]:' ]]; then u+=("$f"); else a+=("$f"); fi
      done
      if (( $#u )); then
        set -- "${a[@]}"
        [[ $# == 0 || ( $# == 1 && ( ${1-} == --wait || ${1-} == -w ) ) ]] && { termwire-ctl open "${u[@]}"; return }
      fi
    fi
    if [[ $c == open && ( ${1-} == --wait || ${1-} == -w ) ]]; then
      shift
      t=${TMPDIR:-/tmp}
      m=$(mktemp "${t%/}/termwire-wait-XXXXXXXXXX") || return 1
      c=wait
    fi
    o=$c
    for f in "$PWD" ${m:+"$m"} "$@"; do e=${f//\\/\\\\}; o+=";${e//;/\\x3b}"; done
    printf '\e]633;P;TermwireOpen=%s;%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" "$o"
    (( $#u )) && { termwire-ctl open "${u[@]}"; r=$? }
    [[ -z $m ]] && return $r
    while [[ -e $m ]]; do sleep 0.2 2>/dev/null || sleep 1; done
    return $r
  }
  # The key for `tw` control requests: in this shell only, not handed to the programs it runs.
  typeset -g __sshc_ck=${TERMWIRE_CTL_KEY-}
  unset TERMWIRE_CTL_KEY
  # Waits for Termwire's answer in folder $1, as in the bash script.
  typeset -g __sshc_w='d=$1 i=1 n=0 w=0; q() { rm -rf -- "$d"; exit "$1"; }; trap "q 130" INT TERM HUP; while :; do if [ -e "$d/o.$i" ]; then cat -- "$d/o.$i"; rm -f -- "$d/o.$i"; i=$((i + 1)) w=0; elif [ -e "$d/x" ]; then [ -e "$d/o.$i" ] && continue; { read -r n; cat >&2; } <"$d/x"; q "${n:-1}"; elif [ -e "$d/q" ] && [ $((n += 1)) -gt 50 ]; then echo "tw: Termwire did not answer" >&2; q 1; elif [ $((w += 1)) -gt 30 ]; then sleep 0.5 2>/dev/null || sleep 1; else sleep 0.1 2>/dev/null || sleep 1; fi; done'
  # termwire-browser { (left out of the script without TERMWIRE_BROWSER)
  # termwire-browser (in REPLY), the $BROWSER of SSH sessions, as in the bash script.
  __sshc_browser() {
    emulate -L zsh
    local d=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}} t x=
    local -a l
    d=${d%/}/termwire-browser-$UID
    mkdir -m 700 -- $d 2>/dev/null || [[ -d $d && ! -L $d && -O $d ]] || return 1
    l=('#!/bin/sh' \
      '# Termwire: tw open for programs (the $BROWSER of SSH sessions).' \
      'k=${TERMWIRE_LINK_KEY-} n=$(printf %s "${TERMWIRE_SHELL_INTEGRATION-}" | tr -cd A-Za-z0-9) b=$(printf "\134") t=${TMPDIR:-/tmp}' \
      '[ -n "$k" ] && [ -n "$n" ] && [ $# -gt 0 ] || { echo "usage: termwire-browser URL... (in Termwire)" >&2; exit 2; }' \
      'e() { printf "%s\n" "$1" | sed -e "s/[$b$b]/&&/g" -e "s/;/$b${b}x3b/g"; }' \
      'd=$(mktemp -d "${t%/}/termwire-ctl-XXXXXXXXXX") || exit 2' \
      '{ printf "tw1\n%s\nopen\n" "$k"; for a; do e "$a"; done; } >"$d/q"' \
      'printf "\033]633;P;TermwireCtl=%s;%s\007" "$n" "$(e "$d")" 2>/dev/null >/dev/tty || { rm -rf -- "$d"; echo "tw: no terminal to reach Termwire through" >&2; exit 2; }' \
      'set -- "$d"' "$__sshc_w")
    t=${(F)l}$'\n'
    REPLY=$d/termwire-browser
    [[ ! -L $REPLY && -O $REPLY ]] && IFS= read -r -d '' x <$REPLY
    [[ $x == "$t" ]] && return 0
    printf '%s' "$t" >|$d/.b$$ && chmod 700 $d/.b$$ && mv -f -- $d/.b$$ $REPLY
  }
  if [[ ${TERMWIRE_BROWSER-} == 1 && -z ${BROWSER-} && -n ${TERMWIRE_LINK_KEY-} ]] && __sshc_browser 2>/dev/null; then
    export BROWSER=$REPLY
  else
    unset TERMWIRE_LINK_KEY
  fi
  unset TERMWIRE_BROWSER
  # termwire-browser }
  # `tw run|send|key|capture|wait|events|ls|close|help|open …`, as in the bash script.
  termwire-ctl() {
    emulate -L zsh
    local d a p= s=1 t=${TMPDIR:-/tmp} REPLY
    [[ -n $__sshc_ck ]] || { print -u2 'tw: this terminal cannot be controlled'; return 2 }
    d=$(mktemp -d "${t%/}/termwire-ctl-XXXXXXXXXX") || return 2
    { printf 'tw1\n%s\n' "$__sshc_ck"; for a in "$@"; do __sshc_cmdesc "$a"; printf '%s\n' "$REPLY"; done } >$d/q
    if [[ ${1-} == send && ! -t 0 ]]; then
      for a in "${@[2,-1]}"; do
        if [[ -n $p ]]; then p=; elif [[ $a == -t || $a == --target ]]; then p=1; elif [[ $a != -* ]]; then s=; fi
      done
      [[ -n $s ]] && head -c 65537 >$d/i
    fi
    a=${d//\\/\\\\}
    printf '\e]633;P;TermwireCtl=%s;%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" "${a//;/\\x3b}" 2>/dev/null >/dev/tty ||
      { rm -rf -- $d; print -u2 'tw: no terminal to reach Termwire through'; return 2 }
    sh -c "$__sshc_w" sh "$d"
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  if (( ! $+functions[tw] && ! $+aliases[tw] )) &&
    [[ -z ${commands[tw]-} || $commands[tw] -ef ${commands[termwire]-} ]]; then
    tw() {
      case ${1-} in
        ('' | run | send | key | keys | capture | wait | events | ls | list | close | help | --help | -h) termwire-ctl "$@" ;;
        (*) termwire-open "$@" ;;
      esac
    }
  fi
  typeset -ga precmd_functions preexec_functions
  # Capture $? first, add the B mark last (after themes that rebuild PS1).
  precmd_functions=(__sshc_precmd ${precmd_functions:#__sshc_*} __sshc_mark_b)
  preexec_functions+=(__sshc_preexec)
fi
