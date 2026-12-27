# Reproduces how the RELEASED installers behave when TBV is updated while it
# is still closing, or while its .exe is held open. Uses two published
# versions; changes nothing on GitHub.
param([string]$Old = "v0.251.70", [string]$New = "v0.251.71")
$ErrorActionPreference = "Stop"
$work = Join-Path $env:RUNNER_TEMP "tbv-repro"
New-Item -ItemType Directory -Force $work | Out-Null
Set-Location $work
gh release download $Old --repo Krowsingre/the-bound-vigil --pattern "*setup.exe" --output old-setup.exe --clobber
gh release download $New --repo Krowsingre/the-bound-vigil --pattern "*setup.exe" --output new-setup.exe --clobber
$logs = Join-Path $env:APPDATA "com.krowsingre.theboundvigil\Logs"

function Install-Old {
  Get-Process | Where-Object { $_.Path -like "*The Bound Vigil*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  $p = Start-Process .\old-setup.exe -ArgumentList "/S" -Wait -PassThru
  Write-Host "old install exit code $($p.ExitCode)"
}
function Exe {
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\The Bound Vigil"
  $dir = (Get-ItemProperty $key).InstallLocation.Trim('"')
  Get-ChildItem $dir -Filter *.exe | Where-Object { $_.Name -notlike "uninstall*" } | Select-Object -First 1
}
function Report([string]$name, $proc) {
  Start-Sleep 15
  $exe = Exe
  $running = Get-Process | Where-Object { $_.Path -eq $exe.FullName }
  Write-Host "== $name"
  Write-Host "installer exit code: $($proc.ExitCode)"
  Write-Host "exe version now: $($exe.VersionInfo.ProductVersion)  file time: $($exe.LastWriteTimeUtc.ToString('o'))"
  Write-Host "TBV running afterwards: $(@($running).Count) process(es)"
  if (Test-Path "$logs\Startup.txt") { Get-Content "$logs\Startup.txt" -Tail 6 | ForEach-Object { "  log: $_" } }
  "$name | exit $($proc.ExitCode) | version $($exe.VersionInfo.ProductVersion) | running $(@($running).Count)" | Add-Content $env:GITHUB_STEP_SUMMARY
}
function Run-Update {
  # The arguments Tauri's updater passes in quiet mode with restart.
  Start-Process .\new-setup.exe -ArgumentList "/S /UPDATE /R /ARGS" -PassThru
}

"### Released installers ($Old -> $New)" | Add-Content $env:GITHUB_STEP_SUMMARY

# 1. Clean update: TBV not running.
Install-Old
$p = Run-Update; $p.WaitForExit(); Report "1 clean, TBV closed" $p

# 2. As in the app: installer starts, then TBV ends straight after.
Install-Old
$exe = Exe
$tbv = Start-Process $exe.FullName -PassThru
Start-Sleep 25
$p = Run-Update
Stop-Process -Id $tbv.Id -Force
$p.WaitForExit(); Report "2 TBV ends as installer starts" $p

# 3. TBV still running (never ends): installer must close it itself.
Install-Old
$tbv = Start-Process (Exe).FullName -PassThru
Start-Sleep 25
$p = Run-Update; $p.WaitForExit(); Report "3 TBV left running" $p

# 4. TBV closed, but its .exe is held open by something else.
Install-Old
$hold = [System.IO.File]::Open((Exe).FullName, 'Open', 'Read', 'Read')
$p = Run-Update; $p.WaitForExit()
Report "4 exe held open" $p
$hold.Close()
Get-Process | Where-Object { $_.Path -like "*The Bound Vigil*" } | Stop-Process -Force -ErrorAction SilentlyContinue
