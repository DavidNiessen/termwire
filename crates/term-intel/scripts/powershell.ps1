# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for Windows PowerShell 5.1 and PowerShell 7 (opt-in).
# Emits OSC 633 A/B/C/D (prompt and command marks), E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION) and P (Cwd, Shell, Jobs and, once, the aliases and
# functions the session knows). Safe to load twice. With TERMWIRE_EDITOR=1 (with PSReadLine)
# Termwire edits the command line itself: PowerShell runs what it is sent, and each drawing of
# the prompt is marked where it starts (OSC 133;P;k=i). `tw run|send|key|capture|wait|events|
# ls|close` ask Termwire to control terminals, with the key from TERMWIRE_CTL_KEY (moved out of
# the environment, never printed).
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
  # The background jobs that did not end yet (PowerShell's jobs, by id), for Termwire to pin:
  # running, waiting for input, or stopping (a job asked to stop is still pinned until it did,
  # with the key that kills it). Not the jobs of event subscriptions (Register-ObjectEvent).
  $Global:__VpLive = 'NotStarted', 'Running', 'Blocked', 'Stopping', 'Suspending', 'Suspended'
  function Global:__VpJobs {
    $ids = try {
      @(Get-Job -ErrorAction Ignore | Where-Object {
          $_.State -in $Global:__VpLive -and $_ -isnot [Management.Automation.PSEventJob]
        } | ForEach-Object Id) -join ','
    } catch { '' }
    "$([char]27)]633;P;Jobs=$ids$([char]7)"
  }
  # Data Termwire sends after a key that needs it (a job's id, a command to run): data keys, a
  # half byte each, the high half first (see integrationKeys.ts in the app): Ctrl+Alt+F5 to F12
  # (0 to 7) and Alt+Shift+F5 to F12 (8 to 15). PSReadLine hands them to __VpData in the order
  # they came; one without such a key before it does nothing, and none is ever typed into the
  # line. Nothing is read from the console here: PSReadLine may have read it already.
  $Global:__VpIn = $null
  $Global:__VpNeed = 0
  $Global:__VpGot = $null
  function Global:__VpBegin([string]$what, [int]$need) {
    $Global:__VpIn = $what
    $Global:__VpNeed = $need
    $Global:__VpGot = [Collections.Generic.List[int]]::new()
  }
  function Global:__VpData([int]$v) {
    if (-not $Global:__VpIn) { return }
    $Global:__VpGot.Add($v)
    # A command comes 128 keys at a time, each part once the one before is acknowledged: .NET on
    # Linux and macOS reads 1024 bytes of keys at a time and takes a key cut off there for keys
    # of its own.
    if ($Global:__VpIn -eq 'put' -and -not ($Global:__VpGot.Count % 128)) {
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;P;Got=$n;$($Global:__VpGot.Count)$([char]7)")
    }
    # A command (`put`) ends with the key that runs it, not after a number of keys.
    if ($Global:__VpNeed -le 0 -or $Global:__VpGot.Count -lt $Global:__VpNeed) { return }
    $what = $Global:__VpIn
    $got = $Global:__VpGot.ToArray()
    $Global:__VpIn = $null
    $Global:__VpGot = $null
    switch ($what) {
      'stop' { __VpStop $got }
      'out' { __VpOut $got }
    }
  }
  # A job id: 8 half bytes, the most significant first (`$null` past what an id can be).
  function Global:__VpId([int[]]$h) {
    $v = [long]0
    foreach ($x in $h[0..7]) { $v = $v * 16 + $x }
    if ($v -le [int]::MaxValue) { [int]$v } else { $null }
  }
  # Stops a job: its id, then the signal (0 INT and 1 TERM ask it to stop, 2 KILL also ends its
  # processes). The line typed stays, and the shell does not wait for the job: Stop-Job returns
  # only once the job stopped, which a job in a call that cannot be stopped (a .NET method that
  # waits) never does, and the shell would hang with it, the key that kills it waiting behind.
  # So the job is asked to stop on a thread of its own; what is reported is how it is a moment
  # later, and again once it stopped (see __VpAskStop).
  function Global:__VpStop([int[]]$h) {
    $id = __VpId $h
    if ($null -ne $id -and $h[8] -le 2) {
      $j = Get-Job -Id $id -ErrorAction Ignore
      if ($j -and $j.State -in $Global:__VpLive) {
        $procs = @(if ($h[8] -eq 2) { __VpJobProcesses $j })
        # Killed: the programs the job started go first, then it is asked to stop.
        foreach ($p in $procs) { foreach ($c in (__VpChildren $p.Id)) { __VpKillTree $c } }
        __VpAskStop $j
        __VpWaitJob $j 20
        # Still running (in a call that cannot be stopped): the processes it runs in go too. Where
        # PowerShell does not notice that they ended (it does not on Linux and macOS), the job is
        # marked stopped here: it does not run anymore.
        if ($procs.Count -and $j.State -in $Global:__VpLive) {
          foreach ($p in $procs) { __VpKillTree $p }
          __VpWaitJob $j 20
          if ($j.State -in $Global:__VpLive) { __VpMarkStopped $j }
        }
      }
    }
    [Console]::Write((__VpJobs))
  }
  # Waits for a job to end, at most `n` times 50 ms.
  function Global:__VpWaitJob($j, [int]$n) {
    for ($i = 0; $i -lt $n -and $j.State -in $Global:__VpLive; $i++) { Start-Sleep -Milliseconds 50 }
  }
  # Job.SetJobState is how a job says it ended (protected: what a job type of its own calls).
  function Global:__VpMarkStopped($j) {
    try {
      $set = [Management.Automation.Job].GetMethod('SetJobState', [Reflection.BindingFlags]'Instance,NonPublic',
        $null, [type[]]@([Management.Automation.JobState]), $null)
      foreach ($c in @($j.ChildJobs) + @($j)) {
        if ($c.State -in $Global:__VpLive) { try { $null = $set.Invoke($c, @([Management.Automation.JobState]::Stopped)) } catch {} }
      }
    } catch {}
  }
  # Asks a job to stop on a thread of its own (a runspace), which reports the jobs once it
  # stopped: nothing runs in this one while PSReadLine waits for a key (it runs event actions,
  # but on Linux and macOS .NET writes nothing to the console then; the thread writes to the
  # terminal itself there). Its jobs are this runspace's (PowerShell keeps them where no public
  # property shows them: else the ones there were when it was asked).
  $Global:__VpStopping = [Collections.Generic.List[object]]::new()
  # (Its text runs there: a script block belongs to the runspace it was made in.)
  $Global:__VpStopScript = {
    param($j, $rs, $jobs, $live)
    try { $j.StopJob() } catch {}
    try {
      $repo = $rs.GetType().GetProperty('JobRepository', [Reflection.BindingFlags]'Instance,Public,NonPublic')
      if ($repo) { $jobs = @($repo.GetValue($rs).Jobs) }
    } catch {}
    $ids = @($jobs | Where-Object { $_.State -in $live -and $_ -isnot [Management.Automation.PSEventJob] } | ForEach-Object Id) -join ','
    $report = "$([char]27)]633;P;Jobs=$ids$([char]7)"
    if ([Environment]::OSVersion.Platform -eq 'Win32NT') { [Console]::Write($report) }
    else {
      try {
        $tty = [IO.File]::OpenWrite('/dev/tty')
        $bytes = [Text.Encoding]::ASCII.GetBytes($report)
        $tty.Write($bytes, 0, $bytes.Length)
        $tty.Dispose()
      } catch {}
    }
  }.ToString()
  function Global:__VpAskStop($j) {
    # The threads that asked before and are done.
    foreach ($s in @($Global:__VpStopping)) {
      if ($s.Result.IsCompleted) { $s.Shell.Dispose(); $null = $Global:__VpStopping.Remove($s) }
    }
    try {
      $ps = [PowerShell]::Create()
      $null = $ps.AddScript($Global:__VpStopScript).AddArgument($j).AddArgument([runspace]::DefaultRunspace).
        AddArgument(@(Get-Job -ErrorAction Ignore)).AddArgument($Global:__VpLive)
      $Global:__VpStopping.Add([pscustomobject]@{ Shell = $ps; Result = $ps.BeginInvoke() })
    } catch {}
  }
  # The processes a job runs in, where it has its own (Start-Job and `&` start a PowerShell for
  # each job). PowerShell keeps them where no property shows them, and where they are differs
  # between its versions: they are looked for in what the job's runspace holds (a few objects
  # deep, only PowerShell's own).
  function Global:__VpJobProcesses($j) {
    $flags = [Reflection.BindingFlags]'Instance,Public,NonPublic,DeclaredOnly'
    $sma = [Management.Automation.PowerShell].Assembly
    $seen = [Collections.Generic.HashSet[int]]::new()
    $found = [Collections.Generic.List[Diagnostics.Process]]::new()
    $queue = [Collections.Generic.Queue[object]]::new()
    foreach ($c in @($j) + @($j.ChildJobs)) {
      $r = try { $c.Runspace } catch { $null }
      $info = try { $r.ConnectionInfo.GetType().Name } catch { '' }
      if ($info -eq 'NewProcessConnectionInfo') { $queue.Enqueue(@($r, 0)) }
    }
    while ($queue.Count) {
      $o, $depth = $queue.Dequeue()
      if ($null -eq $o -or -not $seen.Add([Runtime.CompilerServices.RuntimeHelpers]::GetHashCode($o))) { continue }
      if ($o -is [Diagnostics.Process]) {
        if (-not $o.HasExited -and $o.Id -ne $PID) { $found.Add($o) }
        continue
      }
      if ($depth -ge 6) { continue }
      for ($t = $o.GetType(); $t -and $t.Assembly -eq $sma; $t = $t.BaseType) {
        foreach ($f in $t.GetFields($flags)) {
          $ft = $f.FieldType
          if ($ft -ne [Diagnostics.Process] -and ($ft.Assembly -ne $sma -or $ft.IsValueType -or $ft.IsArray -or
              [Delegate].IsAssignableFrom($ft))) { continue }
          try { $queue.Enqueue(@($f.GetValue($o), ($depth + 1))) } catch {}
        }
      }
    }
    $found
  }
  # The processes `$id` started, and the ones they started (by their parents' ids, which Windows
  # keeps for a process whose parent ended: only those started after it count).
  function Global:__VpChildren([int]$id) {
    $all = @(try { Get-Process -ErrorAction Ignore } catch { })
    $parents = @{}
    if ($PSVersionTable.PSVersion.Major -ge 7) {
      # PowerShell 7 knows each process's parent.
      foreach ($p in $all) { try { if ($p.Parent) { $parents[$p.Id] = $p.Parent.Id } } catch {} }
    } else {
      try {
        foreach ($w in (Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId -ErrorAction Stop)) {
          $parents[[int]$w.ProcessId] = [int]$w.ParentProcessId
        }
      } catch { return }
    }
    $byId = @{}
    foreach ($p in $all) { $byId[$p.Id] = $p }
    $out = [Collections.Generic.List[Diagnostics.Process]]::new()
    $todo = [Collections.Generic.Queue[Diagnostics.Process]]::new()
    if ($byId.ContainsKey($id)) { $todo.Enqueue($byId[$id]) }
    while ($todo.Count) {
      $up = $todo.Dequeue()
      $since = try { $up.StartTime } catch { $null }
      foreach ($k in @($parents.Keys)) {
        if ($parents[$k] -ne $up.Id -or $k -eq $up.Id -or -not $byId.ContainsKey($k)) { continue }
        $c = $byId[$k]
        $at = try { $c.StartTime } catch { $null }
        if ($since -and $at -and $at -lt $since) { continue }
        $parents.Remove($k)
        $out.Add($c)
        $todo.Enqueue($c)
      }
    }
    $out
  }
  # Kills a process and the processes it started (.NET before Core 3 cannot: Windows' taskkill).
  function Global:__VpKillTree([Diagnostics.Process]$p) {
    try {
      if ($p.GetType().GetMethod('Kill', [type[]]@([bool]))) { $p.Kill($true) }
      elseif ([Environment]::OSVersion.Platform -eq 'Win32NT') {
        $null = & "$env:SystemRoot\System32\taskkill.exe" /PID $p.Id /T /F 2>&1
      } else { $p.Kill() }
    } catch {}
  }
  # On Windows, a job reads what programs write with the console's code page, which turns their
  # UTF-8 into other characters (`➜` into `Γ₧£`): a line that is UTF-8 in that code page is read
  # as UTF-8 again. A line with characters the code page does not have is left as it is.
  $Global:__VpCodePages = @()
  if ([Environment]::OSVersion.Platform -eq 'Win32NT') {
    try {
      $Global:__VpCodePages = @([Console]::OutputEncoding.CodePage, [Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage) |
        Where-Object { $_ -ne 65001 } | Select-Object -Unique | ForEach-Object { [Text.Encoding]::GetEncoding($_) }
    } catch {}
  }
  function Global:__VpUtf8([string]$s) {
    if ($s -notmatch '[^\x00-\x7f]') { return $s }
    foreach ($c in $Global:__VpCodePages) {
      try {
        $b = $c.GetBytes($s)
        if ($c.GetString($b) -ceq $s) { return [Text.UTF8Encoding]::new($false, $true).GetString($b) }
      } catch {}
    }
    $s
  }
  # What a job wrote, in the order it wrote it, without writing anything to the console.
  # Receive-Job plays a job's Write-Host, warnings, verbose and debug lines and progress onto the
  # console as well (also with -Keep, each time), so it is used only for a job that has none of
  # them and keeps no order of its own. A background job keeps what it wrote in one collection per
  # stream, and the order across them in its results: the stream of each record, the last ones of
  # each stream (Receive-Job without -Keep takes them from there). Verbose and debug lines are not
  # among them: they come last.
  function Global:__VpJobRecords($j) {
    $jobs = @($j.ChildJobs)
    if (-not $jobs.Count) { $jobs = @($j) }
    if ($j.PSJobTypeName -ne 'BackgroundJob') {
      $plays = $false
      foreach ($c in $jobs) {
        if ($c.Warning.Count -or $c.Verbose.Count -or $c.Debug.Count -or $c.Progress.Count -or
            @($c.Information | Where-Object { $_.Tags -contains 'PSHOST' }).Count) { $plays = $true }
      }
      if (-not $plays) { return @(Receive-Job -Job $j -Keep *>&1) }
    }
    $rp = [Management.Automation.Job].GetProperty('Results', [Reflection.BindingFlags]'NonPublic,Instance')
    $kinds = @{ Output = 'Output'; Error = 'Error'; Information = 'Information'; Warning = 'Warning'; WarningRecord = 'Warning' }
    $ordered = 'Output', 'Error', 'Warning', 'Information'
    foreach ($c in $jobs) {
      $order = @(@(try {
        $r = $rp.GetValue($c)
        $n = $r.Count
        for ($i = 0; $i -lt $n; $i++) { $kinds["$($r[$i].ObjectType)"] }
      } catch {}) | Where-Object { $_ })
      $at = @{ Verbose = 0; Debug = 0 }
      foreach ($s in $ordered) {
        $at[$s] = [Math]::Max(0, $c.$s.Count - @($order -ceq $s).Count)
        for ($k = 0; $k -lt $at[$s]; $k++) { $c.$s[$k] }
      }
      foreach ($s in $order) {
        $k = $at[$s]
        if ($k -lt $c.$s.Count) { $c.$s[$k]; $at[$s] = $k + 1 }
      }
      foreach ($s in $ordered + 'Verbose', 'Debug') {
        for ($k = $at[$s]; $k -lt $c.$s.Count; $k++) { $c.$s[$k] }
      }
    }
  }
  # What a job wrote so far, as text (colours as SGR): what it wrote as it wrote it, what
  # programs wrote to stderr too, PowerShell's errors (red) and warnings (yellow) by their
  # message, Write-Host in its colours, and other objects as PowerShell formats them.
  function Global:__VpJobText($j) {
    $e = [char]27
    $sgr = @{ Black = 30; DarkRed = 31; DarkGreen = 32; DarkYellow = 33; DarkBlue = 34; DarkMagenta = 35
      DarkCyan = 36; Gray = 37; DarkGray = 90; Red = 91; Green = 92; Yellow = 93; Blue = 94; Magenta = 95
      Cyan = 96; White = 97 }
    $out = [Text.StringBuilder]::new()
    $objects = [Collections.Generic.List[object]]::new()
    $flush = {
      if ($objects.Count) { [void]$out.Append(($objects | Out-String -Width 160).Trim("`r", "`n")).Append("`n") }
      $objects.Clear()
    }
    foreach ($r in (__VpJobRecords $j)) {
      $line = $null
      $end = "`n"
      if ($r -is [string]) { $line = __VpUtf8 $r }
      elseif ($r -is [Management.Automation.ErrorRecord]) {
        # What a program wrote to stderr is not an error of PowerShell's.
        $line = if ("$($r.FullyQualifiedErrorId)" -like 'NativeCommandError*') { __VpUtf8 "$r" } else { "$e[31m$r$e[0m" }
      }
      elseif ($r -is [Management.Automation.WarningRecord]) { $line = "$e[33mWARNING: $($r.Message)$e[0m" }
      elseif ($r -is [Management.Automation.VerboseRecord]) { $line = "$e[36mVERBOSE: $($r.Message)$e[0m" }
      elseif ($r -is [Management.Automation.DebugRecord]) { $line = "$e[36mDEBUG: $($r.Message)$e[0m" }
      elseif ($r -is [Management.Automation.InformationRecord]) {
        $d = $r.MessageData
        $line = if ($null -ne $d.Message) { [string]$d.Message } else { [string]$d }
        $c = $sgr["$($d.ForegroundColor)"]
        if ($c) { $line = "$e[${c}m$line$e[0m" }
        if ($d.NoNewLine) { $end = '' }
      }
      else {
        # Without what PowerShell adds to what comes back from a job.
        if ($r.PSObject.Properties['RunspaceId']) {
          $r = $r | Select-Object -Property * -ExcludeProperty RunspaceId, PSComputerName, PSShowComputerName, PSSourceJobInstanceId
        }
        $objects.Add($r)
        continue
      }
      & $flush
      [void]$out.Append($line).Append($end)
    }
    & $flush
    $out.ToString() -replace "`r", ''
  }
  # What a job wrote so far (PowerShell keeps it until Receive-Job fetches it; -Keep leaves it
  # to the job), its last 16 KB reported with the nonce.
  function Global:__VpOut([int[]]$h) {
    $id = __VpId $h
    if ($null -eq $id) { return }
    $j = Get-Job -Id $id -ErrorAction Ignore
    if (-not $j) { return }
    $o = try { __VpJobText $j } catch { '' }
    if ($o.Length -gt 16384) { $o = $o.Substring($o.Length - 16384) }
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    [Console]::Write("$([char]27)]633;P;JobOutput=$n;$id;$(__VpEsc $o)$([char]7)")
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
  # Keys Termwire sends for a background job, each followed by its id: Ctrl+Alt+Shift+F8 for
  # what it wrote, Ctrl+Alt+Shift+F11 to stop it (and the signal).
  $Global:__VpStops = $false
  if ($Global:__VpKeys) {
    try {
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F8' -ErrorAction Stop -ScriptBlock { __VpBegin 'out' 8 }
      Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F11' -ErrorAction Stop -ScriptBlock { __VpBegin 'stop' 9 }
      $Global:__VpStops = $true
    } catch {}
  }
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
        __VpBegin 'put' 0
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
    $out = __VpFreshLine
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
    $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
    # The keys bound above (with the nonce): what Termwire sends goes with them.
    if ($Global:__VpStops -or $Global:__VpEditor) { $out += "$e]633;P;Keys=$n;ps$a" }
    if ($Global:__VpStops) { $out += __VpJobs }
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
  # No $BROWSER here (bash, zsh and fish only): `tw open URL` opens links.
  $env:TERMWIRE_LINK_KEY = $null; $env:TERMWIRE_BROWSER = $null
  # `tw run|send|key|capture|wait|events|ls|close|help|open …` (see the bash script): the request in a
  # private folder with the key, only the folder named to Termwire, which answers into it
  # (o.1, o.2, … to print, last x: the exit status, then a message). Text piped to `tw send`
  # is sent. The exit status is in $LASTEXITCODE.
  function Global:termwire-ctl {
    $piped = @($input)
    $global:LASTEXITCODE = 2
    if (-not $Global:__VpCk) { [Console]::Error.WriteLine('tw: this terminal cannot be controlled'); return }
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
          if ($x.Count -gt 1) { [Console]::Error.WriteLine(($x[1..($x.Count - 1)] -join "`n")) }
          $global:LASTEXITCODE = [int]$x[0]
          return
        } elseif ((Test-Path -LiteralPath (Join-Path $d 'q')) -and ++$tries -gt 50) {
          [Console]::Error.WriteLine('tw: Termwire did not answer'); $global:LASTEXITCODE = 1; return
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
