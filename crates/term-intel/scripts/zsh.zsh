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
  # $aliases, $options, $parameters and $functions.
  zmodload -i zsh/parameter 2>/dev/null
  __sshc_precmd() {
    local ec=$?
    [[ -n $__sshc_ran ]] && printf '\e]133;D;%s\a' "$ec"
    __sshc_osc7
    printf '\e]133;A\a\e]633;P;Newline=key\a'
    # The keys bound below (with the nonce): what the app sends goes with them.
    printf '\e]633;P;Keys=%s;csi\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
    [[ ${TERMWIRE_EDITOR-} == 1 ]] &&
      printf '\e]633;P;Editor=%s;redraw\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
    # Slow (git): after the prompt mark, not holding up the card of the command.
    __sshc_list "$__sshc_ran"
    __sshc_ran=
    __sshc_ctx
    # The line typed next is at the prompt (see __sshc_bgline); what ran the last one is put
    # back.
    if [[ -n ${__sshc_bgon-} ]]; then
      __sshc_bgend
      __sshc_bgp=1
      unset __sshc_bgc __sshc_rw __sshc_bgh __sshc_bgo
    fi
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
  # command, and while it edits the command line itself, to take what was typed ahead into
  # the shell's line (reported, and taken out of the line), to draw the prompt again under
  # output of the background, to empty the line before a command is sent and to run it.
  # Enter in the shell's own line then runs nothing: the line is reported to run (`;run`),
  # and Termwire sends it back to run.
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
  zle -N __sshc_take
  zle -N __sshc_enter
  zle -N __sshc_redraw
  () {
    local km
    for km in emacs viins vicmd; do
      bindkey -M $km '\e[2426~' __sshc_newline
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
    # The line as typed, where another ran in its place (see __sshc_bgline).
    local REPLY l=${__sshc_bgo:-$1}
    __sshc_bgo= __sshc_bgp=
    __sshc_cmdesc "$l"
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
    # Cygwin and MSYS2: Termwire reads the folder by its Windows path.
    a=$d
    [[ $OSTYPE == (msys|cygwin)* ]] && a=$(cygpath -w $d)
    a=${a//\\/\\\\}
    printf '\e]633;P;TermwireCtl=%s;%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" "${a//;/\\x3b}" 2>/dev/null >/dev/tty ||
      { rm -rf -- $d; print -u2 'tw: no terminal to reach Termwire through'; return 2 }
    sh -c "$__sshc_w" sh "$d"
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  if (( ! $+functions[tw] && ! $+aliases[tw] )) &&
    [[ -z ${commands[tw]-} || $commands[tw] -ef ${commands[termwire]-} ]]; then
    typeset -g __sshc_tw=1
    tw() {
      case ${1-} in
        ('' | run | send | key | keys | capture | wait | events | ls | list | close | help | --help | -h) termwire-ctl "$@" ;;
        (*) termwire-open "$@" ;;
      esac
    }
  fi
  # termwire-bg { (left out of the script without TERMWIRE_BG)
  # Background blocks (TERMWIRE_BG=1), as in the bash script: each command of a line sent to
  # the background (`npm run dev &`, `a &!`) runs in a hidden shell that Termwire starts, with
  # this shell's context as it is when that command's turn comes. accept-line hands the line
  # to __sshc_bgline first, which has zsh run another line in its place: the line as typed,
  # with each of those commands replaced by `__sshc_bg N`. An alias for the line's first word
  # runs that line, and the rest of the line typed is a comment after it, so the screen, the
  # history and Termwire's command block keep the line as typed; where no alias can (the line
  # starts with a quote or `(`, or has more lines than one), the line is replaced, which the
  # screen shows (zshaddhistory keeps the one typed).
  __sshc_bglex() {
    emulate -L zsh
    local s=$1 ic=${2-} c d w t z n=${#1} i=0 cmd=1 word= pat= start=-1 fn= more=
    local q="^([^\\\\']|\\\\.)*'" f='^[[:blank:]]*\([[:blank:]]*\)'
    local -a st=()
    __sshc_bs=() __sshc_be=() __sshc_bl=()
    while ((i < n)); do
      c=${s:(i):1} d=${s:(i+1):1} t=
      ((${#st[@]})) && t=${st[-1]}
      # In quotes and expansions, little counts.
      if [[ $t == [\"\`BAap] ]]; then
        if [[ $c == \\ ]]; then
          ((i += 2)); continue
        elif [[ $c == \` ]]; then
          if [[ $t == \` ]]; then st[-1]=(); word=1 cmd=; else st+=(\`); fi
          ((i++)); continue
        elif [[ $t == \` ]]; then
          ((i++)); continue
        fi
        case $c in
          \") if [[ $t == \" ]]; then st[-1]=(); word=1 cmd=; else st+=(\"); fi ;;
          \')
            # A quote only where the shell takes it for one (not in "${x:-'…'}").
            if [[ $t != \" && " ${st[*]} " != *' " '* ]]; then
              w=${s:(i+1)}
              [[ $w == *\'* ]] || return 1
              w=${w%%\'*}
              ((i += ${#w} + 1))
            fi ;;
          \}) [[ $t == B ]] && { st[-1]=(); word=1 cmd=; } ;;
          \() [[ $t == [Aap] ]] && st+=(p) ;;
          \))
            if [[ $t == p ]]; then
              st[-1]=()
            elif [[ $t == [Aa] ]]; then
              [[ $d == ')' ]] || return 1
              st[-1]=()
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
          \#) [[ -z $pat && -n $ic ]] && { w=${s:(i)}; w=${w%%$'\n'*}; ((i += ${#w})); continue; } ;;
          e) w=${s:(i+4):1}
            if [[ -z $pat && ${s:(i):4} == esac && ( -z $w || $w == [[:space:]\;\&\|\)\<\>] ) ]]; then
              st[-1]=(); cmd= word=1; ((i += 4)); continue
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
          if [[ -z $word && -n $ic ]]; then
            w=${s:(i)}; w=${w%%$'\n'*}; ((i += ${#w})); continue
          fi
          cmd=; ((i++)); continue ;;
        \;)
          if [[ $d == [\;\&\|] ]]; then
            # The end of a case's commands: `;;`, `;&`, `;|`.
            [[ $t == CC ]] || return 1
            st[-1]=CP pat= word=
            ((i += 2))
            [[ $d == ';' && ${s:(i):1} == '&' ]] && ((i++))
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
            while [[ ${s:(i):1} == [\>\|\!] ]]; do ((i++)); done
            continue
          fi
          # &! and &| disown it as well.
          z=1
          [[ $d == [\!\|] ]] && z=2
          if ((!${#st[@]})); then
            ((start >= 0)) || return 1
            [[ -n $fn ]] || { __sshc_bs+=("$start") __sshc_be+=("$i") __sshc_bl+=("$z"); }
            start=-1 fn=
            w=${s:(i+z)}
            w=${w#"${w%%[![:space:]]*}"}
            [[ $w == [\;\&\|\)]* ]] && return 1
          fi
          cmd=1 word= more=; ((i += z)); continue ;;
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
          st[-1]=(); ((i++)); continue ;;
        [\<\>])
          more=
          if [[ $d == '(' ]]; then
            st+=(S) cmd=1 word=; ((i += 2)); continue
          fi
          # A here-document (not a here-string <<<).
          [[ $c$d == '<<' && ${s:(i+2):1} != '<' ]] && return 1
          ((i++))
          while [[ ${s:(i):1} == [\<\>\&\|] ]]; do ((i++)); done
          word=; continue ;;
        \\)
          ((i + 1 < n)) || return 1
          # A line continued.
          [[ $d == $'\n' ]] && { ((i += 2)); continue; }
          word=1 cmd= more=; ((i += 2)); continue ;;
        \')
          w=${s:(i+1)}
          [[ $w == *\'* ]] || return 1
          w=${w%%\'*}
          word=1 cmd= more=; ((i += ${#w} + 2)); continue ;;
        \") st+=(\") word=1 cmd= more=; ((i++)); continue ;;
        \`) st+=(\`) word=1 cmd= more=; ((i++)); continue ;;
        \$) ;;
        *)
          more=
          # (A reserved word is short: the next 32 characters tell.)
          w=${s:(i):32}
          w=${w%%[[:space:]\;\&\|\(\)\<\>\'\"\\\$\`]*}
          d=${s:(i+${#w}):1}
          # A word of its own (no quotes, no $): it may be a reserved word.
          if [[ -z $word && -n $w && ( -z $d || $d == [[:space:]\;\&\|\(\)\<\>] ) ]]; then
            case $t:$w in
              CH:in) st[-1]=CP pat= cmd= word=1; ((i += 2)); continue ;;
              D:]]) st[-1]=(); cmd= word=1; ((i += 2)); continue ;;
              # A `}` ends a group after a word as well.
              'G:}') st[-1]=(); cmd= word=1; ((i++)); continue ;;
            esac
            if [[ -n $cmd || $fn == 2 ]]; then
              if [[ ${s:(i+${#w}):32} =~ $f ]]; then
                # `name ()`: a function's definition, its body next.
                fn=1 cmd=1 word=; ((i += ${#w} + ${#MATCH})); continue
              fi
              if [[ $fn == 2 ]]; then
                # The name after `function`.
                fn=1 cmd=1 word=1; ((i += ${#w})); continue
              fi
              case $w in
                '{') st+=(G) ;;
                '}' | fi | done | end | esac)
                  case $t:$w in
                    fi:fi | done:done | end:end | CC:esac) st[-1]=() ;;
                    *) return 1 ;;
                  esac ;;
                '[[') st+=(D) ;;
                if) st+=(fi) ;;
                while | until | for | select) st+=(done) ;;
                foreach) st+=(end) ;;
                case) st+=(CH) ;;
                function) fn=2 ;;
              esac
              case $w in
                '{' | if | then | else | elif | do | while | until | for | foreach | select | '!' | time) cmd=1 ;;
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
          if [[ ${s:(i+2):1} == '(' ]]; then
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
            w=${s:(i+2)}
            [[ $w =~ $q ]] || return 1
            ((i += ${#MATCH} + 2))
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
  # The alias and options that run a line in place of the one typed, put back as they were
  # (when that line starts, and at the next prompt in case it never did). With the user's
  # options: no emulate here, which would keep the options it sets to itself.
  __sshc_bgend() {
    if [[ -n ${__sshc_bgw-} ]]; then
      unalias -- "$__sshc_bgw" 2>/dev/null
      case $__sshc_bgwh in
        r) aliases[$__sshc_bgw]=$__sshc_bgwa ;;
        g) galiases[$__sshc_bgw]=$__sshc_bgwa ;;
      esac
      __sshc_bgw=
    fi
    if [[ -n ${__sshc_bgu-} ]]; then
      unsetopt ${=__sshc_bgu}
      __sshc_bgu=
    fi
  }
  # Whether the line is to run in place of the one typed (in __sshc_rw), and how: an alias
  # (__sshc_bgw), or the line replaced. Only at the prompt (not for a line zsh reads after one
  # it needs more for, nor in vared).
  __sshc_bgline() {
    local ic= hb=
    [[ -o interactivecomments ]] && ic=1
    [[ -o banghist ]] && hb=1
    emulate -L zsh
    [[ -n ${__sshc_bgp-} && $CONTEXT == start && -z $PREBUFFER && $BUFFER == *'&'* ]] ||
      return 1
    local s=$BUFFER w x i k=0 r= p=0 h=${histchars-!^}
    __sshc_bglex "$s" "$ic" && (( $#__sshc_bs )) || return 1
    # A history expansion (!!, ^a^b) changes the line after this: it is left as it is.
    if [[ -n $hb && -n $h ]]; then
      [[ $s == *"${h[1]}"[^[:space:]=\(]* || ( -n ${h[2]} && $s == "${h[2]}"* ) ]] && return 1
    fi
    typeset -gA __sshc_bgc
    __sshc_bgc=()
    for ((i = 1; i <= $#__sshc_bs; i++)); do
      x=${s:$__sshc_bs[i]:$((__sshc_be[i] - __sshc_bs[i]))}
      __sshc_bgc[$((++k))]=${x%"${x##*[![:space:]]}"}
      r+=${s:$p:$((__sshc_bs[i] - p))}"__sshc_bg $k \"\$@\";"
      ((p = __sshc_be[i] + __sshc_bl[i]))
    done
    typeset -g __sshc_rw=$r${s:$p}
    w=${s#"${s%%[![:space:]]*}"}
    w=${w%%[[:space:]\;\&\|\(\)\<\>]*}
    if [[ $s != *$'\n'* && -n $w && $w != *[^-[:alnum:]_./:,+@%{}!]* ]]; then
      typeset -g __sshc_bgw=$w __sshc_bgwh= __sshc_bgwa=
      if (( $+aliases[$w] )); then
        __sshc_bgwh=r __sshc_bgwa=$aliases[$w]
      elif (( $+galiases[$w] )); then
        __sshc_bgwh=g __sshc_bgwa=$galiases[$w]
      fi
      aliases[$w]='__sshc_bgend;eval -- "$__sshc_rw" #'
      return 0
    fi
    # The line replaced: __sshc_bghist keeps the one typed in the history instead, and
    # __sshc_preexec reports it.
    typeset -g __sshc_bgh=$s __sshc_bgo=$s
    BUFFER='__sshc_bgend;eval -- "$__sshc_rw"'
    CURSOR=$#BUFFER
  }
  # accept-line, with the line looked at first. The alias needs zsh's aliases and comments
  # (back as they were when the line starts).
  __sshc_bgaccept() {
    __sshc_bgend
    if __sshc_bgline && [[ -n ${__sshc_bgw-} ]]; then
      [[ -o aliases ]] || { setopt aliases; __sshc_bgu+=' aliases'; }
      [[ -o interactivecomments ]] || { setopt interactivecomments; __sshc_bgu+=' interactivecomments'; }
    fi
    zle __sshc_bgorig
  }
  __sshc_bghist() {
    [[ -n ${__sshc_bgh-} ]] || return 0
    local l=$__sshc_bgh
    __sshc_bgh=
    [[ -o histignorespace && $l == [[:space:]]* ]] || print -rs -- "$l"
    return 1
  }
  # The runner of command $2 sent to the background, which deletes its folder $1 (see
  # background.rs): a zsh script that restores the context of this shell (with the options in
  # __sshc_bgop; the positional parameters follow), reports that it starts the command (with the nonce) and runs it at its top
  # level. Its locals, and those of the functions that call it, are named like the
  # integration's own, which it leaves out.
  __sshc_bgsnap() {
    emulate -L zsh
    local __sshc_v __sshc_t
    local -a __sshc_k
    print -r -- '# Termwire: a command sent to the background, in a hidden shell of its own.'
    print -r -- "cd -- ${(qq)PWD} 2>/dev/null || { print -ru2 -- ${(qq):-termwire: cannot go to $PWD, running in ${HOME:-/}}; cd -- ${(qq)${HOME:-/}}; }"
    print -rl -- "umask $(umask)" 'zmodload zsh/parameter'
    # The environment: as in this shell (but the terminal's size, which is the hidden one's).
    for __sshc_v in ${(k)parameters}; do
      [[ $parameters[$__sshc_v] == *export* ]] && __sshc_k+=($__sshc_v)
    done
    print -rl -- "__sshc_k=( ${(j: :)${(@qq)__sshc_k}} )" \
      'for __sshc_n in ${(k)parameters[(R)*export*]}; do' \
      '  (( ${__sshc_k[(Ie)$__sshc_n]} )) || [[ $__sshc_n == (COLUMNS|LINES|TERM) ]] || unset -- $__sshc_n' \
      'done 2>/dev/null' 'unset __sshc_k __sshc_n' '{'
    # Variables, but zsh's own (unless exported, or such as IFS and fpath), the prompt's and
    # history's, and the hooks'.
    for __sshc_v in ${(k)parameters}; do
      __sshc_t=$parameters[$__sshc_v]
      [[ $__sshc_v == (__sshc*|PWD|_|COLUMNS|LINES) || $__sshc_t == *local* ]] && continue
      if [[ $__sshc_t != *export* ]]; then
        [[ $__sshc_v == (HIST*|PS[1-4]|PROMPT*|RPROMPT*|RPS[12]|SPROMPT|*_functions|ZSH_*) ]] &&
          continue
        [[ $__sshc_t == *special* && $__sshc_v != (IFS|fpath|cdpath|manpath|module_path|WORDCHARS|NULLCMD|READNULLCMD|TIMEFMT|REPORTTIME|TMPPREFIX) ]] &&
          continue
      fi
      if [[ $__sshc_t == *readonly* ]]; then
        [[ $__sshc_t == scalar*export* ]] && print -r -- "export $__sshc_v=${(qq)${(P)__sshc_v}}"
      else
        typeset -p -- $__sshc_v
      fi
    done
    print -r -- '} 2>/dev/null'
    # Functions (but the integration's, traps and hooks), aliases, positional parameters.
    for __sshc_v in ${(ok)functions}; do
      case $__sshc_v in
        (__sshc*|termwire-*|TRAP*|chpwd|precmd|preexec|periodic|zshaddhistory|zshexit) continue ;;
        (tw) [[ -n ${__sshc_tw-} ]] && continue ;;
      esac
      functions -- $__sshc_v
    done
    alias -L
    alias -sL
    # $0 as in this shell (zsh, not the path of the runner, also in its messages).
    print -rl -- "0=${(qq)ZSH_ARGZERO}" "set -- ${(j: :)${(@qq)@[3,-1]}}" "rm -rf -- ${(qq)1}" '{'
    # The options (not those of an interactive shell, such as zle or monitor, nor verbose and
    # xtrace, which would show this).
    for __sshc_v __sshc_t in ${(kv)__sshc_bgop}; do
      [[ $__sshc_v == (interactive|zle|monitor|shinstdin|login|privileged|restricted|singlecommand|verbose|xtrace|exec|aliases) ]] &&
        continue
      [[ $__sshc_t == on ]] && print -r -- "setopt $__sshc_v" || print -r -- "unsetopt $__sshc_v"
    done
    print -rl -- '} 2>/dev/null' 'setopt aliases' \
      "printf '\\033]633;P;BgReady=%s;%s\\007' ${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/} \"\$\$\"" \
      "eval -- ${(qq)2}"
  }
  # Asks Termwire for a hidden shell for command $1 (`tw bg`, with the session's key; the
  # positional parameters follow) and waits for its answer; when it cannot start one, says
  # why and fails.
  __sshc_bgtry() {
    emulate -L zsh
    local __sshc_c=$1 __sshc_d __sshc_m='no folder for it' __sshc_p __sshc_r __sshc_t=${TMPDIR:-/tmp}
    __sshc_d=$(mktemp -d "${__sshc_t%/}/termwire-bg-XXXXXXXXXX") || __sshc_d=
    if [[ -n $__sshc_d ]] && __sshc_bgsnap $__sshc_d $__sshc_c "${@[2,-1]}" >$__sshc_d/r; then
      # The program of this shell, for Termwire to start.
      __sshc_p=${${:-/proc/$$/exe}:A}
      if [[ $__sshc_p == /proc/* || ! -x $__sshc_p ]]; then
        __sshc_p=${ZSH_ARGZERO#-}
        [[ $__sshc_p == /* ]] || __sshc_p=${commands[$__sshc_p]:-${commands[zsh]:-zsh}}
      fi
      __sshc_r=$__sshc_d/r
      # Cygwin and MSYS2: Termwire starts the shell by its Windows path.
      if [[ $OSTYPE == (msys|cygwin)* ]]; then
        __sshc_p=$(cygpath -w $__sshc_p) __sshc_r=$(cygpath -w $__sshc_r)
      fi
      __sshc_m=$(termwire-ctl bg zsh $__sshc_p $__sshc_r $PWD $__sshc_c 2>&1 >/dev/null)
      case $? in
        (0) return 0 ;;
        # Ctrl+C while waiting.
        (130) rm -rf -- $__sshc_d; return 130 ;;
      esac
    fi
    [[ -n $__sshc_d ]] && rm -rf -- $__sshc_d
    __sshc_m=${${${__sshc_m%%$'\n'*}#tw: }#tw bg: }
    print -ru2 -- "termwire: could not start a hidden shell (${__sshc_m:-no answer}); running it as a job"
    return 1
  }
  # `__sshc_bg N "$@"`, in the line run in place of the one typed: command N in a hidden
  # shell, or as a job of this shell after all (as in any terminal), with the user's options.
  __sshc_bg() {
    local __sshc_c=${__sshc_bgc[$1]}
    shift
    typeset -gA __sshc_bgop
    __sshc_bgop=("${(@kv)options}")
    __sshc_bgtry "$__sshc_c" "$@"
    case $? in
      (0) return 0 ;;
      (130) return 130 ;;
    esac
    eval "$__sshc_c &"
  }
  if [[ ${TERMWIRE_BG-} == 1 && -n $__sshc_ck ]]; then
    typeset -g __sshc_bgon=1 __sshc_bgu=
    zle -A accept-line __sshc_bgorig
    zle -N accept-line __sshc_bgaccept
    typeset -ga zshaddhistory_functions
    zshaddhistory_functions+=(__sshc_bghist)
  fi
  # termwire-bg }
  unset TERMWIRE_BG
  typeset -ga precmd_functions preexec_functions
  # Capture $? first, add the B mark last (after themes that rebuild PS1).
  precmd_functions=(__sshc_precmd ${precmd_functions:#__sshc_*} __sshc_mark_b)
  preexec_functions+=(__sshc_preexec)
fi
