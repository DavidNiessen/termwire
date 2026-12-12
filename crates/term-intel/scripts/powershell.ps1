# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for Windows PowerShell 5.1 and PowerShell 7 (opt-in).
# Emits OSC 633 A/B/C/D (prompt and command marks), E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION) and P (Cwd, Shell and, once, the aliases and functions the
# session knows). Safe to load twice. With TERMWIRE_EDITOR=1 (with PSReadLine) Termwire edits
# the command line itself: PowerShell runs what it is sent, and each drawing of the prompt is
# marked where it starts (OSC 133;P;k=i). `tw run|send|key|capture|wait|events|ls|close` ask
# Termwire to control terminals, with the key from TERMWIRE_CTL_KEY (moved out of the
# environment, never printed). With TERMWIRE_BG=1 (with PSReadLine), a line's statements that
# end in `&` run in hidden shells Termwire starts (see background.rs).
if ($env:TERMWIRE_SHELL_INTEGRATION -and -not $Global:__VpSi -and $Host.Name -eq 'ConsoleHost') {
  $Global:__VpSi = $true
  $Global:__VpHist = -1
  $Global:__VpFirst = $true
  $Global:__VpExit = $global:LASTEXITCODE
  $Global:__VpPrompt = $function:prompt
  # VS Code's escaping for OSC 633 values: backslash doubled, ';' and control characters as \xHH.
  # Characters past ASCII as \uHHHH: the console writes in its code page, which may not have them.
  function Global:__VpEsc([string]$s) {
    [regex]::Replace($s, '[\\;\x00-\x1f\x7f-\uffff]', {
      param($m)
      $c = [int][char]$m.Value
      if ($m.Value -eq '\') { '\\' } elseif ($c -gt 0x7f) { '\u{0:x4}' -f $c } else { '\x{0:x2}' -f $c }
    })
  }
  # Git for the chips runs in whatever folder the user is in, which may be a repository from
  # anywhere (a download, a shared server): nothing in it may make git run a program. No
  # fsmonitor, hooks, external diff, lazy fetches or optional locks; filter drivers are turned
  # off by name (__VpGitChanges), and without that the changes are not counted.
  function Global:__VpGit {
    $vars = @{ GIT_NO_LAZY_FETCH = '1'; GIT_TERMINAL_PROMPT = '0' }
    $old = @{}
    foreach ($n in $vars.Keys) { $old[$n] = [Environment]::GetEnvironmentVariable($n) }
    try {
      foreach ($n in $vars.Keys) { [Environment]::SetEnvironmentVariable($n, $vars[$n]) }
      & git --no-pager --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null `
        -c protocol.allow=never -c diff.external= -c status.submoduleSummary=false @args
    } finally {
      foreach ($n in $vars.Keys) { [Environment]::SetEnvironmentVariable($n, $old[$n]) }
    }
  }
  # Whether git may find a work tree from here (the file system location, where git starts):
  # GIT_DIR, or a .git in this folder or one above. Elsewhere the chips start no git at all.
  function Global:__VpRepo {
    if ($env:GIT_DIR) { return $true }
    $d = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath
    while ($d) {
      $g = [IO.Path]::Combine($d, '.git')
      if ([IO.File]::Exists($g) -or [IO.Directory]::Exists($g)) { return $true }
      $d = [IO.Path]::GetDirectoryName($d)
    }
    $false
  }
  # The changes, unless that might run a filter driver: when the filters cannot be listed (git
  # before 2.6 has no --name-only) or turned off by name, nothing is counted.
  function Global:__VpGitChanges {
    $off = @()
    $names = @(__VpGit config --name-only --get-regexp '^filter\.' 2>$null)
    if ($LASTEXITCODE -gt 1) { return '' }
    foreach ($key in $names) {
      $f = $key -replace '^filter\.(.*)\.[^.]*$', '$1'
      if ($f -match '[="\s]') { return '' }
      $off += '-c', "filter.$f.clean=", '-c', "filter.$f.smudge=", '-c', "filter.$f.process=", '-c', "filter.$f.required=false"
    }
    [string]@(__VpGit @off status --porcelain --ignore-submodules=all 2>$null).Count
  }
  # Termwire draws the prompt (TERMWIRE_PROMPT=1): what its context chips show.
  function Global:__VpCtx {
    $e = [char]27
    $a = [char]7
    $user = if ($env:USERNAME) { $env:USERNAME } else { $env:USER }
    $kube = ''
    $cfg = if ($env:KUBECONFIG) { ($env:KUBECONFIG -split [IO.Path]::PathSeparator)[0] } else { Join-Path $HOME '.kube/config' }
    if ($cfg -and (Test-Path -LiteralPath $cfg -PathType Leaf)) {
      $m = Select-String -LiteralPath $cfg -Pattern '^current-context:\s*(.*)$' -ErrorAction Ignore | Select-Object -First 1
      if ($m) { $kube = $m.Matches[0].Groups[1].Value.Trim('"', ' ') }
    }
    $branch = ''
    $changes = ''
    # git leaves its exit code in $LASTEXITCODE, where the user's command left theirs.
    $code = $global:LASTEXITCODE
    if ((__VpRepo) -and (Get-Command git -CommandType Application -ErrorAction Ignore)) {
      $branch = __VpGit symbolic-ref --short -q HEAD 2>$null
      # 1: HEAD is a commit (detached); more: git finds no repository it may read here.
      if ($LASTEXITCODE -eq 1) { $branch = __VpGit rev-parse --short HEAD 2>$null }
      if ($branch) { $changes = __VpGitChanges }
    }
    $global:LASTEXITCODE = $code
    $props = [ordered]@{
      User = $user
      Host = [Environment]::MachineName
      Venv = if ($env:VIRTUAL_ENV) { Split-Path -Leaf $env:VIRTUAL_ENV } else { '' }
      Conda = $env:CONDA_DEFAULT_ENV
      Kube = $kube
      Git = $branch
      GitChanges = $changes
    }
    ($props.GetEnumerator() | ForEach-Object { "$e]633;P;$($_.Key)=$(__VpEsc ([string]$_.Value))$a" }) -join ''
  }
  # Termwire draws the prompt: a line for its chips and one of space, then the line typed on;
  # the lines after the first of a command start at the left edge, as in a text editor.
  # PSReadLine before 2.2 (Windows PowerShell 5.1 has 2.0) counts an empty line of a command as
  # no row at all when nothing goes before it, and then types and redraws rows too high. It
  # counts what its colour for the continuation prompt writes, though: there that colour also
  # saves and restores the cursor (ESC 7, ESC 8), which shows nothing.
  if ($env:TERMWIRE_PROMPT -eq '1') {
    try {
      if ((Get-Command Set-PSReadLineOption -ErrorAction Ignore).Parameters.ContainsKey('ExtraPromptLineCount')) {
        Set-PSReadLineOption -ExtraPromptLineCount 2
      }
      Set-PSReadLineOption -ContinuationPrompt ''
      & {
        $v = (Get-Module PSReadLine).Version
        if ($v -and $v -lt [version]'2.2') {
          $c = (Get-PSReadLineOption).ContinuationPromptColor
          Set-PSReadLineOption -Colors @{ ContinuationPrompt = "$c$([char]27)7$([char]27)8" }
        }
      }
    } catch {}
  }
  # Termwire's Shift+Enter puts a new line into the command: it sends Alt+Enter (ESC CR, which
  # ConPTY and .NET read as Alt+Enter), bound to AddLine unless the user bound it to something.
  $Global:__VpNewline = $false
  try {
    $k = Get-PSReadLineKeyHandler -Bound -ErrorAction Stop | Where-Object { $_.Key -eq 'Alt+Enter' } | Select-Object -First 1
    if (-not $k) { Set-PSReadLineKeyHandler -Chord 'Alt+Enter' -Function AddLine -ErrorAction Stop; $Global:__VpNewline = $true }
    elseif ($k.Function -eq 'AddLine') { $Global:__VpNewline = $true }
  } catch {}
  # Data Termwire sends after the key that empties the line (the command to put into it): data
  # keys, a half byte each, the high half first (see integrationKeys.ts in the app): Ctrl+Alt+F5
  # to F12 (0 to 7) and Alt+Shift+F5 to F12 (8 to 15). PSReadLine hands them to __VpData in the
  # order they came; one without that key before it does nothing, and none is ever typed into
  # the line. Nothing is read from the console here: PSReadLine may have read it already.
  $Global:__VpIn = $null
  $Global:__VpGot = $null
  function Global:__VpBegin([string]$what) {
    $Global:__VpIn = $what
    $Global:__VpGot = [Collections.Generic.List[int]]::new()
  }
  function Global:__VpData([int]$v) {
    if (-not $Global:__VpIn) { return }
    $Global:__VpGot.Add($v)
    # A command comes 128 keys at a time, each part once the one before is acknowledged: .NET on
    # Linux and macOS reads 1024 bytes of keys at a time and takes a key cut off there for keys
    # of its own. It ends with the key that runs it.
    if (-not ($Global:__VpGot.Count % 128)) {
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;P;Got=$n;$($Global:__VpGot.Count)$([char]7)")
    }
  }
  # A number in 8 half bytes, the most significant first (`$null` past what an int can be).
  function Global:__VpId([int[]]$h) {
    $v = [long]0
    foreach ($x in $h[0..7]) { $v = $v * 16 + $x }
    if ($v -le [int]::MaxValue) { [int]$v } else { $null }
  }
  # The keys that need them come only once all data keys are bound.
  $Global:__VpKeys = $false
  try {
    $i = 0
    foreach ($m in 'Ctrl+Alt', 'Alt+Shift') {
      foreach ($f in 5..12) {
        Set-PSReadLineKeyHandler -Chord "$m+F$f" -ErrorAction Stop -ScriptBlock ([scriptblock]::Create("__VpData $i"))
        $i++
      }
    }
    $Global:__VpKeys = $true
  } catch {}
  # Termwire edits the line (TERMWIRE_EDITOR=1), in a box of its own over the terminal: the
  # console's screen stays as PowerShell drew it. Keys it sends (Ctrl+Alt+Shift+F9, F10, F12):
  # take what was typed ahead into PSReadLine's line (reported, and taken out of it); empty the
  # line (F10), then a command to put into it as data keys (its length in bytes as 8 half bytes,
  # then its UTF-8 bytes); run it (F12) or,
  # when it is not complete (a brace left open), report it back (`;open`). A command that did
  # not all come (or is not valid UTF-8) runs nothing: Termwire is told (`;lost`) and gets it
  # back to edit.
  # Enter in PSReadLine's own line runs nothing: the line is reported to run (`;run`), and
  # Termwire sends it back.
  $Global:__VpEditor = $false
  if ($env:TERMWIRE_EDITOR -eq '1' -and $Global:__VpKeys) {
    function Global:__VpLine([string]$flag) {
      $l = $null
      $c = $null
      [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c)
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;P;Line=$n;$(__VpEsc $l)$flag$([char]7)")
      [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()
    }
    try {
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F9' -ErrorAction Stop -ScriptBlock { __VpLine '' }
      Set-PSReadLineKeyHandler -Chord 'Enter' -ErrorAction Stop -ScriptBlock { __VpLine ';run' }
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F10' -ErrorAction Stop -ScriptBlock {
        __VpBegin 'put'
        [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()
      }
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ErrorAction Stop -ScriptBlock {
        # Not `$h = if (…) { …ToArray() }`: PowerShell makes an empty array (the empty
        # command, Enter on an empty line) $null there.
        $h = $null
        if ($Global:__VpIn -eq 'put') { $h = $Global:__VpGot.ToArray() }
        $Global:__VpIn = $null
        $Global:__VpGot = $null
        [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()
        $p = $null
        $len = if ($null -ne $h -and $h.Count -ge 8) { __VpId $h } else { $null }
        if ($null -ne $len -and $h.Count -eq 8 + 2 * $len) {
          $b = [byte[]]::new($len)
          for ($i = 0; $i -lt $len; $i++) { $b[$i] = $h[8 + 2 * $i] * 16 + $h[9 + 2 * $i] }
          $p = try { [Text.UTF8Encoding]::new($false, $true).GetString($b) } catch { $null }
        }
        if ($null -eq $p) { __VpLine ';lost'; return }
        [Microsoft.PowerShell.PSConsoleReadLine]::Insert($p)
        $a = $null
        $tk = $null
        $er = $null
        $c = $null
        [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$a, [ref]$tk, [ref]$er, [ref]$c)
        if (@($er | Where-Object IncompleteInput).Count) { __VpLine ';open' }
        else { [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() }
      }
      $Global:__VpEditor = $true
      # On Windows the console paints the screen (ConPTY, also on an SSH server): Termwire
      # writes nothing into it, and leaves the prompt where the console draws it.
      $Global:__VpPaints = if ([Environment]::OSVersion.Platform -eq 'Win32NT') { ';paints' } else { '' }
    } catch {}
  }
  # There, Termwire cannot move the prompt under output of a process in the background either:
  # Ctrl+Alt+Shift+F7 has PSReadLine draw it again on a row of its own under that output (which
  # stays), with what is typed into its line.
  $Global:__VpRedraw = ''
  if ($Global:__VpEditor) {
    try {
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F7' -ErrorAction Stop -ScriptBlock {
        if ([Console]::CursorLeft -gt 0) { [Console]::Write("`r`n") }
        [Microsoft.PowerShell.PSConsoleReadLine]::InvokePrompt($null, [Console]::CursorTop)
      }
      $Global:__VpRedraw = ';redraw'
    } catch {}
  }
  # The prompt starts on a line of its own (the fresh line of the prompt mark): after output that
  # did not end its line (cmd's "Terminate batch job (Y/N)?" after Ctrl+C) and, with Termwire's
  # prompt, whose chips go on the row it starts on, on a row with text at the cursor (a progress
  # bar that left the cursor at the start of its line). Where the console paints the screen
  # (Windows: ConPTY, also on an SSH server) the terminal cannot do it; elsewhere it does it at
  # the mark.
  function Global:__VpFreshLine {
    if ([Environment]::OSVersion.Platform -ne 'Win32NT') { return '' }
    try {
      if ([Console]::CursorLeft -gt 0) { return "`r`n" }
      if ($env:TERMWIRE_PROMPT -ne '1') { return '' }
      $raw = $Host.UI.RawUI
      $y = $raw.CursorPosition.Y
      $row = $raw.GetBufferContents([Management.Automation.Host.Rectangle]::new(0, $y, $raw.BufferSize.Width - 1, $y))
      foreach ($c in $row) { if (-not [char]::IsWhiteSpace($c.Character) -and $c.Character -ne [char]0) { return "`r`n" } }
    } catch {}
    ''
  }
  # `s` in single quotes (also the quotes PowerShell takes for them: ‘ ’ ‚ ‛).
  function Global:__VpQ([string]$s) {
    "'" + [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($s) + "'"
  }
  # What starts `cmd` as `Start-Job`, in the current folder: Windows PowerShell 5.1 does not
  # know `cmd &` (PowerShell 7 runs it as a job).
  function Global:__VpJob([string]$cmd) {
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') { $cmd = "Set-Location -LiteralPath $(__VpQ $loc.ProviderPath); $cmd" }
    "Start-Job -ScriptBlock ([scriptblock]::Create($(__VpQ $cmd)))"
  }
  # Without hidden shells, a 5.1 line that ends in `&` runs as `Start-Job` (history keeps the
  # line as typed).
  function Global:__VpBackground([string]$line) {
    if ($PSVersionTable.PSVersion.Major -ge 6 -or -not $line.Contains('&')) { return $line }
    $amps = __VpAmps $line
    $cmd = $line.TrimEnd()
    if ($null -eq $amps -or $amps.Count -ne 1 -or $amps[0] -ne $cmd.Length - 1) { return $line }
    __VpJob $cmd.Substring(0, $cmd.Length - 1)
  }
  # Windows PowerShell 5.1 has no `&` operator. Its parser reports each as an error, which
  # depends on what comes before it: AmpersandNotAllowed after a command (`npm start &`), an
  # unexpected token and a missing expression after an expression (`'text' &`). The offsets of
  # the `&`s that stand for it: the line's first error must be at an `&` token or right after
  # one (only blanks between); that `&` is read as `;`, and so on until the line parses. $null
  # when an error is anywhere else (the line is not valid for another reason), or there is none.
  function Global:__VpAmps([string]$line) {
    $c = $line.ToCharArray()
    $amps = [Collections.Generic.List[int]]::new()
    while ($true) {
      $s = -join $c
      $t = $null
      $e = $null
      $null = [Management.Automation.Language.Parser]::ParseInput($s, [ref]$t, [ref]$e)
      if (-not $e.Count) { break }
      $at = @($e | ForEach-Object { $_.Extent.StartOffset } | Sort-Object)[0]
      $amp = @($t | Where-Object {
          $_.Kind -eq 'Ampersand' -and $_.Extent.EndOffset -le $at + 1 -and
          ($_.Extent.StartOffset -eq $at -or -not $s.Substring($_.Extent.EndOffset, $at - $_.Extent.EndOffset).Trim())
        } | ForEach-Object { $_.Extent.StartOffset })
      if (-not $amp.Count) { return $null }
      $o = $amp[-1]
      if ($amps.Contains($o)) { return $null }
      $amps.Add($o)
      $c[$o] = ';'
    }
    if (-not $amps.Count) { return $null }
    $amps.Sort()
    return , $amps.ToArray()
  }
  # Background commands (TERMWIRE_BG=1, with the control key, with PSReadLine): the statements of
  # a line that end in `&` run in hidden shells Termwire starts next to this one (see
  # background.rs), not as jobs. Those of the line itself, by PowerShell's parser: not one in a
  # script block, a loop or a function (`& { … }` calls one); `a && b &` is one, as PowerShell
  # 7 has it. Windows PowerShell 5.1 has no `&` operator and reports each as an error: read
  # again with `;` for them (__VpAmps), each must end a statement of the line (or nothing
  # goes). The line to run instead has a call of __VpBg for each (with the statement in
  # __VpBgCmds), where it stood: what comes before it ran by then (`cd web; npm start &`).
  function Global:__VpRoute([string]$line) {
    $t = $null
    $e = $null
    $ast = [Management.Automation.Language.Parser]::ParseInput($line, [ref]$t, [ref]$e)
    $old = $PSVersionTable.PSVersion.Major -lt 6
    $amps = @()
    if ($old) {
      $amps = __VpAmps $line
      if ($null -eq $amps) { return }
      $c = $line.ToCharArray()
      foreach ($o in $amps) { $c[$o] = ';' }
      $ast = [Management.Automation.Language.Parser]::ParseInput((-join $c), [ref]$t, [ref]$e)
    }
    if ($e.Count -or $ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock -or -not $ast.EndBlock) { return }
    $parts = @()
    foreach ($s in $ast.EndBlock.Statements) {
      $end = $s.Extent.EndOffset
      $o = $null
      if ($old) {
        $o = @($amps | Where-Object { $_ -ge $end })[0]
        if ($null -ne $o -and $line.Substring($end, $o - $end).Trim()) { $o = $null }
      } elseif ($s.PSObject.Properties['Background'] -and $s.Background) {
        $o = @($t | Where-Object { $_.Kind -eq 'Ampersand' -and $_.Extent.StartOffset -ge $end })[0].Extent.StartOffset
      }
      if ($null -ne $o) { $parts += , @($s.Extent.StartOffset, $o) }
    }
    if (-not $parts.Count -or ($old -and $parts.Count -ne $amps.Count)) { return }
    $cmds = @()
    $out = ''
    $p = 0
    foreach ($x in $parts) {
      $cmds += $line.Substring($x[0], $x[1] - $x[0]).Trim()
      $out += $line.Substring($p, $x[0] - $p) + "__VpBg $($cmds.Count - 1);"
      $p = $x[1] + 1
    }
    $Global:__VpBgCmds = $cmds
    $out + $line.Substring($p)
  }
  # A statement sent to the background (the line's $i-th): Termwire runs it in a hidden shell,
  # with this session's context in its runner (__VpSnap); when that cannot be, it runs as a job
  # after all. The folder and the request go as tw's do; the exit code stays the line's.
  function Global:__VpBg([int]$i) {
    $c = $Global:__VpBgCmds[$i]
    $code = $global:LASTEXITCODE
    $why = 'no folder for it'
    $d = Join-Path ([IO.Path]::GetTempPath()) ('termwire-bg-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
    try {
      # Private from the start: the runner holds the environment.
      if ($IsLinux -or $IsMacOS) {
        try { $null = [IO.Directory]::CreateDirectory($d, [IO.UnixFileMode]448) }
        catch { & /bin/mkdir -m 700 -- $d; if ($LASTEXITCODE) { throw } }
      } else { $null = New-Item -ItemType Directory -Path $d -ErrorAction Stop }
      $r = Join-Path $d 'r.ps1'
      # With a BOM: Windows PowerShell reads a file without one in the ANSI code page.
      [IO.File]::WriteAllText($r, (__VpSnap $d $c), [Text.UTF8Encoding]::new($true))
      $sh = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh' } else { 'powershell' }
      $Global:__VpQuiet = [Collections.Generic.List[string]]::new()
      $null = termwire-ctl bg $sh ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName) $r $executionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath $c
      if ($global:LASTEXITCODE -eq 0) { $global:LASTEXITCODE = $code; return }
      $why = (@($Global:__VpQuiet) -replace '^tw: ', '') -join '; '
      if (-not $why) { $why = 'refused' }
    } catch {} finally { $Global:__VpQuiet = $null }
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction Ignore
    $global:LASTEXITCODE = $code
    [Console]::Error.WriteLine("termwire: could not start a hidden shell ($why); running it as a job")
    $job = if ($PSVersionTable.PSVersion.Major -ge 6) { "$c &" } else { __VpJob $c }
    . ([scriptblock]::Create($job))
  }
  # The runner of a hidden shell (`-File r.ps1`): output in UTF-8; the environment exactly (what
  # this session does not have goes; TERM, COLUMNS and LINES are the hidden terminal's); the
  # modules (by path), variables (with PSSerializer; preferences too, not automatic or read-only
  # ones), default parameter values, functions and aliases the user has (not modules' or this
  # script's); the location. Each item on its own: one that does not take stops nothing. Then it
  # deletes its folder, reports that the command starts, runs it and exits with its status (a
  # program's exit code, or 1 when it failed).
  function Global:__VpSnap([string]$d, [string]$c) {
    $o = [Collections.Generic.List[string]]::new()
    $val = {
      param($v)
      if ($v -is [scriptblock]) { "[scriptblock]::Create($(__VpQ $v))" }
      else {
        $x = "[Management.Automation.PSSerializer]::Deserialize($(__VpQ ([Management.Automation.PSSerializer]::Serialize($v, 2))))"
        if ($v -is [array]) { "[object[]]$x" } else { $x }
      }
    }
    $o.Add('try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding } catch {}')
    $cmp = if ($IsLinux -or $IsMacOS) { 'Ordinal' } else { 'OrdinalIgnoreCase' }
    $o.Add("`$__VpE = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::$cmp)")
    foreach ($v in Get-ChildItem Env:) {
      if ($v.Name -notin 'TERM', 'COLUMNS', 'LINES') { $o.Add("`$__VpE[$(__VpQ $v.Name)] = $(__VpQ $v.Value)") }
    }
    $o.Add('foreach ($k in @([Environment]::GetEnvironmentVariables().Keys)) { if (-not $__VpE.ContainsKey($k) -and $k -notin ''TERM'', ''COLUMNS'', ''LINES'') { try { [Environment]::SetEnvironmentVariable($k, $null) } catch {} } }')
    $o.Add('foreach ($k in $__VpE.Keys) { try { [Environment]::SetEnvironmentVariable($k, $__VpE[$k]) } catch {} }')
    foreach ($m in Get-Module) {
      if ($m.Name -eq 'PSReadLine' -or -not $m.Path) { continue }
      $p = Join-Path $m.ModuleBase "$($m.Name).psd1"
      if (-not (Test-Path -LiteralPath $p)) { $p = $m.Path }
      $o.Add("try { Import-Module -Name $(__VpQ $p) -Global -DisableNameChecking -ErrorAction Ignore -WarningAction Ignore } catch {}")
    }
    $skip = '^(\$|\^|_|args|input|this|foreach|switch|PSItem|Matches|LASTEXITCODE|StackTrace|MyInvocation|PROFILE|PWD|NestedPromptLevel|' +
      'OutputEncoding|PSApplicationOutputEncoding|PSBoundParameters|PSCommandPath|PSScriptRoot|PSCmdlet|PSDebugContext|PSSenderInfo|' +
      'PSSessionOption|PSDefaultParameterValues|ConsoleFileName|Event|EventArgs|EventSubscriber|Sender|SourceArgs|SourceEventArgs|__Vp.*)$'
    foreach ($v in Get-Variable -Scope Global) {
      if ($v.GetType() -ne [Management.Automation.PSVariable] -or $v.Name -match $skip -or
          ($v.Options -band [Management.Automation.ScopedItemOptions]'Constant, ReadOnly, AllScope')) { continue }
      try { $o.Add("try { Set-Variable -Scope Global -Name $(__VpQ $v.Name) -Value ($(& $val $v.Value)) -Force -ErrorAction Ignore } catch {}") } catch {}
    }
    foreach ($k in @($PSDefaultParameterValues.Keys)) {
      try { $o.Add("try { `$PSDefaultParameterValues[$(__VpQ $k)] = $(& $val $PSDefaultParameterValues[$k]) } catch {}") } catch {}
    }
    foreach ($f in Get-ChildItem Function:) {
      if ($f.ModuleName -or $f.Name -match '^(__Vp.*|prompt|PSConsoleHostReadLine|TabExpansion2|termwire-.*)$') { continue }
      $body = $f.ScriptBlock.ToString()
      if ($f.CommandType -eq 'Filter') { $body = "process {$body}" }
      $o.Add("try { Set-Item -LiteralPath $(__VpQ "Function:global:$($f.Name)") -Value ([scriptblock]::Create($(__VpQ $body))) -Force -ErrorAction Ignore } catch {}")
    }
    foreach ($a in Get-Alias) {
      if ($a.ModuleName -or $a.Definition -like 'termwire-*' -or
          ($a.Options -band [Management.Automation.ScopedItemOptions]'Constant, ReadOnly, AllScope')) { continue }
      $o.Add("Set-Alias -Name $(__VpQ $a.Name) -Value $(__VpQ $a.Definition) -Scope Global -Force -ErrorAction Ignore")
    }
    # The file system location (where programs start), then any other the user is in.
    $loc = $executionContext.SessionState.Path.CurrentLocation
    $o.Add("Set-Location -LiteralPath $(__VpQ $executionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath) -ErrorAction Ignore")
    if ($loc.Provider.Name -ne 'FileSystem') { $o.Add("Set-Location -LiteralPath $(__VpQ $loc.Path) -ErrorAction Ignore") }
    $o.Add("Remove-Item -LiteralPath $(__VpQ $d) -Recurse -Force -ErrorAction Ignore")
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    $o.Add("[Console]::Write(""`$([char]27)]633;P;BgReady=$n;`$PID`$([char]7)"")")
    $o.Add('$global:LASTEXITCODE = $null')
    $o.Add($c)
    $o.Add('if ($?) { exit 0 } elseif ($global:LASTEXITCODE -is [int] -and $global:LASTEXITCODE) { exit $global:LASTEXITCODE } else { exit 1 }')
    ($o -join "`n") + "`n"
  }
  function Global:prompt {
    $ok = $global:?
    $code = $global:LASTEXITCODE
    $e = [char]27
    $a = [char]7
    # Drawn again while the line is read (Ctrl+L): only the prompt, marked where it starts.
    if ($Global:__VpReading) {
      $text = if ($env:TERMWIRE_PROMPT -eq '1') { "`n`n" } elseif ($Global:__VpPrompt) { (& $Global:__VpPrompt) -join '' } else { "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
      $global:LASTEXITCODE = $code
      return "$e]133;P;k=i$a$text$e]633;B$a"
    }
    $out = __VpFreshLine
    # What the chips show (git takes a while on Windows) comes once the prompt is drawn, as
    # reading the line starts (`PSConsoleHostReadLine` below): the command that ran goes to its
    # block meanwhile. Without PSReadLine, first thing here (the list of commands below cannot
    # hold it up).
    if ($env:TERMWIRE_PROMPT -eq '1' -and -not $Global:__VpReadLine) { $out += __VpCtx }
    $last = Get-History -Count 1
    # A line that ran with calls of __VpBg in it (__VpRoute): the history has it as typed.
    if ($Global:__VpRan -and $last -and $last.CommandLine -ceq $Global:__VpRan) {
      try {
        Clear-History -Id $last.Id
        [pscustomobject]@{ CommandLine = $Global:__VpTyped; ExecutionStatus = $last.ExecutionStatus
          StartExecutionTime = $last.StartExecutionTime; EndExecutionTime = $last.EndExecutionTime } | Add-History
        $last = Get-History -Count 1
      } catch {}
    }
    $Global:__VpRan = $null
    if ($Global:__VpFirst) {
      $Global:__VpFirst = $false
      $names = @(Get-Alias | ForEach-Object Name) + @(Get-ChildItem Function: | ForEach-Object Name)
      $names += @(Get-Command -ListImported -CommandType Cmdlet -ErrorAction Ignore | ForEach-Object Name)
      $list = ($names | Where-Object { $_ -notmatch '[,;\s]' } | Sort-Object -Unique) -join ','
      $out += "$e]633;P;TermwireCommands=$(__VpEsc $list)$a"
    } elseif ($last -and $last.Id -ne $Global:__VpHist) {
      $exit = if ($ok) { 0 } elseif ($code -is [int] -and $code -ne 0 -and $code -ne $Global:__VpExit) { $code } else { 1 }
      $out += "$e]633;D;$exit$a"
    } else {
      $out += "$e]633;D$a"
    }
    if ($last) { $Global:__VpHist = $last.Id }
    $global:LASTEXITCODE = $code
    $out += "$e]633;A$a$e]633;P;Shell=powershell$a"
    if ($Global:__VpNewline) { $out += "$e]633;P;Newline=alt$a" }
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    # The keys bound above (with the nonce): what Termwire sends goes with them.
    if ($Global:__VpEditor) { $out += "$e]633;P;Keys=$n;ps$a" }
    if ($Global:__VpEditor) { $out += "$e]633;P;Editor=$n$Global:__VpPaints$Global:__VpRedraw$a$e]133;P;k=i$a" }
    # Where the lines after the first of a command start (PSReadLine's continuation prompt).
    try { $out += "$e]633;P;Continuation=$(__VpEsc (Get-PSReadLineOption).ContinuationPrompt)$a" } catch {}
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      $out += "$e]633;P;Cwd=$(__VpEsc $loc.ProviderPath)$a"
    }
    $text = if ($env:TERMWIRE_PROMPT -eq '1') { "`n`n" }
      elseif ($Global:__VpPrompt) { (& $Global:__VpPrompt) -join '' }
      else { "PS $loc> " }
    $global:LASTEXITCODE = $code
    "$out$text$e]633;B$a"
  }
  # Termwire draws its own inline suggestions: PSReadLine's predictions (2.1 and later) would
  # show a second one, which Windows' console draws on a black background. Only this session.
  try {
    if ((Get-Command Set-PSReadLineOption -ErrorAction Ignore).Parameters.ContainsKey('PredictionSource')) {
      Set-PSReadLineOption -PredictionSource None
    }
  } catch {}
  if (Get-Command PSConsoleHostReadLine -ErrorAction Ignore) {
    $Global:__VpReadLine = $function:PSConsoleHostReadLine
    function Global:PSConsoleHostReadLine {
      # Asked again only after a command ran or in another folder: Enter on an empty line (also
      # held down) does not wait for git.
      $k = "$Global:__VpHist|$($executionContext.SessionState.Path.CurrentLocation)"
      if ($env:TERMWIRE_PROMPT -eq '1' -and $k -ne $Global:__VpCtxAt) {
        $Global:__VpCtxAt = $k
        try { [Console]::Write((__VpCtx)) } catch {}
      }
      $Global:__VpReading = $true
      try { $line = (& $Global:__VpReadLine) -join '' } finally { $Global:__VpReading = $false }
      $Global:__VpExit = $global:LASTEXITCODE
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;E;$(__VpEsc $line);$n$([char]7)$([char]27)]633;C$([char]7)")
      if ($Global:__VpBgOk -and $line.Contains('&')) {
        $r = try { __VpRoute $line } catch { $null }
        if ($r) { $Global:__VpTyped = $line; $Global:__VpRan = $r; return $r }
      }
      __VpBackground $line
    }
  }
  # `tw [open] [--wait] FILE[:LINE[:COL]]…`, `tw files|folder [DIR]`, `tw diff A B`, `tw log FILE`: opened in
  # Termwire. With --wait, returns once the files are closed there (Termwire deletes the marker).
  function Global:termwire-open {
    $c = 'open'; $a = @($args); $m = $null
    if ($a.Count -and @('open', 'files', 'folder', 'diff', 'log') -contains $a[0]) { $c = $a[0]; $a = @($a | Select-Object -Skip 1) }
    # Links (scheme://…, mailto:…) among the files go to `tw open` for the browser.
    $u = @()
    if ($c -eq 'open') {
      $f = @(); foreach ($x in $a) { if ([string]$x -match '^[A-Za-z][-A-Za-z0-9+.]*://|^mailto:') { $u += [string]$x } else { $f += $x } }
      $a = $f
      if ($u.Count -and (-not $a.Count -or ($a.Count -eq 1 -and @('--wait', '-w') -contains $a[0]))) { termwire-ctl open @u; return }
    }
    if ($c -eq 'open' -and $a.Count -and @('--wait', '-w') -contains $a[0]) {
      $a = @($a | Select-Object -Skip 1); $c = 'wait'
      $m = Join-Path ([IO.Path]::GetTempPath()) ('termwire-wait-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType File -Path $m | Out-Null
    }
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    $p = @($c, (__VpEsc (Get-Location).ProviderPath)) + @(@($m) + $a | Where-Object { $null -ne $_ } | ForEach-Object { __VpEsc ([string]$_) })
    [Console]::Write("$([char]27)]633;P;TermwireOpen=$n;$($p -join ';')$([char]7)")
    if ($u.Count) { termwire-ctl open @u }
    if ($m) { while (Test-Path -LiteralPath $m) { Start-Sleep -Milliseconds 200 } }
  }
  # The key for `tw` control requests: in this session only, not handed to the programs it runs.
  $Global:__VpCk = $env:TERMWIRE_CTL_KEY
  $env:TERMWIRE_CTL_KEY = $null
  # Hidden shells for statements sent to the background (__VpRoute), where Termwire starts them.
  $Global:__VpBgOk = $env:TERMWIRE_BG -eq '1' -and [bool]$Global:__VpCk
  $env:TERMWIRE_BG = $null
  # No $BROWSER here (bash, zsh and fish only): `tw open URL` opens links.
  $env:TERMWIRE_LINK_KEY = $null; $env:TERMWIRE_BROWSER = $null
  # `tw run|send|key|capture|wait|events|ls|close|help|open …` (see the bash script): the request in a
  # private folder with the key, only the folder named to Termwire, which answers into it
  # (o.1, o.2, … to print, last x: the exit status, then a message). Text piped to `tw send`
  # is sent. The exit status is in $LASTEXITCODE.
  # A message for standard error, or for __VpBg (which says why it could not start a hidden shell).
  function Global:__VpErr([string]$m) {
    if ($null -ne $Global:__VpQuiet) { $Global:__VpQuiet.Add($m) } else { [Console]::Error.WriteLine($m) }
  }
  function Global:termwire-ctl {
    $piped = @($input)
    $global:LASTEXITCODE = 2
    if (-not $Global:__VpCk) { __VpErr 'tw: this terminal cannot be controlled'; return }
    $d = Join-Path ([IO.Path]::GetTempPath()) ('termwire-ctl-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
    $null = New-Item -ItemType Directory -Path $d
    try {
      if ($IsLinux -or $IsMacOS) { & chmod 700 $d }
      $q = @('tw1', $Global:__VpCk) + @($args | ForEach-Object { ([string]$_).Replace('\', '\\').Replace("`r", '\x0d').Replace("`n", '\x0a') })
      [IO.File]::WriteAllText((Join-Path $d 'q'), (($q -join "`n") + "`n"))
      if ($piped.Count) { [IO.File]::WriteAllText((Join-Path $d 'i'), (($piped | ForEach-Object { [string]$_ }) -join "`n")) }
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;P;TermwireCtl=$n;$(__VpEsc $d)$([char]7)")
      $i = 1; $tries = 0; $idle = 0
      while ($true) {
        $o = Join-Path $d "o.$i"
        if (Test-Path -LiteralPath $o) {
          [IO.File]::ReadAllLines($o, [Text.Encoding]::UTF8)
          Remove-Item -LiteralPath $o; $i++; $idle = 0
        } elseif (Test-Path -LiteralPath (Join-Path $d 'x')) {
          if (Test-Path -LiteralPath $o) { continue }
          $x = @([IO.File]::ReadAllLines((Join-Path $d 'x'), [Text.Encoding]::UTF8))
          if ($x.Count -gt 1) { __VpErr ($x[1..($x.Count - 1)] -join "`n") }
          $global:LASTEXITCODE = [int]$x[0]
          return
        } elseif ((Test-Path -LiteralPath (Join-Path $d 'q')) -and ++$tries -gt 50) {
          __VpErr 'tw: Termwire did not answer'; $global:LASTEXITCODE = 1; return
        } else { Start-Sleep -Milliseconds $(if (++$idle -gt 30) { 500 } else { 100 }) }
      }
    } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction Ignore }
  }
  function Global:termwire-tw {
    if (-not $args.Count -or @('run', 'send', 'key', 'keys', 'capture', 'wait', 'events', 'ls', 'list', 'close', 'help', '--help', '-h') -contains $args[0]) {
      $input | termwire-ctl @args
    } else { termwire-open @args }
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  & {
    $w = @(Get-Command tw -ErrorAction SilentlyContinue)
    $t = @(Get-Command termwire -CommandType Application -ErrorAction SilentlyContinue)
    $r = { param($p) $l = $null; try { $l = [IO.File]::ResolveLinkTarget($p, $true) } catch {}; if ($l) { $l.FullName } else { $p } }
    $own = $t.Count -and -not @($w | Where-Object { $_.CommandType -ne 'Application' }).Count -and (& $r $w[0].Source) -eq (& $r $t[0].Source)
    if (-not $w.Count -or $own) { Set-Alias -Scope Global tw termwire-tw }
  }
}
