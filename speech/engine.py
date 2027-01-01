"""Private JSON-line bridge. No key, meeting text prompt, or network audio path."""
import json
import os
import queue
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
import uuid
from pathlib import Path
import numpy as np
from models import Models
from recognize import RATE, BLOCK, Recognition

out_lock = threading.Lock()
mac = sys.platform == "darwin"


def emit(event, **fields):
    with out_lock:
        print(json.dumps(dict(event=event, **fields),ensure_ascii=True, allow_nan=False),flush=True)


def devices():
    import soundcard as sc
    sources = sc.all_microphones(include_loopback=not mac)
    inputs = [d for d in sources if not getattr(d,'isloopback',False)]
    outputs = [d for d in sources if getattr(d,'isloopback',False)]
    if inputs:
        default = sc.default_microphone()
        inputs.sort(key=lambda d:d.id!=default.id)
    if outputs:
        default = sc.default_speaker()
        outputs.sort(key=lambda d: not str(d.id).startswith(str(default.id)))
    return inputs,outputs


def pick(sources, name):
    if not name:
        return sources[0]
    return next(d for d in sources if d.name==name)


def meter(samples):
    return min(1.,float(np.sqrt(np.mean(samples**2)))*8)


def capture(dest, source, name, stop):
    # Each audio thread owns its device. Never wait for a model or translation on it.
    try:
        if mac and source:
            import select
            helper = Path(sys.executable).with_name("nook-system")
            proc = subprocess.Popen([str(helper)], stdout=subprocess.PIPE,stdin=subprocess.DEVNULL)
            try:
                while not stop.is_set():
                    # A pending permission dialog or silent device must not
                    # keep a capture process alive after the user leaves.
                    block = bytearray()
                    while len(block) < BLOCK*4:
                        if stop.is_set():
                            return
                        if not select.select([proc.stdout], [], [], .1)[0]:
                            continue
                        chunk = os.read(proc.stdout.fileno(), BLOCK*4-len(block))
                        if not chunk:
                            raise OSError()
                        block.extend(chunk)
                    dest.put(np.frombuffer(block,dtype='<f4'),timeout=1)
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        else:
            if sys.platform=="win32":
                import ctypes
                ctypes.windll.ole32.CoInitializeEx(None,0)
            device = pick(devices()[source],name)
            with device.recorder(samplerate=RATE,blocksize=BLOCK) as rec:
                while not stop.is_set():
                    block = rec.record(numframes=BLOCK)
                    dest.put(np.nan_to_num(block.mean(axis=1)),timeout=1)
    except Exception:
        if not stop.is_set():
            dest.put(None,timeout=2)


