# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for fish >= 3.1 (opt-in).
# OSC 7, OSC 633 (nonce-tagged) and, on fish 3, OSC 133 A/B/C/D. Safe to source twice. With
# TERMWIRE_EDITOR=1 Termwire edits the command line itself: fish runs what it is sent, and each
# drawing of the prompt is marked where it starts (OSC 133;P;k=i).
if status is-interactive; and set -q TERMWIRE_SHELL_INTEGRATION; and not set -q __sshc_si
    set -g __sshc_si 1
    # fish 3 (fish 4 marks its prompts itself).
    string match -qr '^[4-9]' -- $version; or set -g __sshc_f3 1
    # The session's nonce (the scripts drop every other character).
    set -g __sshc_n (string replace -ra -- '[^A-Za-z0-9]' '' "$TERMWIRE_SHELL_INTEGRATION")
    # A command line escaped for a mark: `\` doubled; `;`, BEL, ESC, CR and BS as \xHH, its
    # lines joined with \x0a.
    # A name escaped for a mark: `\` doubled, `;` as \x3b.
    function __sshc_e
        string replace -a -- '\\' '\\\\' $argv | string replace -a -- ';' '\\x3b'
    end
    function __sshc_esc
        __sshc_e $argv | \
            string replace -a -- \a '\\x07' | string replace -a -- \e '\\x1b' | \
            string replace -a -- \r '\\x0d' | string replace -a -- \b '\\x08' | string join -- '\\x0a'
    end
    function __sshc_osc7
        printf '\e]7;file://%s%s\a' $hostname (string escape --style=url -- $PWD)
    end
    # The cwd's names (TERMWIRE_LIST: no SFTP to list them), at most 500, dirs end in `/`.
    function __sshc_list
        set -q TERMWIRE_LIST; or return 0
        if test "$PWD" = "$__sshc_ld"; and not set -q __sshc_listnow
            return 0
        end
        set -e __sshc_listnow
        set -g __sshc_ld $PWD
        set -l out
        set -l n 0
        for f in * .*
            string match -qr '[\x01-\x1f\x7f]' -- $f; and continue
            set n (math $n + 1)
            test $n -gt 500; and break
            set -l e (__sshc_e $f)
            test -d $f; and set e "$e/"
            set -a out ";$e"
        end
        set -l dir (__sshc_e $PWD)
        set -l home (__sshc_e "$HOME")
        printf '\e]633;P;Files=%s;%s;%s%s\a' "$__sshc_n" "$dir" "$home" (string join -- '' $out)
    end
    # Termwire draws the prompt (TERMWIRE_PROMPT=1): what its context chips show.
    function __sshc_prop
        set -l v (__sshc_e "$argv[2]")
        printf '\e]633;P;%s=%s\a' $argv[1] "$v"
    end
    # Git for the chips runs in whatever folder the user is in, which may be a repository from
    # anywhere (a download, a shared server): nothing in it may make git run a program. No
    # fsmonitor, hooks, external diff, lazy fetches or optional locks; filter drivers are turned
    # off by name (__sshc_gitc), and without that the changes are not counted.
    function __sshc_git
        env GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 git --no-pager \
            --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null \
            -c protocol.allow=never -c diff.external= -c status.submoduleSummary=false $argv
    end
    function __sshc_gitc
        set -l off
        for f in (__sshc_git config --name-only --get-regexp '^filter\.' 2>/dev/null)
            set f (string replace -r -- '^filter\.(.*)\.[^.]*$' '$1' $f)
            string match -qr -- '[="\s]' $f; and return 0
            set -a off -c "filter.$f.clean=" -c "filter.$f.smudge=" -c "filter.$f.process=" \
                -c "filter.$f.required=false"
        end
        __sshc_git $off status --porcelain --ignore-submodules=all 2>/dev/null | count
    end
    function __sshc_ctx
        test "$TERMWIRE_PROMPT" = 1; or return 0
        set -q __sshc_user; or set -g __sshc_user (test -n "$USER"; and echo $USER; or id -un 2>/dev/null)
        __sshc_prop User "$__sshc_user"
        __sshc_prop Host (string split -m1 . -- $hostname)[1]
        __sshc_prop Shell fish
        __sshc_prop Venv (string replace -r '.*/' '' -- "$VIRTUAL_ENV")
        __sshc_prop Conda "$CONDA_DEFAULT_ENV"
        set -l cfg (string split -m1 : -- "$KUBECONFIG")[1]
        test -n "$cfg"; or set cfg "$HOME/.kube/config"
        set -l kube
        if test -r "$cfg"
            set kube (string replace -a '"' '' -- (sed -n 's/^current-context:[[:space:]]*//p' "$cfg" 2>/dev/null))[1]
        end
        __sshc_prop Kube "$kube"
        set -l branch
        set -l changes
        if command -q git; and __sshc_git rev-parse --is-inside-work-tree >/dev/null 2>&1
            set branch (__sshc_git symbolic-ref --short -q HEAD 2>/dev/null; or __sshc_git rev-parse --short HEAD 2>/dev/null)
            set changes (__sshc_gitc)
        end
        __sshc_prop Git "$branch"
        __sshc_prop GitChanges "$changes"
    end
    function __sshc_restore_status
        return $argv[1]
    end
    function __sshc_preexec --on-event fish_preexec
        set -l c (__sshc_esc $argv[1])
        set -g __sshc_listnow 1
        printf '\e]633;E;%s;%s\a' "$c" "$__sshc_n"
        if set -q __sshc_f3
            printf '\e]133;C\a'
        end
    end
    # fish's own process group.
    function __sshc_own
        ps -o pgid= -p $fish_pid 2>/dev/null | string trim
    end
    # The background jobs still running (their process group ids, not fish's own), for
    # Termwire to pin.
    function __sshc_jobs
        set -l q
        if jobs -q
            set -l own (__sshc_own)
            for p in (jobs -g 2>/dev/null)
                test "$p" = "$own"; and continue
                kill -0 $p 2>/dev/null; and set -a q $p
            end
        end
        printf '\e]633;P;Jobs=%s\a' (string join , -- $q)
    end
    # A key the app sends to stop a background job, followed by its process group id (10 digits)
    # and the signal (I: INT, T: TERM, K: KILL). Only a job of this shell, and the line typed stays.
    function __sshc_stop
        set -l s (dd bs=1 count=11 2>/dev/null </dev/tty)
        set -l m (string match -r -- '^([0-9]{10})([ITK])$' "$s"); or begin
            __sshc_jobs
            return 0
        end
        set -l p (string replace -r -- '^0+' '' $m[2])
        set -l sig INT TERM KILL
        set sig $sig[(contains -i -- $m[3] I T K)]
        set -l own (__sshc_own)
        if contains -- "$p" (jobs -g 2>/dev/null); and test "$p" != "$own"
            kill -s $sig -- -$p 2>/dev/null; or kill -s $sig $p 2>/dev/null
            for i in 1 2 3 4 5
                kill -0 $p 2>/dev/null; or break
                sleep 0.1 2>/dev/null; or break
            end
        end
        __sshc_jobs
    end
    # Termwire edits the line (TERMWIRE_EDITOR=1): keys it sends take what was typed ahead into
    # fish's line (reported, and taken out of it), empty the line before a command is sent and
    # run it. Enter in fish's own line runs nothing: the line is reported to run (`;run`), and
    # Termwire sends it back with the key that runs it.
    test "$TERMWIRE_EDITOR" = 1; and set -g __sshc_editor 1
    function __sshc_take
        set -l c (__sshc_esc (commandline))
        printf '\e]633;P;Line=%s;%s%s\a' "$__sshc_n" "$c" "$argv[1]"
        commandline ''
    end
    # The keys the app sends, those above. fish 4 reads keys itself and knows only keys a
    # keyboard has: Ctrl+Alt+Shift+F9, F10 and F12 (`keys=f` in the report).
    set -g __sshc_k ctrl-alt-shift-f{9,10,12} enter ctrl-j
    if set -q __sshc_f3
        set __sshc_k \e\[2429~ \e\[2430~ \e\[2432~ \r \n
        function __sshc_postexec --on-event fish_postexec
            printf '\e]133;D;%s\a' $status
        end
        # Once for each prompt (fish_prompt runs again each time the prompt is drawn): where it
        # starts, and the jobs.
        function __sshc_prompt_start --on-event fish_prompt
            printf '\e]133;A\a'
            __sshc_jobs
        end
    end
    for m in default insert
        # To stop a background job (fish 3 only).
        set -q __sshc_f3; and bind -M $m \e\[2428~ __sshc_stop
        set -q __sshc_editor; or continue
        bind -M $m $__sshc_k[1] __sshc_take
        bind -M $m $__sshc_k[2] 'commandline ""'
        bind -M $m $__sshc_k[3] execute
        for k in $__sshc_k[4..5]
            bind -M $m $k '__sshc_take \;run'
        end
    end
    if functions -q fish_prompt
        functions -c fish_prompt __sshc_orig_prompt
        if functions -q fish_right_prompt
            functions -c fish_right_prompt __sshc_orig_right_prompt
        end
        # Termwire's prompt: nothing on the right.
        function fish_right_prompt
            test "$TERMWIRE_PROMPT" = 1; and return
            functions -q __sshc_orig_right_prompt; and __sshc_orig_right_prompt
        end
        function fish_prompt
            set -l ec $status
            __sshc_osc7
            __sshc_list
            __sshc_ctx
            # Alt+Enter (the app's Shift+Enter) adds a line.
            printf '\e]633;P;Newline=alt\a'
            # Termwire edits the line (with the session's nonce, and fish 4's keys): each drawing
            # of the prompt is marked where it starts.
            if set -q __sshc_editor
                printf '\e]633;P;Editor=%s%s\a\e]133;P;k=i\a' "$__sshc_n" (set -q __sshc_f3; or echo ';keys=f')
            end
            __sshc_restore_status $ec
            if test "$TERMWIRE_PROMPT" = 1
                # A line for the chips and one of space, then the line typed on.
                printf '\n\n'
            else
                __sshc_orig_prompt
            end
            set -q __sshc_f3; or set -q __sshc_editor; and printf '\e]133;B\a'
        end
    end
    # `tw [open] [--wait] FILE[:LINE[:COL]]…`, `tw files|folder|diff|log …`.
    function termwire-open
        set -l c open
        contains -- "$argv[1]" open files folder diff log; and set c $argv[1]; and set -e argv[1]
        set -l m
        if test $c = open; and contains -- "$argv[1]" --wait -w
            set -e argv[1]; set c wait
            set m (mktemp (string replace -r '/$' '' -- (set -q TMPDIR; and echo $TMPDIR; or echo /tmp))/termwire-wait-XXXXXXXXXX); or return 1
        end
        set -l o $c (__sshc_e $PWD $m $argv)
        printf '\e]633;P;TermwireOpen=%s;%s\a' "$__sshc_n" (string join ';' $o)
        while test -n "$m" -a -e "$m"; sleep 0.2 2>/dev/null; or sleep 1; end
    end
    # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
    # termwire, which knows none of the subcommands: it makes way.
    if not functions -q tw
        set -l w (command -s tw)
        set -l t (command -s termwire)
        if test -z "$w"; or begin; test -n "$t"; and test (realpath $w) = (realpath $t); end
            function tw; termwire-open $argv; end
        end
    end
end
