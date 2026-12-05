# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for Windows PowerShell 5.1 and PowerShell 7 (opt-in).
# Emits OSC 633 A/B/C/D (prompt and command marks), E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION) and P (Cwd, Shell, Jobs and, once, the aliases and
# functions the session knows). Safe to load twice. With TERMWIRE_EDITOR=1 (with PSReadLine)
# Termwire edits the command line itself: PowerShell runs what it is sent, and each drawing of
# the prompt is marked where it starts (OSC 133;P;k=i).
if ($env:TERMWIRE_SHELL_INTEGRATION -and -not $Global:__VpSi -and $Host.Name -eq 'ConsoleHost') {
  $Global:__VpSi = $true
  $Global:__VpHist = -1
  $Global:__VpFirst = $true
  $Global:__VpExit = $global:LASTEXITCODE
  $Global:__VpPrompt = $function:prompt
  # VS Code's escaping for OSC 633 values: backslash doubled, ';' and control characters as \xHH.
  function Global:__VpEsc([string]$s) {
    [regex]::Replace($s, '[\\;\x00-\x1f\x7f]', {
      param($m)
      if ($m.Value -eq '\') { '\\' } else { '\x{0:x2}' -f [int][char]$m.Value }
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
  function Global:__VpGitChanges {
    $off = @()
    foreach ($key in @(__VpGit config --name-only --get-regexp '^filter\.' 2>$null)) {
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
    if ((Get-Command git -CommandType Application -ErrorAction Ignore) -and
        ((__VpGit rev-parse --is-inside-work-tree 2>$null) -eq 'true')) {
      $branch = __VpGit symbolic-ref --short -q HEAD 2>$null
      if (-not $branch) { $branch = __VpGit rev-parse --short HEAD 2>$null }
      $changes = __VpGitChanges
    }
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
  # The background jobs still running (PowerShell's jobs, by id), for Termwire to pin, and the
  # key that reports what one wrote (with the nonce).
  function Global:__VpJobs {
    $ids = try { @(Get-Job -State Running -ErrorAction Ignore | ForEach-Object Id) -join ',' } catch { '' }
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    "$([char]27)]633;P;Jobs=$ids$([char]7)$([char]27)]633;P;JobOutput=$n$([char]7)"
  }
  # Keys Termwire sends for a background job, each followed by its id (10 digits) and a letter.
  # Ctrl+Alt+Shift+F8 and O: what the job wrote so far (PowerShell keeps it until Receive-Job
  # fetches it; -Keep leaves it to the job), its last 16 KB reported with the nonce.
  # Ctrl+Alt+Shift+F11 and a signal letter (I, T or K: all stop the job): the job stopped. The
  # line typed stays, and keys that are not such an id are dropped: never typed into the line.
  function Global:__VpJobId([string]$letters) {
    $s = ''
    $t = [Diagnostics.Stopwatch]::StartNew()
    while ($s.Length -lt 11 -and $t.ElapsedMilliseconds -lt 1000) {
      if (-not [Console]::KeyAvailable) { Start-Sleep -Milliseconds 1; continue }
      $s += [Console]::ReadKey($true).KeyChar
      $t.Restart()
    }
    $v = 0
    if ($s -match "^(\d{10})[$letters]$" -and [int]::TryParse($Matches[1], [ref]$v)) { $v } else { $null }
  }
  $Global:__VpStops = $false
  try {
    Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F8' -ErrorAction Stop -ScriptBlock {
      $id = __VpJobId 'O'
      if ($null -eq $id) { return }
      $j = Get-Job -Id $id -ErrorAction Ignore
      if (-not $j) { return }
      $o = try { (Receive-Job -Job $j -Keep *>&1 | Out-String -Width 256) -replace "`r", '' } catch { '' }
      if ($o.Length -gt 16384) { $o = $o.Substring($o.Length - 16384) }
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;P;JobOutput=$n;$id;$(__VpEsc $o)$([char]7)")
    }
    Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F11' -ErrorAction Stop -ScriptBlock {
      $id = __VpJobId 'ITK'
      if ($null -ne $id) {
        $j = Get-Job -Id $id -ErrorAction Ignore
        if ($j) { try { Stop-Job -Job $j -ErrorAction Stop } catch {} }
      }
      [Console]::Write((__VpJobs))
    }
    $Global:__VpStops = $true
  } catch {}
  # Termwire edits the line (TERMWIRE_EDITOR=1), in a box of its own over the terminal: the
  # console's screen stays as PowerShell drew it. Keys it sends (Ctrl+Alt+Shift+F9, F10, F12):
  # take what was typed ahead into PSReadLine's line (reported, and taken out of it); put a
  # command into the line (F10, then the command escaped: `\\` and `\u{code point}`, then BEL);
  # run it (F12) or, when it is not complete (a brace left open), report it back (`;open`).
  # Enter in PSReadLine's own line runs nothing: the line is reported to run (`;run`), and
  # Termwire sends it back.
  $Global:__VpEditor = $false
  if ($env:TERMWIRE_EDITOR -eq '1') {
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
      # The command is read up to BEL; nothing comes of it unless all of it came.
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F10' -ErrorAction Stop -ScriptBlock {
        $Global:__VpPut = $null
        $s = [Text.StringBuilder]::new()
        $t = [Diagnostics.Stopwatch]::StartNew()
        while ($t.ElapsedMilliseconds -lt 1000) {
          if (-not [Console]::KeyAvailable) { Start-Sleep -Milliseconds 1; continue }
          $k = [Console]::ReadKey($true).KeyChar
          if ($k -eq [char]7) {
            try {
              $Global:__VpPut = [regex]::Replace($s.ToString(), '\\(\\|u\{([0-9a-f]{1,6})\})', {
                param($m)
                if ($m.Groups[2].Success) { [char]::ConvertFromUtf32([Convert]::ToInt32($m.Groups[2].Value, 16)) } else { '\' }
              })
            } catch {}
            break
          }
          [void]$s.Append($k)
          $t.Restart()
        }
        [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()
      }
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ErrorAction Stop -ScriptBlock {
        $p = $Global:__VpPut
        $Global:__VpPut = $null
        [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine()
        if ($null -eq $p) { return }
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
  # `command &` runs it as a job in PowerShell 7. Windows PowerShell 5.1 does not know it: there
  # it runs as `Start-Job` in the current folder (history keeps the line as typed).
  function Global:__VpBackground([string]$line) {
    if ($PSVersionTable.PSVersion.Major -ge 6) { return $line }
    $tokens = $null
    $errors = $null
    $null = [Management.Automation.Language.Parser]::ParseInput($line, [ref]$tokens, [ref]$errors)
    $cmd = $line.TrimEnd()
    if ($errors.Count -ne 1 -or $errors[0].ErrorId -ne 'AmpersandNotAllowed' -or
        $errors[0].Extent.StartOffset -ne $cmd.Length - 1) { return $line }
    $cmd = $cmd.Substring(0, $cmd.Length - 1)
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      $dir = $loc.ProviderPath.Replace("'", "''")
      $cmd = "Set-Location -LiteralPath '$dir'; $cmd"
    }
    $cmd = $cmd.Replace("'", "''")
    "Start-Job -ScriptBlock ([scriptblock]::Create('$cmd'))"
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
    $out = ''
    # What the chips show (git takes a while on Windows) comes once the prompt is drawn, as
    # reading the line starts (`PSConsoleHostReadLine` below): the command that ran goes to its
    # block meanwhile. Without PSReadLine, first thing here (the list of commands below cannot
    # hold it up).
    if ($env:TERMWIRE_PROMPT -eq '1' -and -not $Global:__VpReadLine) { $out += __VpCtx }
    $last = Get-History -Count 1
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
    if ($Global:__VpStops) { $out += __VpJobs }
    if ($Global:__VpEditor) {
      $out += "$e]633;P;Editor=$($env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', '');keys=ps$Global:__VpPaints$a$e]133;P;k=i$a"
    }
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
      __VpBackground $line
    }
  }
  # `tw [open] [--wait] FILE[:LINE[:COL]]…`, `tw files|folder [DIR]`, `tw diff A B`, `tw log FILE`: opened in
  # Termwire. With --wait, returns once the files are closed there (Termwire deletes the marker).
  function Global:termwire-open {
    $c = 'open'; $a = @($args); $m = $null
    if ($a.Count -and @('open', 'files', 'folder', 'diff', 'log') -contains $a[0]) { $c = $a[0]; $a = @($a | Select-Object -Skip 1) }
    if ($c -eq 'open' -and $a.Count -and @('--wait', '-w') -contains $a[0]) {
      $a = @($a | Select-Object -Skip 1); $c = 'wait'
      $m = Join-Path ([IO.Path]::GetTempPath()) ('termwire-wait-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType File -Path $m | Out-Null
    }
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    $p = @($c, (__VpEsc (Get-Location).ProviderPath)) + @(@($m) + $a | Where-Object { $null -ne $_ } | ForEach-Object { __VpEsc ([string]$_) })
    [Console]::Write("$([char]27)]633;P;TermwireOpen=$n;$($p -join ';')$([char]7)")
    if ($m) { while (Test-Path -LiteralPath $m) { Start-Sleep -Milliseconds 200 } }
  }
  # `tw`, unless another command has that name. The Linux packages' /usr/bin/tw is a link to
  # termwire, which knows none of the subcommands: it makes way.
  & {
    $w = @(Get-Command tw -ErrorAction SilentlyContinue)
    $t = @(Get-Command termwire -CommandType Application -ErrorAction SilentlyContinue)
    $r = { param($p) $l = $null; try { $l = [IO.File]::ResolveLinkTarget($p, $true) } catch {}; if ($l) { $l.FullName } else { $p } }
    $own = $t.Count -and -not @($w | Where-Object { $_.CommandType -ne 'Application' }).Count -and (& $r $w[0].Source) -eq (& $r $t[0].Source)
    if (-not $w.Count -or $own) { Set-Alias -Scope Global tw termwire-open }
  }
}
