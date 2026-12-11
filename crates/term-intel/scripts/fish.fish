# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for fish >= 3.1 (opt-in).
# OSC 7, OSC 633 (nonce-tagged) and, on fish 3, OSC 133 A/B/C/D. Safe to source twice. With
# TERMWIRE_EDITOR=1 Termwire edits the command line itself: fish runs what it is sent, and each
# drawing of the prompt is marked where it starts (OSC 133;P;k=i). `tw run|send|key|capture|
# wait|events|ls|close` ask Termwire to control terminals, with the key from TERMWIRE_CTL_KEY
# (moved out of the environment, never printed); `tw open URL` opens links in the browser of
# Termwire's device. With TERMWIRE_BROWSER=1, $BROWSER (unless set) is termwire-browser, which
# opens links with TERMWIRE_LINK_KEY.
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
    # Whether git may find a work tree from here: GIT_DIR, or a .git in this folder or one above.
    # Elsewhere the chips start no git at all.
    function __sshc_repo
        set -l d $PWD/
        while string match -q '*/*' $d
            set d (string replace -r '/[^/]*$' '' $d)
            test -e $d/.git; and return
        end
        test -n "$GIT_DIR"
    end
    # The changes, unless that might run a filter driver: when the filters cannot be listed (git
    # before 2.6 has no --name-only) or turned off by name, nothing is counted.
    function __sshc_gitc
        set -l off
        set -l names (__sshc_git config --name-only --get-regexp '^filter\.' 2>/dev/null)
        or test $status -eq 1; or return
        for f in $names
            set f (string replace -r -- '^filter\.(.*)\.[^.]*$' '$1' $f)
            string match -qr -- '[="\s]' $f; and return 1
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
        if __sshc_repo; and command -q git
            set branch (__sshc_git symbolic-ref --short -q HEAD 2>/dev/null; or __sshc_git rev-parse --short HEAD 2>/dev/null)
            test -n "$branch"; and set changes (__sshc_gitc)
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
        set -q __sshc_f3; and printf '\e]133;C\a'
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
    # The key that stops a background job (it sets __sshc_left), then data keys, a half byte each
    # (see integrationKeys.ts in the app), for its process group id (8, the high half first) and
    # the signal (0 INT, 1 TERM, 2 KILL). fish hands them to __sshc_data in the order they came;
    # one without the key before it does nothing, and none is ever typed into the line. Nothing
    # is read from the terminal: fish may have read it already. Only a job of this shell is
    # stopped, and the line typed stays.
    set -g __sshc_left 0
    function __sshc_data
        test $__sshc_left -gt 0; or return 0
        set -g __sshc_left (math $__sshc_left - 1)
        if test $__sshc_left -gt 0
            set -g __sshc_v (math $__sshc_v \* 16 + $argv[1])
            return 0
        end
        set -l p $__sshc_v
        set -l sig INT TERM KILL
        contains -- $argv[1] 0 1 2; or return 0
        set sig $sig[(math $argv[1] + 1)]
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
    # Where another program paints the screen (Windows' console), Termwire cannot move the prompt
    # under output of a process in the background: a key it sends has fish draw it again there.
    # fish draws it from where it believes the prompt starts, as many rows up from the line typed
    # on as the prompt has over it: as many rows as the prompt has (a line each, more where it is
    # wider than the terminal; Termwire's has three) go under the output first.
    function __sshc_redraw
        set -l p 0 0 0
        test "$TERMWIRE_PROMPT" = 1; or set p (__sshc_orig_prompt)
        string repeat -Nn (math -s0 (count $p) + (string length -- "$p") / $COLUMNS) \n
        commandline -f repaint
    end
    # The keys the app sends (those above, the one that draws the prompt again, and the one that
    # stops a job, then its data keys), reported at each prompt with the nonce. fish 3 binds keys
    # no keyboard sends (`csi`); fish 4 reads keys itself and knows only keys a keyboard has
    # (`f`): Ctrl+Alt+Shift+F9, F10, F12, F7 and F11, and as data keys Ctrl+Alt+F5 to F12 (0 to 7)
    # and Alt+Shift+F5 to F12 (8 to 15).
    set -g __sshc_keys f
    set -g __sshc_k ctrl-alt-shift-f{9,10,12} enter ctrl-j ctrl-alt-shift-f11 ctrl-alt-f(seq 5 12) alt-shift-f(seq 5 12) ctrl-alt-shift-f7
    if set -q __sshc_f3
        set __sshc_keys csi
        set __sshc_k \e\[2429~ \e\[2430~ \e\[2432~ \r \n \e\[2428~ \e\[(seq 2440 2455)~ \e\[2431~
        function __sshc_postexec --on-event fish_postexec
            printf '\e]133;D;%s\a' $status
        end
    end
    # Once for each prompt (fish_prompt runs again each time the prompt is drawn): where it
    # starts (fish 4 marks it itself), the keys, and the jobs (with each drawing instead where
    # fish_prompt reports them, below).
    function __sshc_prompt_start --on-event fish_prompt
        set -q __sshc_f3; and printf '\e]133;A\a'
        printf '\e]633;P;Keys=%s;%s\a' $__sshc_n $__sshc_keys
        set -q __sshc_drawn_jobs; or __sshc_jobs
    end
    for m in default insert
        # To stop a background job: the key, then its data keys.
        bind -M $m $__sshc_k[6] 'set -g __sshc_left 9; set -g __sshc_v 0'
        for i in (seq 0 15)
            bind -M $m $__sshc_k[(math $i + 7)] "__sshc_data $i"
        end
        set -q __sshc_editor; or continue
        bind -M $m $__sshc_k[1] __sshc_take
        bind -M $m $__sshc_k[23] __sshc_redraw
        bind -M $m $__sshc_k[2] 'commandline ""'
        bind -M $m $__sshc_k[3] execute
        for k in $__sshc_k[4..5]
            bind -M $m $k '__sshc_take \;run'
        end
    end
    if functions -q fish_prompt
        functions -c fish_prompt __sshc_orig_prompt
        functions -q fish_right_prompt; and functions -c fish_right_prompt __sshc_orig_right_prompt
        # Termwire's prompt: nothing on the right.
        function fish_right_prompt
            test "$TERMWIRE_PROMPT" = 1; and return
            functions -q __sshc_orig_right_prompt; and __sshc_orig_right_prompt
        end
        # A job that ends while the prompt waits: fish says so and draws the prompt again, but
        # fires no fish_prompt event. Reported with each drawing, it is noticed at once.
        set -g __sshc_drawn_jobs 1
        function fish_prompt
            set -l ec $status
            __sshc_osc7
            __sshc_list
            __sshc_ctx
            __sshc_jobs
            # Alt+Enter (the app's Shift+Enter) adds a line.
            printf '\e]633;P;Newline=alt\a'
            # Termwire edits the line (with the session's nonce, and fish 4's keys): each drawing
            # of the prompt is marked where it starts.
            set -q __sshc_editor; and printf '\e]633;P;Editor=%s;redraw\a\e]133;P;k=i\a' "$__sshc_n"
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
        set -l u
        set -l r 0
        # Links (scheme://…, mailto:…) among the files go to `tw open` for the browser.
        if test $c = open
            set -l a
            for f in $argv
                if string match -rq -- '^[A-Za-z][-A-Za-z0-9+.]*://|^[Mm][Aa][Ii][Ll][Tt][Oo]:' $f
                    set -a u $f
                else
                    set -a a $f
                end
            end
            if set -q u[1]
                set argv $a
                if not set -q argv[1]; or begin; not set -q argv[2]; and contains -- $argv[1] --wait -w; end
                    termwire-ctl open $u
                    return
                end
            end
        end
        if test $c = open; and contains -- "$argv[1]" --wait -w
            set -e argv[1]; set c wait
            set m (mktemp (string replace -r '/$' '' -- (set -q TMPDIR; and echo $TMPDIR; or echo /tmp))/termwire-wait-XXXXXXXXXX); or return 1
        end
        set -l o $c (__sshc_e $PWD $m $argv)
        printf '\e]633;P;TermwireOpen=%s;%s\a' "$__sshc_n" (string join ';' $o)
        if set -q u[1]
            termwire-ctl open $u
            set r $status
        end
        while test -n "$m" -a -e "$m"; sleep 0.2 2>/dev/null; or sleep 1; end
        return $r
    end
    # The key for `tw` control requests: in this shell only, not handed to the programs it runs.
    set -g __sshc_ck "$TERMWIRE_CTL_KEY"
    set -e TERMWIRE_CTL_KEY
    # Waits for Termwire's answer in folder $1, as in the bash script.
    set -g __sshc_w 'd=$1 i=1 n=0 w=0; q() { rm -rf -- "$d"; exit "$1"; }; trap "q 130" INT TERM HUP; while :; do if [ -e "$d/o.$i" ]; then cat -- "$d/o.$i"; rm -f -- "$d/o.$i"; i=$((i + 1)) w=0; elif [ -e "$d/x" ]; then [ -e "$d/o.$i" ] && continue; { read -r n; cat >&2; } <"$d/x"; q "${n:-1}"; elif [ -e "$d/q" ] && [ $((n += 1)) -gt 50 ]; then echo "tw: Termwire did not answer" >&2; q 1; elif [ $((w += 1)) -gt 30 ]; then sleep 0.5 2>/dev/null || sleep 1; else sleep 0.1 2>/dev/null || sleep 1; fi; done'
    # termwire-browser { (left out of the script without TERMWIRE_BROWSER)
    # termwire-browser (printed), the $BROWSER of SSH sessions, as in the bash script.
    function __sshc_browser
        set -l d /tmp
        set -q TMPDIR; and set d $TMPDIR
        set -q XDG_RUNTIME_DIR; and set d $XDG_RUNTIME_DIR
        set d (string replace -r '/$' '' -- $d)/termwire-browser-(id -u)
        mkdir -m 700 -- $d 2>/dev/null; or begin; test -d $d; and not test -L $d; and test -O $d; end; or return 1
        set -l t '#!/bin/sh' \
            '# Termwire: tw open for programs (the $BROWSER of SSH sessions).' \
            'k=${TERMWIRE_LINK_KEY-} n=$(printf %s "${TERMWIRE_SHELL_INTEGRATION-}" | tr -cd A-Za-z0-9) b=$(printf "\134") t=${TMPDIR:-/tmp}' \
            '[ -n "$k" ] && [ -n "$n" ] && [ $# -gt 0 ] || { echo "usage: termwire-browser URL... (in Termwire)" >&2; exit 2; }' \
            'e() { printf "%s\n" "$1" | sed -e "s/[$b$b]/&&/g" -e "s/;/$b${b}x3b/g"; }' \
            'd=$(mktemp -d "${t%/}/termwire-ctl-XXXXXXXXXX") || exit 2' \
            '{ printf "tw1\n%s\nopen\n" "$k"; for a; do e "$a"; done; } >"$d/q"' \
            'printf "\033]633;P;TermwireCtl=%s;%s\007" "$n" "$(e "$d")" 2>/dev/null >/dev/tty || { rm -rf -- "$d"; echo "tw: no terminal to reach Termwire through" >&2; exit 2; }' \
            'set -- "$d"' $__sshc_w
        set -l f $d/termwire-browser
        if not test -L $f; and test -O $f
            set -l cur (string collect <$f)
            set -l want (string join \n -- $t | string collect)
            test "$cur" = "$want"; and echo $f; and return 0
        end
        printf '%s\n' $t >$d/.b$fish_pid; and chmod 700 $d/.b$fish_pid; and mv -f -- $d/.b$fish_pid $f; and echo $f
    end
    set -l b
    test "$TERMWIRE_BROWSER" = 1; and test -z "$BROWSER"; and test -n "$TERMWIRE_LINK_KEY"; and set b (__sshc_browser 2>/dev/null)
    if test -n "$b"
        set -gx BROWSER $b
    else
        set -e TERMWIRE_LINK_KEY
    end
    set -e TERMWIRE_BROWSER
    # termwire-browser }
    # `tw run|send|key|capture|wait|events|ls|close|help|open …`, as in the bash script.
    function termwire-ctl
        if test -z "$__sshc_ck"
            echo 'tw: this terminal cannot be controlled' >&2
            return 2
        end
        set -l t /tmp
        set -q TMPDIR; and set t (string replace -r '/$' '' -- $TMPDIR)
        set -l d (mktemp -d $t/termwire-ctl-XXXXXXXXXX); or return 2
        begin
            printf 'tw1\n%s\n' $__sshc_ck
            for a in $argv
                printf '%s\n' (__sshc_esc $a)
            end
        end >$d/q
        if test "$argv[1]" = send; and not isatty stdin
            set -l s 1
            set -l p
            set -l rest $argv
            set -e rest[1]
            for a in $rest
                if test -n "$p"
                    set p
                else if contains -- $a -t --target
                    set p 1
                else if not string match -q -- '-*' $a
                    set s
                end
            end
            test -n "$s"; and head -c 65537 >$d/i
        end
        if not printf '\e]633;P;TermwireCtl=%s;%s\a' $__sshc_n (__sshc_e $d) 2>/dev/null >/dev/tty
            rm -rf -- $d
            echo 'tw: no terminal to reach Termwire through' >&2
            return 2
        end
        sh -c $__sshc_w sh $d
    end
    # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
    # termwire, which knows none of the subcommands: it makes way.
    if not functions -q tw
        set -l w (command -s tw)
        set -l t (command -s termwire)
        if test -z "$w"; or begin; test -n "$t"; and test (realpath $w) = (realpath $t); end
            function tw
                if contains -- "$argv[1]" '' run send key keys capture wait events ls list close help --help -h
                    termwire-ctl $argv
                else
                    termwire-open $argv
                end
            end
        end
    end
end
