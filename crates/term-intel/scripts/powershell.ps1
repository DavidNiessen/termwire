# SPDX-License-Identifier: GPL-3.0-or-later
# Termwire shell integration for Windows PowerShell 5.1 and PowerShell 7 (opt-in).
# Emits OSC 633 A/B/C/D (prompt and command marks), E (command line, with the nonce from
# TERMWIRE_SHELL_INTEGRATION) and P (Cwd, Shell and, once, the aliases and functions the
# session knows). Safe to load twice.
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
  function Global:prompt {
    $ok = $global:?
    $code = $global:LASTEXITCODE
    $e = [char]27
    $a = [char]7
    $out = ''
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
    $out += "$e]633;A$a$e]633;P;Shell=powershell$a"
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      $out += "$e]633;P;Cwd=$(__VpEsc $loc.ProviderPath)$a"
    }
    $text = if ($Global:__VpPrompt) { (& $Global:__VpPrompt) -join '' } else { "PS $loc> " }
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
      $line = (& $Global:__VpReadLine) -join ''
      $Global:__VpExit = $global:LASTEXITCODE
      $n = $env:TERMWIRE_SHELL_INTEGRATION -replace '[^A-Za-z0-9]', ''
      [Console]::Write("$([char]27)]633;E;$(__VpEsc $line);$n$([char]7)$([char]27)]633;C$([char]7)")
      $line
    }
  }
}
