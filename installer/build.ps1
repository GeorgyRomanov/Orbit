param([string]$Package, [string]$Destination)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$manifest = Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw | ConvertFrom-Json
$version = $manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Use a stable three-number version for the Windows setup.' }
$release = Join-Path (Split-Path $project) "appsis-Desktop-v$version"
if (!$Package) { $Package = Join-Path $release "appsis-Desktop-v$version-Windows-x64.zip" }
if (!$Destination) { $Destination = Join-Path $release "appsis-Setup-$version-Windows-x64.exe" }
$packagePath = (Resolve-Path -LiteralPath $Package).Path
$destinationPath = [IO.Path]::GetFullPath($Destination)
New-Item -ItemType Directory -Force -Path (Split-Path $destinationPath) | Out-Null
$scratch = Join-Path $project "out/installer/$version"
New-Item -ItemType Directory -Force -Path $scratch | Out-Null
$framework = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$icon = Join-Path $project 'assets/icons/appsis.ico'
$windowsManifest = Join-Path $PSScriptRoot 'setup.manifest'
$engine = Join-Path $PSScriptRoot 'InstallEngine.cs'
$versionSource = Join-Path $scratch 'VersionInfo.cs'
$uninstaller = Join-Path $scratch 'appsis-uninstall.exe'
$built = Join-Path $scratch 'appsis-setup.exe'

@"
using System.Reflection;
[assembly: AssemblyTitle("appsis Setup")]
[assembly: AssemblyProduct("appsis")]
[assembly: AssemblyVersion("$version.0")]
[assembly: AssemblyFileVersion("$version.0")]
[assembly: AssemblyInformationalVersion("$version")]
"@ | Set-Content -LiteralPath $versionSource -Encoding UTF8

$common = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    "/win32icon:$icon", "/win32manifest:$windowsManifest",
    "/r:$(Join-Path $framework 'System.IO.Compression.dll')",
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:Microsoft.CSharp.dll')

& $compiler @common "/out:$uninstaller" $versionSource $engine (Join-Path $PSScriptRoot 'Uninstall.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }

$star = Join-Path $PSScriptRoot 'assets/mascot.png'
$font = Join-Path $PSScriptRoot 'assets/inter.ttf'
$semibold = Join-Path $PSScriptRoot 'assets/inter-semibold.ttf'
$license = Join-Path $project 'assets/fonts/LICENSE'
$resources = @("/resource:$packagePath,payload.zip", "/resource:$uninstaller,uninstaller.exe",
    "/resource:$star,mascot.png", "/resource:$font,inter.ttf", "/resource:$semibold,inter-semibold.ttf",
    "/resource:$license,Inter-LICENSE")
& $compiler @common @resources "/out:$built" $versionSource $engine (Join-Path $PSScriptRoot 'SetupWindow.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }

Copy-Item -LiteralPath $built -Destination $destinationPath
Get-Item -LiteralPath $destinationPath | Select-Object FullName, Length
