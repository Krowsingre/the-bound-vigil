# TBV's own updater, end to end, on a GitHub Windows machine: an older test
# build of this branch (A) updates itself to a newer one (B) through its real
# in-app updater, from a local test server, signed with a throwaway key.
# Expects a.exe, b.exe and b.exe.sig in $Dir (built by update-test.yml).
param([string]$Dir, [string]$VersionA, [string]$VersionB)
$ErrorActionPreference = "Stop"
Set-Location $Dir
$data = Join-Path $env:APPDATA "com.krowsingre.theboundvigil"
$startup = Join-Path $data "Logs\Startup.txt"
$install = Join-Path $data "Logs\Install.txt"
$failures = @()

function Summary([string]$line) { Write-Host $line; $line | Add-Content $env:GITHUB_STEP_SUMMARY }
function Check([string]$name, [bool]$ok, [string]$detail = "") {
  if ($ok) { Summary "- PASS $name $detail" } else { Summary "- **FAIL** $name $detail"; $script:failures += $name }
}
function Exe {
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\The Bound Vigil"
  $dir = (Get-ItemProperty $key).InstallLocation.Trim('"')
  Get-ChildItem $dir -Filter *.exe | Where-Object { $_.Name -notlike "uninstall*" } | Select-Object -First 1
}
function Stop-Tbv { Get-Process | Where-Object { $_.Path -like "*The Bound Vigil*" } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2 }
function Fresh-A {
  Stop-Tbv
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\The Bound Vigil"
  if (Test-Path $key) {
    $un = (Get-ItemProperty $key).UninstallString.Trim('"')
    Start-Process $un -ArgumentList "/S" -Wait
    Start-Sleep 3
  }
  Start-Process .\a.exe -ArgumentList "/S" -Wait
  foreach ($f in @($startup, $install, (Join-Path $data "update-attempt.json"))) { Remove-Item $f -ErrorAction SilentlyContinue }
  Check "A installed" ((Exe).VersionInfo.ProductVersion -eq $VersionA) "($((Exe).VersionInfo.ProductVersion))"
}
function Serve([string]$signature) {
  @{ version = $VersionB; notes = "test"; pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ");
     platforms = @{ "windows-x86_64" = @{ signature = $signature; url = "http://127.0.0.1:8765/b.exe" } } } |
    ConvertTo-Json -Depth 5 | Set-Content latest.json -Encoding utf8NoBOM
}
function Starts([string]$v) { if (Test-Path $startup) { @(Select-String -Path $startup -SimpleMatch "TBV $v started").Count } else { 0 } }
function Log-Has([string]$path, [string]$text) { (Test-Path $path) -and [bool](Select-String -Path $path -SimpleMatch $text -Quiet) }
function Wait-For([scriptblock]$done, [int]$seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) { if (& $done) { return $true }; Start-Sleep 2 }
  return $false
}
function Show-Logs([string]$title) {
  Write-Host "----- ${title}: Startup.txt"; if (Test-Path $startup) { Get-Content $startup }
  Write-Host "----- ${title}: Install.txt"; if (Test-Path $install) { Get-Content $install }
}

$server = Start-Process python -ArgumentList "-m", "http.server", "8765", "--bind", "127.0.0.1" -WorkingDirectory $Dir -PassThru -WindowStyle Hidden
Start-Sleep 3
$goodSig = (Get-Content b.exe.sig -Raw).Trim()

Summary "### In-app update test ($VersionA -> $VersionB)"

# 1. Bad signature: TBV keeps running and no installer starts.
Summary "**1. Update with a wrong signature**"
Fresh-A
Serve ((Get-Content a.exe.sig -Raw).Trim())
Start-Process (Exe).FullName | Out-Null
$sawFail = Wait-For { Log-Has $startup "signature check of $VersionB failed" } 90
Start-Sleep 10
Check "signature refused" $sawFail
Check "no installer started" (-not (Test-Path $install))
Check "TBV still running" (@(Get-Process | Where-Object { $_.Path -eq (Exe).FullName }).Count -ge 1)
Check "still on A" ((Exe).VersionInfo.ProductVersion -eq $VersionA)
Show-Logs "wrong signature"

# 2. The real update: A updates itself to B and opens as B.
Summary "**2. Update from $VersionA to $VersionB**"
Fresh-A
Serve $goodSig
Start-Process (Exe).FullName | Out-Null
$updated = Wait-For { (Starts $VersionB) -ge 1 } 180
Start-Sleep 5
Check "opened as B" $updated
Check ".exe is B" ((Exe).VersionInfo.ProductVersion -eq $VersionB) "($((Exe).VersionInfo.ProductVersion))"
Check "page saved first" (Log-Has $startup "the page saved")
Check "sync wound down first" ((Log-Has $startup "sync sent what was waiting") -or (Log-Has $startup "sync didn't finish within"))
Check "second ask turned away" (Log-Has $startup "TBV is already updating")
Check "installer waited for TBV" ((Log-Has $install "TBV closed") -or -not (Log-Has $install "still running"))
Check "installer checked the new .exe" (Log-Has $install "new .exe in place")
Check "update noted as done" (Log-Has $startup "updated from $VersionA to $VersionB")
Check "A opened once, B once" (((Starts $VersionA) -eq 1) -and ((Starts $VersionB) -eq 1)) "(A $(Starts $VersionA), B $(Starts $VersionB))"
Show-Logs "update"

# 3. Something holds the .exe open: the update fails safely, once.
Summary "**3. Update while TBV's .exe is held open**"
Fresh-A
Serve $goodSig
$hold = [System.IO.File]::Open((Exe).FullName, 'Open', 'Read', 'Read')
Start-Process (Exe).FullName | Out-Null
$failed = Wait-For { Log-Has $startup "didn't go in" } 240
# Long enough for a loop to show itself: each round took about 20 s on embre's PC.
Start-Sleep 90
Check "installer refused, nothing copied" (Log-Has $install "FAILED: the old .exe is still in use")
Check "no false success" (-not (Log-Has $install "new .exe in place"))
Check "still on A" ((Exe).VersionInfo.ProductVersion -eq $VersionA)
Check "TBV opened again and said it failed" $failed
Check "not tried again by itself" (Log-Has $startup "isn't tried by itself")
Check "no loop: A opened exactly twice" ((Starts $VersionA) -eq 2) "($(Starts $VersionA))"
Show-Logs "held open"

# 4. Try again by hand once the file is free.
Summary "**4. Try again by hand**"
$hold.Close()
Stop-Tbv
New-Item -ItemType File (Join-Path $data "update-test-retry") -Force | Out-Null
Start-Process (Exe).FullName | Out-Null
$retried = Wait-For { (Starts $VersionB) -ge 1 } 180
Start-Sleep 5
Check "Try again installed B" ($retried -and (Exe).VersionInfo.ProductVersion -eq $VersionB)
Check "update noted as done" (Log-Has $startup "updated from $VersionA to $VersionB")
Show-Logs "try again"

Stop-Tbv
Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $data "Logs") (Join-Path $Dir "logs") -Recurse -Force -ErrorAction SilentlyContinue
if ($failures.Count) { Write-Error "Failed: $($failures -join ', ')" }
