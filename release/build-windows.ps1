# Run at the repository root on a fresh CircleCI Windows VM.
$ErrorActionPreference = "Stop"
if ($env:CIRCLECI -ne 'true' -or $env:CIRCLE_BRANCH -ne 'main') { throw 'CircleCI main only' }
$tools = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("nook-" + [guid]::NewGuid()))
function Get-NookTool($url, $file, $sha) {
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sha) { throw "Checksum mismatch for $file" }
}
$node = 'node-v24.24.0-win-x64'
$zip = Join-Path $tools.FullName 'node.zip'
Get-NookTool "https://nodejs.org/dist/v24.24.0/$node.zip" $zip '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
Expand-Archive -LiteralPath $zip -DestinationPath $tools.FullName
$env:Path = "$($tools.FullName)\$node;$HOME\.cargo\bin;$env:Path"
if (-not (Get-Command rustup.exe -ErrorAction SilentlyContinue)) {
    $init = Join-Path $tools.FullName 'rustup-init.exe'
    Get-NookTool 'https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-pc-windows-msvc/rustup-init.exe' $init '0dc87b5146cae6cc2f7dd73ba0c44d5937cdbb50b3937d6a5bb3b9a8f303876b'
    & $init -y --profile minimal --no-modify-path --default-toolchain none
    if ($LASTEXITCODE -ne 0) { throw 'Failed to install rustup' }
}
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-msvc'
rustup.exe toolchain install $env:RUSTUP_TOOLCHAIN --profile minimal --no-self-update
if ($LASTEXITCODE -ne 0) { throw 'Rust installation failed' }
npm.cmd ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
npm.cmd test
if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
$speech = Join-Path $tools.FullName 'speech'
$pythonVersion = python.exe -c "import sys; print(11 <= sys.version_info.minor <= 13 and sys.version_info.major == 3)"
if ($pythonVersion -eq 'True') {
    python.exe -m venv $speech
} else {
    choco install python312 --no-progress -y
    if ($LASTEXITCODE -ne 0) { throw 'Python setup failed' }
    C:\Python312\python.exe -m venv $speech
}
if ($LASTEXITCODE -ne 0) { throw 'Python environment failed' }
$python = Join-Path $speech 'Scripts/python.exe'
& $python -m pip install --disable-pip-version-check -r speech/requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Speech dependencies failed' }
& $python -m unittest discover -s speech
if ($LASTEXITCODE -ne 0) { throw 'Speech tests failed' }
& $python speech/build.py x86_64-pc-windows-msvc
if ($LASTEXITCODE -ne 0) { throw 'Speech build failed' }
node.exe release/build.mjs
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed' }
