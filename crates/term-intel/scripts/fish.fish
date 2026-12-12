# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for fish >= 3.1 (opt-in).
# OSC 7, OSC 633 (nonce-tagged) and, on fish 3, OSC 133 A/B/C/D. Safe to source twice. With
# TERMWIRE_EDITOR=1 Termwire edits the command line itself: fish runs what it is sent, and each
# drawing of the prompt is marked where it starts (OSC 133;P;k=i). `tw run|send|key|capture|
# wait|events|ls|close` ask Termwire to control terminals, with the key from TERMWIRE_CTL_KEY
# (moved out of the environment, never printed); `tw open URL` opens links in the browser of
# Termwire's device. With TERMWIRE_BROWSER=1, $BROWSER (unless set) is termwire-browser, which
# opens links with TERMWIRE_LINK_KEY. With TERMWIRE_BG=1, a line's jobs that end in `&` run in
# hidden shells Termwire starts (see background.rs).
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
    # Background commands (TERMWIRE_BG=1, with the control key, fish 3.3 and later: the hidden
    # shell runs with --no-config): a line's jobs that end in `&` run in hidden shells Termwire
    # starts next to this one (see background.rs), not as jobs of this one.
    test "$TERMWIRE_BG" = 1; and test -n "$TERMWIRE_CTL_KEY"; and not string match -qr '^[0-2]\.|^3\.[0-2]\.' -- $version
    and set -g __sshc_bgok 1
    set -e TERMWIRE_BG
    # fish 3.4 and later: `&` in a word (`a&b`) sends it to the background only before a
    # separator, and `commandline --is-valid` says whether Enter runs the line.
    string match -qr '^3\.3\.' -- $version; or set -g __sshc_34 1
    # The jobs of line $argv[1] that end in `&`, read as fish reads them (quotes, escapes,
    # comments, braces, `(…)`, `$(…)`, `&&`, `&|`, `&>`, `>&`): those of the line itself, not
    # those in a block, a function or a command substitution (a whole block is one job). For
    # `a && b &` that is `b`, as fish has it (`a` runs here first); an `and` or `or` before one
    # stays here too. Sets the line to run instead, each such job a call of __sshc_bg
    # (__sshc_bl), and the jobs (__sshc_bq); fails when there are none or the line is not
    # complete.
    function __sshc_route
        set -l s $argv[1]
        # (A line break ends it, one more is read past the end.)
        set -l c (string split '' -- $s) \n \n
        set -l n (math (count $c) - 1)
        # i: where; st: the `(` and `"` open; q: in '…'; t: in a word, w: its text, y: it is no
        # keyword (quoted, escaped, an expansion), rd: it is a redirection's target; cm: a
        # command's name comes next, lw: the one before; b: blocks open; br: braces open in the
        # word; js: where the job starts; g: the jobs found (where each starts, where its `&` is).
        set -l i 0
        set -l st
        set -l q
        set -l t
        set -l w
        set -l y
        set -l rd
        set -l cm 1
        set -l lw
        set -l b 0
        set -l br 0
        set -l js 1
        set -l g
        while test $i -lt $n
            set i (math $i + 1)
            set -l x $c[$i]
            set -l nx $c[(math $i + 1)]
            if set -q q[1]
                if test "$x" = '\\'; and contains -- "$nx" \' '\\'
                    set i (math $i + 1)
                else if test "$x" = \'
                    set q
                end
                continue
            end
            if test "$st[-1]" = \"
                if test "$x" = '\\'
                    set i (math $i + 1)
                else if test "$x" = \"
                    set -e st[-1]
                else if test "$x$nx" = '$('
                    set -a st '('
                    set i (math $i + 1)
                end
                continue
            end
            if test "$x" = '#'; and not set -q t[1]
                while not contains -- $c[(math $i + 1)] \n
                    set i (math $i + 1)
                end
                continue
            end
            set -l d
            if test $br = 0
                contains -- "$x" ' ' \t \n ';' '|' '<' '>' ')'; and set d 1
                test "$x" = '&'; and begin; not set -q t[1]; or not set -q __sshc_34; or contains -- "$nx" ' ' \t \n ';' '&' '|' '>' ')'; end; and set d 1
            end
            if not set -q d[1]
                set t 1
                switch "$x"
                    case '\\'
                        set y 1
                        set i (math $i + 1)
                    case \'
                        set q 1
                        set y 1
                    case \" '('
                        set -a st $x
                        set y 1
                    case '$'
                        set y 1
                        test "$nx" = '('; and set -a st '('; and set i (math $i + 1)
                    case '{'
                        set br (math $br + 1)
                    case '}'
                        test $br -gt 0; and set br (math $br - 1)
                    case '*'
                        set w "$w$x"
                end
                continue
            end
            # A word ends: a command's first may be a keyword.
            if not set -q st[1]; and set -q t[1]
                if set -q rd[1]
                    set rd
                else if set -q cm[1]
                    set -l k $w
                    set -q y[1]; and set k
                    set cm
                    switch "$k"
                        case begin while if
                            test "$k$lw" = ifelse; or set b (math $b + 1)
                            set cm 1
                        case for switch function
                            set b (math $b + 1)
                        case end
                            set b (math $b - 1)
                        case and or
                            set cm 1
                            test $b = 0; and set js $i
                        case not ! time else
                            set cm 1
                        case '*=*'
                            string match -qr '^\w+=' -- $k; and set cm 1
                    end
                    set lw $k
                end
            end
            set t
            set w
            set y
            if set -q st[1]
                test "$x" = ')'; and set -e st[-1]
                continue
            end
            switch "$x"
                case \n ';'
                    test $b = 0; and set js (math $i + 1)
                    set cm 1
                    set lw
                case '&'
                    if test "$nx" = '&'
                        set i (math $i + 1)
                        test $b = 0; and set js (math $i + 1)
                        set cm 1
                    else if test "$nx" = '|'
                        set i (math $i + 1)
                        set cm 1
                    else if test "$nx" = '>'
                        set i (math $i + 1)
                        contains -- $c[(math $i + 1)] '>'; and set i (math $i + 1)
                        set rd 1
                    else
                        if test $b = 0
                            set -a g $js $i
                            set js (math $i + 1)
                        end
                        set cm 1
                    end
                case '|'
                    test "$nx" = '|'; and set i (math $i + 1); and test $b = 0; and set js (math $i + 1)
                    set cm 1
                case '<' '>'
                    while contains -- $c[(math $i + 1)] '>' '&' '?'
                        set i (math $i + 1)
                    end
                    set rd 1
                case ')'
                    return 1
            end
        end
        set -q q[1]; or set -q st[1]; or test $b != 0 -o $br != 0; or not set -q g[1]; and return 1
        set -l o
        set -l p 1
        set -g __sshc_bq
        for k in (seq 1 2 (count $g))
            set -l a $g[$k]
            set -l e $g[(math $k + 1)]
            test $a -lt $e; or return 1
            set -l j (string join '' -- $c[$a..(math $e - 1)] | string collect)
            set j (string trim -- "$j" | string collect)
            test -n "$j"; or return 1
            set -a __sshc_bq $j
            test $p -lt $a; and set -a o $c[$p..(math $a - 1)]
            set -a o " __sshc_bg "(count $__sshc_bq)";"
            set p (math $e + 1)
        end
        set -g __sshc_bl (string join '' -- $o $c[$p..$n] | string collect)
    end
    # Enter (with TERMWIRE_EDITOR=1 the key that runs the line): a line with jobs for the
    # background runs as `eval $__sshc_bl`, which fish keeps out of its history (it starts with
    # a space). The line as typed is reported, kept in the history and shown (__sshc_preexec).
    # Not while a command runs (its `read`).
    function __sshc_accept
        set -e __sshc_typed
        if set -q __sshc_bgok; and not set -q __sshc_busy; and not commandline --paging-mode
            set -l s (commandline | string collect)
            if string match -q -- '*&*' "$s"; and begin; not set -q __sshc_34; or commandline --is-valid; end; and __sshc_route $s
                set -g __sshc_typed $s
                commandline ' eval $__sshc_bl'
            end
        end
        commandline -f execute
    end
    # A job sent to the background (the line's $argv[1]th): Termwire runs it in a hidden shell,
    # with this shell's context in its runner (__sshc_snap); when that cannot be, it runs as a
    # job of this shell after all. Its folder and the request go as tw's do.
    function __sshc_bg
        set -l __sshc_c $__sshc_bq[$argv[1]]
        set -l __sshc_t /tmp
        set -q TMPDIR; and set __sshc_t (string replace -r '/$' '' -- $TMPDIR)
        set -l __sshc_d (mktemp -d $__sshc_t/termwire-bg-XXXXXXXXXX 2>/dev/null)
        set -l __sshc_e 'no folder for it'
        if test -n "$__sshc_d"; and __sshc_snap $__sshc_d $__sshc_c >$__sshc_d/r
            set __sshc_e (termwire-ctl bg fish (status fish-path) $__sshc_d/r $PWD $__sshc_c 2>&1 >/dev/null)
            and return 0
            set -q __sshc_e[1]; or set __sshc_e refused
            command rm -rf -- $__sshc_d
        end
        set __sshc_e (string replace -r '^tw: ' '' -- $__sshc_e)
        printf 'termwire: could not start a hidden shell (%s); running it as a job\n' (string join '; ' -- $__sshc_e) >&2
        eval "$__sshc_c &"
    end
    # The runner of a hidden shell (`fish --no-config r`): the exported variables exactly (those
    # this shell does not have go; TERM, COLUMNS and LINES are the hidden terminal's), the other
    # variables (as globals: such a fish reads no universal ones), the folder, umask and the
    # functions (not fish's own), each on its own (one that does not take stops nothing), then
    # it deletes its folder, reports that the command starts, runs it and exits with its status.
    function __sshc_snap
        set -l __sshc_x (set -nx)
        echo 'for n in (set -nx); contains -- $n TERM COLUMNS LINES' $__sshc_x '; or set -eg $n; end 2>/dev/null'
        for __sshc_y in $__sshc_x (set -ngu) (set -nUu)
            string match -qr '^(_|argv|status|pipestatus|history|PWD|SHLVL|CMD_DURATION|version|FISH_VERSION|hostname|umask|EUID|last_pid|fish_pid|status_generation|fish_kill_signal|fish_killring|fish_private_mode|fish_history|fish_bind_mode|fish_key_bindings|TERM|COLUMNS|LINES|__fish.*|__sshc.*|_fish_abbr_.*|fish_.*color.*)$' -- $__sshc_y; and continue
            # (No argument: string would read standard input.)
            set -l __sshc_v $$__sshc_y
            set -q __sshc_v[1]; and set __sshc_v (string escape -- $__sshc_v)
            contains -- $__sshc_y $__sshc_x; and echo set -gx $__sshc_y $__sshc_v '2>/dev/null'
            or echo set -g $__sshc_y $__sshc_v '2>/dev/null'
        end
        echo builtin cd -- (string escape -- $PWD) '2>/dev/null'
        echo umask (umask)
        for __sshc_y in (functions -a -n)
            string match -qr '^(__fish|__sshc|termwire-|fish_prompt$|fish_right_prompt$)' -- $__sshc_y; and continue
            test $__sshc_y = tw; and set -q __sshc_tw; and continue
            set -l p (functions --details -- $__sshc_y)
            string match -q 'embedded:*' -- "$p"; or begin; test -n "$__fish_data_dir"; and string match -q -- "$__fish_data_dir/*" "$p"; end; and continue
            set p (functions -- $__sshc_y | string collect)
            set -q p[1]; and echo eval (string escape -- $p) '2>/dev/null'
        end
        echo command rm -rf -- (string escape -- $argv[1])
        echo "builtin printf '\e]633;P;BgReady=$__sshc_n;%s\a' \$fish_pid"
        printf '%s\n' $argv[2] 'exit $status'
    end
    # The line as typed, into the history: written to its file, which `history merge` reads.
    function __sshc_hist
        test -n "$fish_private_mode"; and return
        set -l f fish
        set -q fish_history; and set f $fish_history
        test -n "$f"; or return
        set -l l (string replace -a '\\' '\\\\' -- $argv[1] | string join '\n')
        printf '%s\n' "- cmd: $l" "  when: "(date +%s) >>$__fish_user_data_dir/{$f}_history 2>/dev/null
        and history merge 2>/dev/null
    end
    # fish showed ` eval $__sshc_bl` after the prompt's last line (__sshc_pl), on one row where
    # it fits: that row again, with the line as typed.
    function __sshc_shown
        set -l p (string replace -ra '\e\][^\a\e]*(\a|\e\\\\)' '' -- "$__sshc_pl")
        set -l v (string replace -ra '\e\[[0-?]*[ -/]*[@-~]|\e[()][0-9A-Za-z]|\e.' '' -- "$p")
        test (math (string length -- "$v") + 17) -lt $COLUMNS; or return
        printf '\e[A\r\e[J%s%s\n' "$p" (string replace -ra '[\x00-\x08\x0b-\x1f\x7f]' '?' -- $argv[1] | string collect)
    end
    function __sshc_preexec --on-event fish_preexec
        set -l l $argv[1]
        set -g __sshc_busy 1
        if set -q __sshc_typed; and test "$l" = ' eval $__sshc_bl'
            set l $__sshc_typed
            __sshc_shown $l
            __sshc_hist $l
        end
        set -e __sshc_typed
        set -l c (__sshc_esc $l)
        set -g __sshc_listnow 1
        printf '\e]633;E;%s;%s\a' "$c" "$__sshc_n"
        set -q __sshc_f3; and printf '\e]133;C\a'
    end
    function __sshc_postexec --on-event fish_postexec
        set -l s $status
        set -e __sshc_busy
        set -q __sshc_f3; and printf '\e]133;D;%s\a' $s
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
    # The keys the app sends (those above and the one that draws the prompt again), reported at
    # each prompt with the nonce. fish 3 binds keys no keyboard sends (`csi`); fish 4 reads keys
    # itself and knows only keys a keyboard has (`f`): Ctrl+Alt+Shift+F9, F10, F12 and F7.
    set -g __sshc_keys f
    set -g __sshc_k ctrl-alt-shift-f{9,10,12} enter ctrl-j ctrl-alt-shift-f7
    if set -q __sshc_f3
        set __sshc_keys csi
        set __sshc_k \e\[2429~ \e\[2430~ \e\[2432~ \r \n \e\[2431~
    end
    # Once for each prompt (fish_prompt runs again each time the prompt is drawn): where it
    # starts (fish 4 marks it itself) and the keys.
    function __sshc_prompt_start --on-event fish_prompt
        set -q __sshc_f3; and printf '\e]133;A\a'
        printf '\e]633;P;Keys=%s;%s\a' $__sshc_n $__sshc_keys
    end
    for m in default insert
        if set -q __sshc_editor
            bind -M $m $__sshc_k[1] __sshc_take
            bind -M $m $__sshc_k[6] __sshc_redraw
            bind -M $m $__sshc_k[2] 'commandline ""'
            bind -M $m $__sshc_k[3] __sshc_accept
            for k in $__sshc_k[4..5]
                bind -M $m $k '__sshc_take \;run'
            end
        else if set -q __sshc_bgok
            # Enter runs the line through __sshc_accept, unless the user bound it to more.
            for k in $__sshc_k[4..5]
                set -l u (bind -M $m $k 2>/dev/null | string match -v -- '*--preset*')
                test -z "$u"; or string match -qr ' execute$' -- $u; and bind -M $m $k __sshc_accept
            end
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
        function fish_prompt
            set -l ec $status
            __sshc_osc7
            __sshc_list
            __sshc_ctx
            # Alt+Enter (the app's Shift+Enter) adds a line.
            printf '\e]633;P;Newline=alt\a'
            # Termwire edits the line (with the session's nonce, and fish 4's keys): each drawing
            # of the prompt is marked where it starts.
            set -q __sshc_editor; and printf '\e]633;P;Editor=%s;redraw\a\e]133;P;k=i\a' "$__sshc_n"
            __sshc_restore_status $ec
            set -g __sshc_pl
            if test "$TERMWIRE_PROMPT" = 1
                # A line for the chips and one of space, then the line typed on.
                printf '\n\n'
            else
                # Its last line is kept for __sshc_shown.
                set -l p (__sshc_orig_prompt | string collect -N)
                printf '%s' "$p"
                set __sshc_pl (string split \n -- "$p")[-1]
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
            set -g __sshc_tw 1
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
