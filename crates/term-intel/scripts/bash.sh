# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for bash >= 4.4 (opt-in).
# Emits OSC 7 (cwd), OSC 133 A/B/C/D (prompt / command marks) and OSC 633;E (command line,
# with the nonce from TERMWIRE_SHELL_INTEGRATION so other output cannot forge it).
# Safe to source twice.
if [[ $- == *i* && -n ${TERMWIRE_SHELL_INTEGRATION-} && -z ${__sshc_si-} ]]; then
  __sshc_si=1
  __sshc_first=1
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
  # Number of the newest history entry, so __sshc_preexec can tell a new command from one
  # bash did not record (HISTCONTROL=ignorespace, set +o history).
  __sshc_histno() {
    local h
    h=$(HISTTIMEFORMAT= builtin history 1)
    [[ $h =~ ^[[:space:]]*([0-9]+) ]] && printf '%s' "${BASH_REMATCH[1]}"
  }
  # Runs from PS0 in a subshell, after a command is read and before it runs.
  __sshc_preexec() {
    local h n c
    h=$(HISTTIMEFORMAT= builtin history 1)
    [[ $h =~ ^[[:space:]]*([0-9]+)[*]?[[:space:]]+(.*)$ ]] || return 0
    n=${BASH_REMATCH[1]} c=${BASH_REMATCH[2]}
    [[ $n == "${__sshc_hn-}" ]] && return 0
    c=${c//\\/\\\\}
    c=${c//;/\\x3b}
    c=${c//$'\n'/\\x0a}
    c=${c//$'\r'/\\x0d}
    c=${c//$'\a'/\\x07}
    c=${c//$'\e'/\\x1b}
    printf '\e]633;E;%s;%s\a' "$c" "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}"
  }
  # A name escaped for a mark (in REPLY): backslash doubled, `;` as \x3b.
  __sshc_esc() {
    REPLY=${1//\\/\\\\}
    REPLY=${REPLY//;/\\x3b}
  }
  # The working directory's names, for completing file names where the app cannot list them
  # itself (an SSH server without SFTP): only with TERMWIRE_LIST set, after a command or a
  # change of directory, at most 500 names (directories end in `/`).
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
    printf '\e]633;P;Files=%s;%s;%s%s\a' "${TERMWIRE_SHELL_INTEGRATION//[^A-Za-z0-9]/}" \
      "$dir" "$home" "$out"
  }
  __sshc_prompt() {
    local ec=$?
    __sshc_hn=$(__sshc_histno)
    [[ -z $__sshc_first ]] && printf '\e]133;D;%s\a' "$ec"
    __sshc_first=
    __sshc_osc7
    __sshc_list
    printf '\e]133;A\a'
    # The prompt's line can be drawn again under output of a background process.
    [[ -n ${__sshc_redraw-} ]] && printf '\e]633;P;Redraw=line\a'
    [[ $PS1 == *'\e]133;B'* ]] || PS1+='\[\e]133;B\a\]'
    return "$ec"
  }
  # A key no keyboard sends, which the app sends to draw the line again (background output).
  for __sshc_km in emacs vi-insert vi-command; do
    bind -m "$__sshc_km" '"\e[2425~": redraw-current-line' 2>/dev/null && __sshc_redraw=1
  done
  unset __sshc_km
  PROMPT_COMMAND="__sshc_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  PS0='$(__sshc_preexec)\e]133;C\a'"${PS0-}"
fi
