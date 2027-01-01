"""Build the native speech companion, without user-downloaded models."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

root=Path(__file__).resolve().parents[1]
target=sys.argv[1]
out=root/"src-tauri"/"binaries"
out.mkdir(exist_ok=True)
exe=".exe" if os.name=="nt" else ""
with tempfile.TemporaryDirectory() as work:
    args=[sys.executable,"-m","PyInstaller","--onefile","--clean","--noconfirm",
          "--collect-all","sherpa_onnx","--collect-all","soundcard","--collect-all","certifi",
          "--name","nook-speech","--distpath",work,"--workpath",work+"/cache",
          "--specpath",work,str(root/"speech"/"engine.py")]
    if sys.platform=="darwin":
        args[3:3]=["--target-architecture","arm64"]
    subprocess.run(args,check=True)
    binary=Path(work)/("nook-speech"+exe)
    test=subprocess.run([binary,work],input=b'{"op":"status"}\n',capture_output=True,timeout=60)
    if test.returncode or b'"absent"' not in test.stdout:
        raise RuntimeError(test.stderr)
    import shutil
    shutil.copy2(binary,out/f"nook-speech-{target}{exe}")
    if sys.platform=="darwin":
        subprocess.run(["swiftc","-O","-target","arm64-apple-macosx12.4",
                        str(root/"speech"/"SystemAudio.swift"),"-o",str(out/f"nook-system-{target}")],check=True)
