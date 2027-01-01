"""Pinned assets. Only deploy expected regular files after verifying both downloads."""
import hashlib
import os
import shutil
import ssl
import tarfile
import threading
import time
import urllib.request
from pathlib import Path
import certifi

VERSION = "X-ASR 480ms · 2026.06 + CAM++"
BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
PACKS = [
    ("asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2",
     133895136, "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74"),
    ("speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
     28281165, "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b")]
FILES = {"tokens.txt","decoder.onnx","encoder.int8.onnx","joiner.int8.onnx"}
TOTAL = sum(p[1] for p in PACKS)


class Models:
    def __init__(self, base, send):
        self.base, self.send = base, send
        self.root = base / "models-202606"
        self.stage = base / "model-download"
        self.pause = threading.Event()
        self.busy = False

    def ready(self):
        return all((self.root/name).is_file() for name in FILES | {"speaker.onnx"})

    def report(self, status=None):
        size = sum(p.stat().st_size for p in self.stage.glob("*.part") if p.exists())
        if self.ready() and not self.busy and status is None and not size:
            status = "ready"
            size = sum(p.stat().st_size for p in self.root.iterdir())
        self.send("model", version=VERSION, total=size if status=="ready" else TOTAL, bytes=size,
                  status=status or ("downloading" if self.busy else "paused" if size else "absent"))

    def action(self, op):
        if op == "pause":
            self.pause.set()
        elif self.busy:
            return
        elif op == "delete":
            for p in [self.root,self.stage]:
                if p.is_dir():
                    shutil.rmtree(p)
            self.report()
        elif op == "download":
            self.pause.clear()
            self.busy = True
            threading.Thread(target=self.download,daemon=True).start()

    def download(self):
        status = None
        try:
            self.stage.mkdir(exist_ok=True)
            self.report()
            tls = ssl.create_default_context(cafile=certifi.where())
            for i,(url,size,digest) in enumerate(PACKS):
                part = self.stage/f"{i}.part"
                n = part.stat().st_size if part.exists() else 0
                if n < size:
                    request = urllib.request.Request(BASE+url,headers={"Range": f"bytes={n}-"})
                    with urllib.request.urlopen(request,context=tls,timeout=30) as response:
                        last = 0
                        with part.open("ab" if response.status==206 else "wb") as f:
                            while chunk := response.read(131072):
                                if self.pause.is_set():
                                    return
                                f.write(chunk)
                                if f.tell() > size:
                                    raise ValueError()
                                if time.monotonic()-last>.2:
                                    last=time.monotonic()
                                    self.report()
                with part.open("rb") as f:
                    if hashlib.file_digest(f,"sha256").hexdigest()!=digest:
                        part.unlink()
                        raise ValueError()
            target = self.stage/"verified"
            target.mkdir(exist_ok=True)
            with tarfile.open(self.stage/"0.part","r|bz2") as tar:
                for member in tar:
                    if self.pause.is_set():
                        return
                    name = Path(member.name).name
                    if member.isfile() and name in FILES:
                        with (target/name).open("wb") as f:
                            shutil.copyfileobj(tar.extractfile(member),f)
            shutil.copyfile(self.stage/"1.part",target/"speaker.onnx")
            if not all((target/name).is_file() for name in FILES | {"speaker.onnx"}):
                raise ValueError()
            self.root.mkdir(exist_ok=True)
            for name in FILES | {"speaker.onnx"}:
                os.replace(target/name,self.root/name)
            shutil.rmtree(self.stage)
        except Exception:
            status = "error"
        finally:
            self.busy = False
            self.report(status)