class Session:
    def __init__(self, opts, root, models):
        self.id = opts.get("id")
        self.preview = self.id is None
        self.finished = threading.Event()
        self.stop = threading.Event()
        self.pause = threading.Event()
        self.thread = threading.Thread(target=self.run,args=(opts,root,models),daemon=True)
        self.thread.start()

    def send(self,event,**data):
        emit(event,session=self.id,**data)

    def run(self,opts,root,models):
        online = opts.get('mode')=="online"
        recorder = None
        rec = None
        producers = []
        try:
            # Begin collecting samples while the models load, including on a cold launch.
            if self.id:
                loader = ThreadPoolExecutor(max_workers=1)
                ready = loader.submit(Recognition,models.root,online,self.send)
                loader.shutdown(wait=False)
            buffers = []
            for i,key in enumerate(['input','output'] if online else ['input']):
                dest = queue.Queue(maxsize=300)
                buffers.append(dest)
                producer=threading.Thread(target=capture,args=(dest,i,opts.get(key),self.stop),daemon=True)
                producers.append(producer)
                producer.start()
            first,paused=True,False
            while not self.stop.is_set():
                frames=[]
                for i,dest in enumerate(buffers):
                    deadline=time.monotonic()+(45 if first else 4)
                    while not self.stop.is_set():
                        try:
                            data=dest.get(timeout=.15)
                        except queue.Empty:
                            if time.monotonic()<deadline:
                                continue
                            data=None
                        if data is None:
                            self.send("deviceError",source=i)
                            return
                        frames.append(data)
                        break
                if len(frames)!=len(buffers):
                    break
                if first:
                    if self.id:
                        recorder=(root/(self.id+".pcm")).open("xb",buffering=0)
                        self.send("started")
                        rec = ready.result()
                    first=False
                if self.pause.is_set():
                    if not paused and rec:
                        rec.flush()
                        self.send("paused",value=True)
                    paused=True
                    continue
                if paused:
                    self.send("paused",value=False)
                    paused=False
                if rec:
                    self.write_block(recorder, rec, frames)
                self.send("meter",level=meter(frames[0]),outputLevel=meter(frames[1]) if online else 0,
                          duration=rec.duration if rec else 0)
                if max(q.qsize() for q in buffers)>=290:
                    raise BufferError()
        except Exception:
            self.send("failed")
        finally:
            self.stop.set()
            try:
                if recorder and rec:
                    # A slow decode may leave complete blocks queued when Stop
                    # arrives. Drain only captured, paired audio, never paused data.
                    if not self.pause.is_set() and not paused:
                        for _ in range(min(q.qsize() for q in buffers)):
                            frames = [q.get_nowait() for q in buffers]
                            if any(x is None for x in frames):
                                break
                            self.write_block(recorder, rec, frames)
                    rec.flush()
                    self.send("refine",changes=rec.voices.refine())
            except Exception:
                self.send("failed")
            if recorder:
                recorder.close()
            for producer in producers:
                producer.join(.5)
            self.finished.set()
            if self.id:
                self.send("ended",duration=rec.duration if rec else 0)

    @staticmethod
    def write_block(recorder, rec, frames):
        mix = np.clip(sum(frames), -1, 1)
        recorder.write((mix*32767).astype('<i2').tobytes())
        rec.push(frames)


def audio(root,options,active):
    days=options.get("days",7)
    remove=options.get("remove")
    ids=[]
    for path in root.glob("*.pcm"):
        try:
            if str(uuid.UUID(path.stem))!=path.stem:
                continue
        except ValueError:
            continue
        if path.stem!=active and (path.stem==remove or path.stem in options.get("purge",[]) or
            (days in (7,30,90) and time.time()-path.stat().st_mtime >= days*86400)):
            path.unlink()
        else:
            ids.append(path.stem)
    emit("audio",ids=ids)


def main(root):
    root.mkdir(exist_ok=True,parents=True,mode=0o700)
    models=Models(root,emit)
    current=None
    for line in sys.stdin:
        try:
            msg=json.loads(line)
            op=msg["op"]
            if current and (current.finished.is_set() or not current.thread.is_alive()):
                current=None
            if op=="status":
                models.report()
                audio(root,msg,current and current.id)
            elif op=="devices":
                inputs,outputs=devices()
                emit("devices",inputs=[d.name for d in inputs],outputs=[d.name for d in outputs],
                     system=bool(outputs) or (mac and int(os.uname().release.split('.')[0])>=22))
            elif op=="model" and not current:
                models.action(msg["action"])
            elif op in ("preview","start","cancelPreview"):
                if current:
                    if not current.preview:
                        continue
                    current.stop.set()
                    current.thread.join(2)
                    current=None
                if op=="cancelPreview":
                    continue
                if op=="start":
                    if str(uuid.UUID(msg["id"]))!=msg["id"] or not models.ready():
                        raise ValueError()
                else:
                    msg.pop("id",None)
                current=Session(msg,root,models)
            elif op=="stop" and current:
                current.stop.set()
            elif op=="pause" and current:
                if current.pause.is_set():
                    current.pause.clear()
                else:
                    current.pause.set()
        except Exception:
            emit("error",op=msg.get("op","") if 'msg' in locals() else "")
    if current:
        current.stop.set()
        current.thread.join(4)


if __name__=="__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    main(Path(sys.argv[1]))
