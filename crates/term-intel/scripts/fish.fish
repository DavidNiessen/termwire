# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for fish >= 3.1 (opt-in).
# Emits OSC 7 (cwd), OSC 633 E (command line, with the nonce from TERMWIRE_SHELL_INTEGRATION
# so other output cannot forge it) and, on fish 3 (fish 4 marks prompts natively), OSC 133
# A/B/C/D. Safe to source twice.
if status is-interactive; and set -q TERMWIRE_SHELL_INTEGRATION; and not set -q __sshc_si
    set -g __sshc_si 1
    function __sshc_osc7
        printf '\e]7;file://%s%s\a' $hostname (string escape --style=url -- $PWD)
    end
    # The working directory's names, for completing file names where the app cannot list
    # them itself (an SSH server without SFTP): only with TERMWIRE_LIST set, after a command or
    # a change of directory, at most 500 names (directories end in `/`).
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
            set -l e (string replace -a -- '\\' '\\\\' $f | string replace -a -- ';' '\\x3b')
            test -d $f; and set e "$e/"
            set -a out ";$e"
        end
        set -l dir (string replace -a -- '\\' '\\\\' $PWD | string replace -a -- ';' '\\x3b')
        set -l home (string replace -a -- '\\' '\\\\' "$HOME" | string replace -a -- ';' '\\x3b')
        set -l nonce (string replace -ra -- '[^A-Za-z0-9]' '' "$TERMWIRE_SHELL_INTEGRATION")
        printf '\e]633;P;Files=%s;%s;%s%s\a' "$nonce" "$dir" "$home" (string join -- '' $out)
    end
    function __sshc_restore_status
        return $argv[1]
    end
    function __sshc_preexec --on-event fish_preexec
        # Backslash doubled; `;`, BEL, ESC, CR and BS as \xHH, newlines joined as \x0a.
        set -l c (string replace -a -- '\\' '\\\\' $argv[1] | string replace -a -- ';' '\\x3b' | \
            string replace -a -- \a '\\x07' | string replace -a -- \e '\\x1b' | \
            string replace -a -- \r '\\x0d' | string replace -a -- \b '\\x08')
        set -l n (string replace -ra -- '[^A-Za-z0-9]' '' "$TERMWIRE_SHELL_INTEGRATION")
        set -g __sshc_listnow 1
        printf '\e]633;E;%s;%s\a' (string join -- '\\x0a' $c) "$n"
        if not string match -qr '^[4-9]' -- $version
            printf '\e]133;C\a'
        end
    end
    if not string match -qr '^[4-9]' -- $version
        function __sshc_postexec --on-event fish_postexec
            printf '\e]133;D;%s\a' $status
        end
    end
    # A key no keyboard sends, which the app sends to draw the prompt again under output of a
    # background process (fish 3: fish 4 reads keys differently).
    if not string match -qr '^[4-9]' -- $version
        for m in default insert
            bind -M $m \e\[2425~ 'commandline -f repaint'
        end
    end
    if functions -q fish_prompt
        functions -c fish_prompt __sshc_orig_prompt
        function fish_prompt
            set -l ec $status
            __sshc_osc7
            __sshc_list
            if not string match -qr '^[4-9]' -- $version
                printf '\e]133;A\a\e]633;P;Redraw=prompt\a'
            end
            __sshc_restore_status $ec
            __sshc_orig_prompt
            if not string match -qr '^[4-9]' -- $version
                printf '\e]133;B\a'
            end
        end
    end
end
