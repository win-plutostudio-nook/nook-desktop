"""Run with python -m unittest discover -s speech in the packaging venv."""
import os
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import numpy as np
import engine


class SpeechTests(unittest.TestCase):
    def test_retention_only_removes_expired_inactive_pcm(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(engine, 'emit'):
            root = Path(tmp)
            active, expired, fresh = [root / (str(uuid.uuid4()) + ".pcm") for _ in range(3)]
            other = root / "other.pcm"
            for path in [active, expired, fresh, other]:
                path.touch()
                if path != fresh:
                    when = time.time() - 8 * 86400
                    os.utime(path, (when, when))
            engine.audio(root, {"days": 0}, None)
            self.assertTrue(expired.exists())
            engine.audio(root, {"days": 7}, active.stem)
            self.assertFalse(expired.exists())
            self.assertTrue(active.exists() and fresh.exists() and other.exists())
            engine.audio(root, {"remove": active.stem}, None)
            self.assertFalse(active.exists())
            self.assertTrue(fresh.exists() and other.exists())

    def test_stop_drains_final_words_before_completion(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            key = str(uuid.uuid4())
            events = []
            def emit(name, **fields):
                events.append((name, fields))
            def fake(dest, source, name, stop):
                while not stop.wait(.01):
                    dest.put(np.ones(engine.BLOCK, dtype=np.float32)*.1)
            class Recognizer:
                def __init__(self, root, online, send):
                    self.duration = 0
                    self.send = send
                    self.voices = self
                def push(self, frames):
                    self.duration += 100
                def flush(self):
                    self.send("line",text="final")
                def refine(self):
                    return {}
            def wait(event,count=1):
                deadline=time.monotonic()+3
                while sum(k==event for k,_ in events)<count:
                    self.assertLess(time.monotonic(),deadline)
                    time.sleep(.01)
            with patch.object(engine,"emit",emit), patch.object(engine,"capture",fake), patch.object(engine,"Recognition",Recognizer):
                s=engine.Session(dict(id=key,mode="online"),root,engine.Models(root,emit))
                try:
                    wait("meter",3)
                    s.pause.set()
                    wait("paused")
                    size=(root/(key+".pcm")).stat().st_size
                    time.sleep(.08)
                    self.assertEqual(size,(root/(key+".pcm")).stat().st_size)
                    s.pause.clear()
                    wait("paused",2)
                    wait("meter",6)
                finally:
                    s.stop.set()
                    s.thread.join(5)
                self.assertTrue(s.finished.is_set())
                self.assertEqual([k for k,_ in events[-3:]],["line","refine","ended"])
                self.assertEqual((root/(key+".pcm")).stat().st_size,events[-1][1]["duration"]*32)

    def test_stop_during_slow_decode_keeps_queued_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            key = str(uuid.uuid4())
            started = engine.threading.Event()
            release = engine.threading.Event()

            def fake(dest, source, name, stop):
                for _ in range(6):
                    dest.put(np.ones(engine.BLOCK, dtype=np.float32) * .1)

            class Slow:
                def __init__(self, root, online, send):
                    self.duration = 0
                    self.voices = self

                def push(self, frames):
                    started.set()
                    release.wait(3)
                    self.duration += 100

                def flush(self):
                    pass

                def refine(self):
                    return {}

            with patch.object(engine, "emit") as emit, patch.object(engine, "capture", fake), patch.object(engine, "Recognition", Slow):
                s = engine.Session(dict(id=key, mode="room"), root, engine.Models(root, emit))
                self.assertTrue(started.wait(3))
                s.stop.set()
                release.set()
                s.thread.join(5)
                self.assertEqual((root / (key + ".pcm")).stat().st_size, 600 * 32)
                emit.assert_called_with("ended", session=key, duration=600)

    def test_duration_cut_waits_for_a_word_or_punctuation_but_flush_never_waits(self):
        from unittest.mock import Mock
        rec = engine.Recognition.__new__(engine.Recognition)
        rec.online = True
        rec.streams = [object()]
        rec.frames = [[np.ones(engine.BLOCK)] * 120]
        rec.at = [0]
        rec.partial = [""]
        rec.model = Mock()
        rec.model.is_ready.return_value = False
        rec.model.is_endpoint.return_value = True
        rec.model.get_result.return_value = "changes freq"
        events = []
        rec.send = lambda name, **fields: events.append((name, fields["text"]))
        rec.decode(0, False)
        self.assertEqual(events, [("partial", "changes freq")])
        rec.model.get_result.return_value = "changes frequently."
        rec.decode(0, False)
        self.assertIn(("line", "changes frequently."), events)
        self.assertFalse(rec.frames[0])
        rec.frames[0] = [np.ones(engine.BLOCK)] * 120
        rec.model.get_result.return_value = "last word"
        rec.decode(0, True)
        self.assertIn(("line", "last word"), events)
