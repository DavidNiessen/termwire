# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for zsh >= 5.1 (opt-in).
# Emits OSC 7 (cwd), OSC 133 A/B/C/D and OSC 633 E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION so other output cannot forge it). Safe to source twice.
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
  __sshc_precmd() {
    local ec=$?
    [[ -n $__sshc_ran ]] && printf '\e]133;D;%s\a' "$ec"
    __sshc_list "$__sshc_ran"
    __sshc_ran=
    __sshc_osc7
    printf '\e]133;A\a\e]633;P;Redraw=prompt\a'
  }
  # A key no keyboard sends, which the app sends to draw the prompt again under output of a
  # background process.
  __sshc_redraw() { zle reset-prompt; }
  zle -N __sshc_redraw
  () {
    local km
    for km in emacs viins vicmd; do bindkey -M $km '\e[2425~' __sshc_redraw; done
  }
  __sshc_mark_b() {
    [[ $PS1 == *$'\e]133;B'* ]] || PS1+=$'%{\e]133;B\a%}'
  }
  __sshc_preexec() {
    emulate -L zsh
    __sshc_ran=1
    local c=${1//\\/\\\\}
    c=${c//;/\\x3b}
    c=${c//$'\n'/\\x0a}
    c=${c//$'\r'/\\x0d}
    c=${c//$'\a'/\\x07}
    c=${c//$'\e'/\\x1b}
    printf '\e]633;E;%s;%s\a\e]133;C\a' "$c" "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
  }
  typeset -ga precmd_functions preexec_functions
  # Capture $? first, add the B mark last (after themes that rebuild PS1).
  precmd_functions=(__sshc_precmd ${precmd_functions:#__sshc_*} __sshc_mark_b)
  preexec_functions+=(__sshc_preexec)
fi
