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
    # After the user's commands: a line `history -n` took from another shell's history is not
    # this shell's next command (see __sshc_preexec).
    __sshc_histno
    [[ ${TERMWIRE_PROMPT-} == 1 ]] && PS1='\n\n\[\e]133;B\a\]' PS2='\[\e]133;B\a\]'
    [[ $PS2 == *'\e]133;B'* ]] || PS2+='\[\e]133;B\a\]'
    if [[ -n ${__sshc_editor-} && $PS1 != *'\e]133;P;k=i'* ]]; then
      PS1='\[\e]133;P;k=i\a\]'$PS1
    fi
    return 0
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
    [[ -n ${__sshc_editor-} ]] && printf '\e]633;P;Keys=%s;csi\a\e]633;P;Editor=%s;redraw\a' \
      "$__sshc_n" "$__sshc_n"
    [[ -n ${__sshc_nl-} ]] && printf '\e]633;P;Newline=key\a'
    [[ $PS1 == *'\e]133;B'* ]] || PS1+='\[\e]133;B\a\]'
    # The line typed next is at the prompt (see __sshc_bgkey); what ran the last one is put back.
    if [[ -n ${__sshc_bgon-} ]]; then
      __sshc_bgend
      __sshc_bgp=1
      unset __sshc_bgc __sshc_rw
    fi
    # Slow (git): after the prompt mark, not holding up the card of the command.
    __sshc_list
    __sshc_ctx
    return "$ec"
  }
  # Keys no keyboard sends, which the app sends: on Shift+Enter to put a line feed into the
  # line (quoted-insert), and while it edits the line itself, to take what was typed ahead
  # into the shell's line, to draw the prompt again under output of the background, to empty
  # the line before a command is sent and to run it.
  for __sshc_km in emacs vi-insert vi-command; do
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
  unset __sshc_km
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
    # Git Bash and Cygwin: Termwire reads the folder by its Windows path.
    a=$d
    [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]] && a=$(cygpath -w "$d")
    __sshc_esc "$a"
    printf '\e]633;P;TermwireCtl=%s;%s\a' "$__sshc_n" "$REPLY" 2>/dev/null >/dev/tty ||
      { rm -rf -- "$d"; echo 'tw: no terminal to reach Termwire through' >&2; return 2; }
    sh -c "$__sshc_w" sh "$d"
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  if [[ -z $(type -t tw) || ( $(type -t tw) == file && $(type -P tw) -ef $(type -P termwire) ) ]]; then
    __sshc_tw=1
    tw() {
      case ${1-} in
        '' | run | send | key | keys | capture | wait | events | ls | list | close | help | --help | -h) termwire-ctl "$@" ;;
        *) termwire-open "$@" ;;
      esac
    }
  fi
  # termwire-bg { (left out of the script without TERMWIRE_BG)
  # Background blocks (TERMWIRE_BG=1, see background.rs in term-intel): each command of a line
  # sent to the background (`npm run dev &`) runs in a hidden shell that Termwire starts next
  # to this one, with this shell's context as it is when that command's turn comes (after a
  # `cd web;` before it), instead of as a job of this shell. The key that runs the line first
  # hands it to __sshc_bgkey, which has bash run another line in its place: the line as
  # typed, with each of those commands replaced by `__sshc_bg N`. The screen, the history and
  # Termwire's command block keep the line as typed: an alias for its first word (`npm`) runs
  # the other line, and the rest of the line typed is a comment after it. Where no alias can
  # (the line starts with `./run`, a quote or `(`, or has more lines than one), the shell's
  # line is replaced, and the screen shows that instead. Not before bash 5.1: after a command
  # bound to a key, an older bash draws its prompt again on a new line (at every Enter).
  # The commands of a line sent to the background (for __sshc_bgkey): where each starts, where
  # its `&` is and how long that is, in __sshc_bs, __sshc_be and __sshc_bl. Only an `&` that
  # ends a command of the line itself counts: not one in quotes, in $(…), in a group, a loop
  # or a function, and not one of a redirection (`&>`, `2>&1`). Fails for a line that is not
  # to be touched: one with a here-document, or one that is not complete (bash reads more
  # lines for it) or not valid. The stack (st) holds what is open: " and ` quotes, B ${, A
  # $((, a ((, p a parenthesis in those or in a pattern, S $( <( >(, P a subshell, G {, D [[,
  # fi, done, and for case: CH up to `in`, CP a pattern up to its `)`, CC the commands.
  __sshc_bglex() {
    local s=$1 c d w t n=${#1} i=0 cmd=1 word= pat= start=-1 fn= more=
    local q="^([^\\\\']|\\\\.)*'"
    local -a st=()
    __sshc_bs=() __sshc_be=() __sshc_bl=()
    while ((i < n)); do
      c=${s:i:1} d=${s:i+1:1} t=
      ((${#st[@]})) && t=${st[-1]}
      # In quotes and expansions, little counts.
      if [[ $t == [\"\`BAap] ]]; then
        if [[ $c == \\ ]]; then
          ((i += 2)); continue
        elif [[ $c == \` ]]; then
          if [[ $t == \` ]]; then unset 'st[-1]'; word=1 cmd=; else st+=(\`); fi
          ((i++)); continue
        elif [[ $t == \` ]]; then
          ((i++)); continue
        fi
        case $c in
          \") if [[ $t == \" ]]; then unset 'st[-1]'; word=1 cmd=; else st+=(\"); fi ;;
          \')
            # A quote only where the shell takes it for one (not in "${x:-'…'}").
            if [[ $t != \" && " ${st[*]} " != *' " '* ]]; then
              w=${s:i+1}
              [[ $w == *\'* ]] || return 1
              w=${w%%\'*}
              ((i += ${#w} + 1))
            fi ;;
          \}) [[ $t == B ]] && { unset 'st[-1]'; word=1 cmd=; } ;;
          \() [[ $t == [Aap] ]] && st+=(p) ;;
          \))
            if [[ $t == p ]]; then
              unset 'st[-1]'
            elif [[ $t == [Aa] ]]; then
              [[ $d == ')' ]] || return 1
              unset 'st[-1]'
              [[ $t == A ]] && word=1
              cmd=; ((i++))
            fi ;;
        esac
        if [[ $c != \$ ]]; then ((i++)); continue; fi
      elif [[ $t == CP ]]; then
        # A case pattern: `(` before it, `|` between its words, `)` after it, or `esac`.
        case $c in
          [[:space:]]) ((i++)); continue ;;
          \() [[ -n $pat ]] && st+=(p)
            pat=1; ((i++)); continue ;;
          \)) st[-1]=CC cmd=1 word=; ((i++)); continue ;;
          \|) pat=1; ((i++)); continue ;;
          \#) [[ -z $pat ]] && { w=${s:i}; w=${w%%$'\n'*}; ((i += ${#w})); continue; } ;;
          e) w=${s:i+4:1}
            if [[ -z $pat && ${s:i:4} == esac && ( -z $w || $w == [[:space:]\;\&\|\)\<\>] ) ]]; then
              unset 'st[-1]'; cmd= word=1; ((i += 4)); continue
            fi ;;
        esac
        pat=1
      fi
      # Where a command of the line itself starts.
      if ((!${#st[@]} && start < 0)) && [[ $c != [[:space:]\;\&\|] && ( $c != \# || -n $word ) ]]; then
        start=$i
      fi
      case $c in
        [[:space:]])
          word=
          if [[ $c == $'\n' && -z $more ]]; then
            cmd=1
            ((${#st[@]})) || start=-1 fn=
          fi
          ((i++)); continue ;;
        \#)
          if [[ -z $word ]]; then
            w=${s:i}; w=${w%%$'\n'*}; ((i += ${#w})); continue
          fi
          cmd=; ((i++)); continue ;;
        \;)
          if [[ $d == [\;\&] ]]; then
            # The end of a case's commands: `;;`, `;&`, `;;&`.
            [[ $t == CC ]] || return 1
            st[-1]=CP pat= word=
            ((i += 2))
            [[ $d == ';' && ${s:i:1} == '&' ]] && ((i++))
            continue
          fi
          ((${#st[@]})) || { ((start >= 0)) || return 1; start=-1 fn=; }
          cmd=1 word= more=; ((i++)); continue ;;
        \&)
          if [[ $d == '&' ]]; then
            cmd=1 word= more=1; ((i += 2)); continue
          elif [[ $d == '>' ]]; then
            # &> and &>>: a redirection.
            word=; ((i += 2))
            while [[ ${s:i:1} == [\>\|\!] ]]; do ((i++)); done
            continue
          fi
          if ((!${#st[@]})); then
            ((start >= 0)) || return 1
            [[ -n $fn ]] || { __sshc_bs+=("$start") __sshc_be+=("$i") __sshc_bl+=(1); }
            start=-1 fn=
            w=${s:i+1}
            w=${w#"${w%%[![:space:]]*}"}
            [[ $w == [\;\&\|\)]* ]] && return 1
          fi
          cmd=1 word= more=; ((i++)); continue ;;
        \|)
          [[ $d == [\|\&] ]] && ((i++))
          cmd=1 word= more=1; ((i++)); continue ;;
        \()
          if [[ -n $word ]]; then
            # A pattern's group (extglob's @(…)).
            st+=(p)
          elif [[ -n $cmd && $d == '(' ]]; then
            st+=(a); ((i++))
          else
            st+=(P) cmd=1
          fi
          more=; ((i++)); continue ;;
        \))
          case $t in
            P) cmd= word= ;;
            S) cmd= word=1 ;;
            *) return 1 ;;
          esac
          unset 'st[-1]'; ((i++)); continue ;;
        [\<\>])
          more=
          if [[ $d == '(' ]]; then
            st+=(S) cmd=1 word=; ((i += 2)); continue
          fi
          # A here-document (not a here-string <<<).
          [[ $c$d == '<<' && ${s:i+2:1} != '<' ]] && return 1
          ((i++))
          while [[ ${s:i:1} == [\<\>\&\|] ]]; do ((i++)); done
          word=; continue ;;
        \\)
          ((i + 1 < n)) || return 1
          # A line continued.
          [[ $d == $'\n' ]] && { ((i += 2)); continue; }
          word=1 cmd= more=; ((i += 2)); continue ;;
        \')
          w=${s:i+1}
          [[ $w == *\'* ]] || return 1
          w=${w%%\'*}
          word=1 cmd= more=; ((i += ${#w} + 2)); continue ;;
        \") st+=(\") word=1 cmd= more=; ((i++)); continue ;;
        \`) st+=(\`) word=1 cmd= more=; ((i++)); continue ;;
        \$) ;;
        *)
          more=
          # (A reserved word is short: the next 32 characters tell.)
          w=${s:i:32}
          w=${w%%[[:space:]\;\&\|\(\)\<\>\'\"\\\$\`]*}
          d=${s:i+${#w}:1}
          # A word of its own (no quotes, no $): it may be a reserved word.
          if [[ -z $word && -n $w && ( -z $d || $d == [[:space:]\;\&\|\(\)\<\>] ) ]]; then
            case $t:$w in
              CH:in) st[-1]=CP pat= cmd= word=1; ((i += 2)); continue ;;
              D:]]) unset 'st[-1]'; cmd= word=1; ((i += 2)); continue ;;
            esac
            if [[ -n $cmd || $fn == 2 ]]; then
              if [[ ${s:i+${#w}:32} =~ ^[[:blank:]]*\([[:blank:]]*\) ]]; then
                # `name ()`: a function's definition, its body next.
                fn=1 cmd=1 word=; ((i += ${#w} + ${#BASH_REMATCH[0]})); continue
              fi
              if [[ $fn == 2 ]]; then
                # The name after `function`.
                fn=1 cmd=1 word=1; ((i += ${#w})); continue
              fi
              case $w in
                '{') st+=(G) ;;
                '}' | fi | done | esac)
                  case $t:$w in
                    'G:}' | fi:fi | done:done | CC:esac) unset 'st[-1]' ;;
                    *) return 1 ;;
                  esac ;;
                '[[') st+=(D) ;;
                if) st+=(fi) ;;
                while | until | for | select) st+=(done) ;;
                case) st+=(CH) ;;
                function) fn=2 ;;
              esac
              case $w in
                '{' | if | then | else | elif | do | while | until | for | select | '!' | time) cmd=1 ;;
                *) cmd= ;;
              esac
              word=1; ((i += ${#w})); continue
            fi
          fi
          word=1 cmd=; ((i++)); continue ;;
      esac
      # `$`: a parameter, a command or arithmetic, or a quote.
      case $d in
        \()
          if [[ ${s:i+2:1} == '(' ]]; then
            st+=(A); ((i += 3))
          else
            st+=(S); ((i += 2))
          fi ;;
        \{) st+=(B); ((i += 2)) ;;
        \") st+=(\"); ((i += 2)) ;;
        \')
          if [[ $t == \" ]]; then
            ((i++))
          else
            w=${s:i+2}
            [[ $w =~ $q ]] || return 1
            ((i += ${#BASH_REMATCH[0]} + 2))
          fi ;;
        [\$\!\?\#\@\*0-9_-]) ((i += 2)) ;;
        *) ((i++)) ;;
      esac
      if [[ $d == '(' && ${st[-1]} == S ]]; then
        cmd=1 word=
      elif [[ $t != [\"\`BAap] ]]; then
        word=1 cmd= more=
      fi
    done
    ((!${#st[@]})) && [[ -z $more ]]
  }
  # The alias, shell options and HISTIGNORE that run a line in place of the one typed, put
  # back as they were (when that line starts, and at the next prompt in case it never did).
  __sshc_bgend() {
    if [[ -n ${__sshc_bgw-} ]]; then
      if [[ -n $__sshc_bgwh ]]; then
        BASH_ALIASES[$__sshc_bgw]=$__sshc_bgwa
      else
        unalias -- "$__sshc_bgw" 2>/dev/null
      fi
      __sshc_bgw=
    fi
    ((${#__sshc_bgu[@]})) && shopt -u "${__sshc_bgu[@]}"
    __sshc_bgu=()
    case ${__sshc_bghi-} in
      -) unset HISTIGNORE ;;
      =*) HISTIGNORE=${__sshc_bghi#=} ;;
    esac
    __sshc_bghi=
  }
  # Whether bash would keep line $1 in its history (as HISTCONTROL and HISTIGNORE say).
  __sshc_bgkeep() {
    local h p l=
    [[ -o history ]] || return 1
    [[ :${HISTCONTROL-}: =~ :ignore(space|both): && $1 == [[:space:]]* ]] && return 1
    h=$(HISTTIMEFORMAT= builtin history 1)
    [[ $h =~ ^[[:space:]]*[0-9]+[*]?[[:space:]]+(.*)$ ]] && l=${BASH_REMATCH[1]}
    [[ :${HISTCONTROL-}: =~ :ignore(dups|both): && $1 == "$l" ]] && return 1
    h=${HISTIGNORE-}
    while [[ -n $h ]]; do
      p=${h%%:*} h=${h#"$p"} h=${h#:}
      if [[ $p == '&' ]]; then [[ $1 == "$l" ]] && return 1; else [[ $1 == $p ]] && return 1; fi
    done
    return 0
  }
  # On the key that runs the line: only at the prompt, not for the lines bash reads after one
  # it needs more for (a loop typed over several lines, a here-document), which __sshc_bglex
  # tells (__sshc_bgp is set again at the next prompt).
  __sshc_bgkey() {
    __sshc_bgend
    [[ -n ${__sshc_bgp-} ]] || return 0
    # Bytes, not characters: bash takes characters out of a long line much faster so.
    local LC_ALL=C
    local s=$READLINE_LINE w x i k=0 r= p=0 h=${histchars-!^}
    __sshc_bglex "$s" || { __sshc_bgp=; return 0; }
    ((${#__sshc_bs[@]})) || return 0
    # A history expansion (!!, ^a^b) changes the line after this: it is left as it is.
    if [[ $- == *H* && -n $h ]]; then
      [[ $s == *"${h:0:1}"[![:space:]=\(]* || ( -n ${h:1:1} && $s == "${h:1:1}"* ) ]] && return 0
    fi
    __sshc_bgc=()
    for i in "${!__sshc_bs[@]}"; do
      x=${s:__sshc_bs[i]:__sshc_be[i]-__sshc_bs[i]}
      __sshc_bgc[++k]=${x%"${x##*[![:space:]]}"}
      r+=${s:p:__sshc_bs[i]-p}"__sshc_bg $k \"\$@\";"
      ((p = __sshc_be[i] + __sshc_bl[i]))
    done
    __sshc_rw=$r${s:p}
    # The alias: for a first word bash takes for one (bash's own words such as `while` too).
    w=${s#"${s%%[![:space:]]*}"}
    w=${w%%[[:space:]\;\&\|\(\)\<\>]*}
    if [[ $s != *$'\n'* && ! -o posix && -n $w && $w != *[!-[:alnum:]_.:,+@%{}\!\[\]]* ]]; then
      __sshc_bgw=$w __sshc_bgwh=${BASH_ALIASES[$w]+1} __sshc_bgwa=${BASH_ALIASES[$w]-}
      shopt -q expand_aliases || __sshc_bgu+=(expand_aliases)
      shopt -q interactive_comments || __sshc_bgu+=(interactive_comments)
      ((${#__sshc_bgu[@]})) && shopt -s "${__sshc_bgu[@]}"
      BASH_ALIASES[$w]='__sshc_bgend;eval -- "$__sshc_rw" #'
      return 0
    fi
    # The line replaced: the one typed goes into the history here, where bash would keep it,
    # and the one run in its place does not (HISTIGNORE until it starts).
    __sshc_bgkeep "$s" && history -s -- "$s"
    __sshc_bghi=${HISTIGNORE+=$HISTIGNORE}
    __sshc_bghi=${__sshc_bghi:--}
    HISTIGNORE='*'
    READLINE_LINE='__sshc_bgend;eval -- "$__sshc_rw"'
    READLINE_POINT=${#READLINE_LINE}
  }
  # The runner of command $2 sent to the background, which deletes its folder $1 (see
  # background.rs): a bash script that restores the context of this shell (the positional
  # parameters follow), reports that it starts the command (with the nonce) and runs it at its
  # top level. Its locals, and those of __sshc_bg, are named like the integration's own,
  # which it leaves out.
  __sshc_bgsnap() {
    local __sshc_v __sshc_a __sshc_k=' '
    local -a __sshc_l
    printf '%s\n' '# Termwire: a command sent to the background, in a hidden shell of its own.'
    printf 'cd -- %q 2>/dev/null || { echo %q >&2; cd -- %q; }\n' "$PWD" \
      "termwire: cannot go to $PWD, running in ${HOME:-/}" "${HOME:-/}"
    umask -p
    # The environment: as in this shell (but the terminal's size, which is the hidden one's).
    mapfile -t __sshc_l < <(compgen -v)
    for __sshc_v in "${__sshc_l[@]}"; do
      [[ ${!__sshc_v@a} == *x* ]] && __sshc_k+="$__sshc_v "
    done
    printf '__sshc_k=%q\n' "$__sshc_k"
    printf '%s\n' 'for __sshc_n in $(compgen -e); do' \
      '  case $__sshc_k in *" $__sshc_n "*) ;; *) case $__sshc_n in COLUMNS | LINES | TERM) ;; *) unset -v "$__sshc_n" ;; esac ;; esac' \
      'done' 'unset __sshc_k __sshc_n' '{'
    # Variables, but bash's own (BASH_ENV and such if exported), the prompt's and history's.
    for __sshc_v in "${__sshc_l[@]}"; do
      __sshc_a=${!__sshc_v@a}
      case $__sshc_v in
        __sshc* | COLUMNS | LINES | COMP_* | COMPREPLY | DIRSTACK | EPOCH* | EUID | FUNCNAME | \
          GROUPS | HIST* | HOSTTYPE | LINENO | MACHTYPE | OSTYPE | PIPESTATUS | PPID | \
          PROMPT_COMMAND | PROMPT_DIRTRIM | PS[0-4] | PWD | RANDOM | READLINE_* | SECONDS | \
          SHELLOPTS | SRANDOM | UID | _) continue ;;
        BASH | BASH[!_]* | BASH_*) [[ $__sshc_a == *x* ]] || continue ;;
      esac
      if [[ $__sshc_a == *r* ]]; then
        [[ $__sshc_a == *x* && $__sshc_a != *[aA]* ]] && printf 'export %s=%q\n' "$__sshc_v" "${!__sshc_v}"
      else
        declare -p -- "$__sshc_v"
      fi
    done
    shopt -p
    printf '%s\n' '} 2>/dev/null' 'shopt -s expand_aliases'
    # Functions (but the integration's), aliases, positional parameters.
    mapfile -t __sshc_l < <(declare -F)
    for __sshc_v in "${__sshc_l[@]}"; do
      __sshc_a=${__sshc_v#declare -} __sshc_v=${__sshc_v#declare -* }
      case $__sshc_v in
        __sshc* | termwire-*) continue ;;
        tw) [[ -n ${__sshc_tw-} ]] && continue ;;
      esac
      declare -f -- "$__sshc_v"
      [[ ${__sshc_a%% *} == *x* ]] && printf 'export -f -- %q\n' "$__sshc_v"
    done
    alias -p
    # $0 as in this shell (bash, not the path of the runner).
    printf 'BASH_ARGV0=%q\nset --' "$0"
    printf ' %q' "${@:3}"
    printf '\nrm -rf -- %q\n{\n' "$1"
    # The options of `set -o` that change what a command does (not those of an interactive
    # shell, such as history, monitor or emacs, nor verbose and xtrace, which would show this).
    for __sshc_v in allexport braceexpand errexit errtrace functrace hashall keyword noclobber \
      noglob nolog nounset physical pipefail posix; do
      [[ -o $__sshc_v ]] && __sshc_a=- || __sshc_a=+
      printf 'set %so %s\n' "$__sshc_a" "$__sshc_v"
    done
    printf '} 2>/dev/null\n'
    printf "printf '\\\\033]633;P;%s=%%s;%%s\\\\007' %s \"\$\$\"\n" BgReady "$__sshc_n"
    printf 'eval -- %q\n' "$2"
  }
  # `__sshc_bg N "$@"`, in the line run in place of the one typed: asks Termwire for a hidden
  # shell for command N (`tw bg`, with the session's key) and waits for its answer. When it
  # cannot start one, the command runs as a job of this shell after all (as in any terminal).
  __sshc_bg() {
    local __sshc_c=${__sshc_bgc[$1]} __sshc_d __sshc_m __sshc_p=$BASH __sshc_r __sshc_t=${TMPDIR:-/tmp}
    shift
    __sshc_d=$(mktemp -d "${__sshc_t%/}/termwire-bg-XXXXXXXXXX") || __sshc_d=
    __sshc_m='no folder for it'
    if [[ -n $__sshc_d ]] && __sshc_bgsnap "$__sshc_d" "$__sshc_c" "$@" >"$__sshc_d/r"; then
      __sshc_r=$__sshc_d/r
      # Git Bash and Cygwin: Termwire starts the shell by its Windows path.
      if [[ $OSTYPE == msys* || $OSTYPE == cygwin* ]]; then
        __sshc_p=$(cygpath -w "$__sshc_p") __sshc_r=$(cygpath -w "$__sshc_r")
      fi
      __sshc_m=$(termwire-ctl bg bash "$__sshc_p" "$__sshc_r" "$PWD" "$__sshc_c" 2>&1 >/dev/null)
      case $? in
        0) return 0 ;;
        # Ctrl+C while waiting.
        130) rm -rf -- "$__sshc_d"; return 130 ;;
      esac
    fi
    [[ -n $__sshc_d ]] && rm -rf -- "$__sshc_d"
    __sshc_m=${__sshc_m%%$'\n'*} __sshc_m=${__sshc_m#tw: } __sshc_m=${__sshc_m#tw bg: }
    printf 'termwire: could not start a hidden shell (%s); running it as a job\n' \
      "${__sshc_m:-no answer}" >&2
    eval -- "$__sshc_c &"
  }
  # The key that runs the line (Enter, or the one Termwire sends when it edits the line) is a
  # macro: __sshc_bgkey (ESC [2424~), then accept-line (ESC [2425~).
  if [[ ${TERMWIRE_BG-} == 1 && -n $__sshc_ck ]] &&
    ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501)); then
    __sshc_bgon=1 __sshc_bgu=()
    for __sshc_km in emacs vi-insert vi-command; do
      bind -m $__sshc_km -x '"\e[2424~": __sshc_bgkey'
      bind -m $__sshc_km '"\e[2425~": accept-line'
      if [[ -n ${__sshc_editor-} ]]; then
        bind -m $__sshc_km '"\e[2432~": "\e[2424~\e[2425~"'
      else
        __sshc_v=$(bind -m $__sshc_km -p)
        [[ $__sshc_v == *'"\C-m": accept-line'* ]] && bind -m $__sshc_km '"\C-m": "\e[2424~\e[2425~"'
        [[ $__sshc_v == *'"\C-j": accept-line'* ]] && bind -m $__sshc_km '"\C-j": "\e[2424~\e[2425~"'
      fi
    done 2>/dev/null
    unset __sshc_km __sshc_v
  fi
  # termwire-bg }
  unset TERMWIRE_BG
  # From bash 5.1 PROMPT_COMMAND may be an array, all of whose commands run.
  if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501)) &&
    [[ $(declare -p PROMPT_COMMAND 2>/dev/null) =~ ^declare\ -[A-Za-z]*a ]]; then
    PROMPT_COMMAND=(__sshc_prompt "${PROMPT_COMMAND[@]}" __sshc_ps1)
  else
    PROMPT_COMMAND="__sshc_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND};__sshc_ps1"
  fi
  PS0='$(__sshc_preexec)\e]133;C\a'"${PS0-}"
fi
