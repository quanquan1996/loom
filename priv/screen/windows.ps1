# The remote screen on a Windows PC, run by Loom.Nodes.Screen:
# windows.ps1 check|install. Beside it, for install: loom-win-screen.exe and
# virtual-display-driver.zip. Answers in lines of key=value.
param([string]$Do)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$exe = "$env:ProgramFiles\LoomWinScreen\loom-win-screen.exe"
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# This loom-node's config, of the profile it runs as.
$work = if ($env:LOOM_WORK) { $env:LOOM_WORK } else { "$HOME\.local\state\loom-node\work" }
$state = Split-Path $work
$config = Join-Path (Split-Path (Split-Path (Split-Path $state))) ".config\$(Split-Path $state -Leaf)\config.json"
$c = [IO.File]::ReadAllText($config) | ConvertFrom-Json
$allowed = @($c.forward_ports) -contains 5960

function Install-Driver {
  # The phone's desktop is on a display this makes. It is signed, but by a
  # publisher Windows asks about: its certificate is trusted for the length of
  # this only.
  $at = Join-Path $here 'driver'
  Remove-Item $at -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive "$here\virtual-display-driver.zip" $at
  $sig = Get-AuthenticodeSignature "$at\MttVDD.cat"
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike 'CN=SignPath Foundation,*') { throw "not signed as expected: $($sig.Status)" }
  $store = [Security.Cryptography.X509Certificates.X509Store]::new('TrustedPublisher', 'LocalMachine')
  $store.Open('ReadWrite')
  $had = $store.Certificates.Find('FindByThumbprint', $sig.SignerCertificate.Thumbprint, $false).Count
  try {
    if (!$had) { $store.Add($sig.SignerCertificate) }
    $said = pnputil /add-driver "$at\MttVDD.inf"
    if ($LASTEXITCODE) { throw "pnputil: $LASTEXITCODE $said" }
  } finally {
    if (!$had) { $store.Remove($sig.SignerCertificate) }
    $store.Close()
    Remove-Item $at -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($Do -eq 'check') {
  if (!$admin) { 'blocked=admin' }
  if ((Test-Path $exe) -and (Get-Service LoomWinScreen -ErrorAction SilentlyContinue)) {
    "hash=$((Get-FileHash $exe -Algorithm SHA256).Hash.ToLower())"
  }
  if ($allowed) { 'port=yes' }
}

if ($Do -eq 'install') {
  if (!$admin) { throw 'loom-node does not run as administrator' }
  $said = & "$here\loom-win-screen.exe" install 2>&1
  if ($LASTEXITCODE) { throw "loom-win-screen install: $said" }
  # Everything but the phone's desktop works without it.
  if (!(Test-Path "$env:windir\System32\DriverStore\FileRepository\mttvdd.inf_*")) {
    try { Install-Driver } catch { "driver=$($_.Exception.Message -replace '\s+', ' ')" }
  }
  Remove-Item "$here\loom-win-screen.exe", "$here\virtual-display-driver.zip" -Force -ErrorAction SilentlyContinue
  if (!$allowed) {
    $ports = @(5960) + @(if ($null -eq $c.forward_ports) { 5900 } else { $c.forward_ports })
    $c | Add-Member forward_ports $ports -Force
    [IO.File]::WriteAllText($config, ($c | ConvertTo-Json -Depth 20))
    'changed=yes'
  }
}
