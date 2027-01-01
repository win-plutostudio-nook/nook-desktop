"""Local, streaming, 16 kHz speech recognition. One stream per physical source."""
import re
import uuid
import numpy as np
import sherpa_onnx as onnx

RATE = 16000
BLOCK = 1600


def unit(x):
    return x / max(np.linalg.norm(x), 1e-8)


class Speakers:
    def __init__(self, model):
        cfg = onnx.SpeakerEmbeddingExtractorConfig(model=str(model), num_threads=1)
        self.extract = onnx.SpeakerEmbeddingExtractor(cfg)
        self.groups = []
        self.turns = []

    def identify(self, samples, line):
        stream = self.extract.create_stream()
        stream.accept_waveform(RATE, samples)
        stream.input_finished()
        if len(samples) < RATE * .8 or not self.extract.is_ready(stream):
            return self.turns[-1][1] if self.turns else "s1"
        vec = unit(np.array(self.extract.compute(stream)))
        scores = [float(unit(g) @ vec) for g in self.groups]
        if not scores or max(scores) < .41:
            idx = len(scores)
            self.groups.append(vec.copy())
        else:
            idx = int(np.argmax(scores))
            self.groups[idx] += vec
        label = f"s{idx+1}"
        self.turns.append((line, label, vec))
        return label

    def refine(self):
        # Re-evaluate provisional labels with centroids from the entire meeting.
        if len(self.groups) < 2:
            return {}
        centers = np.stack([unit(g) for g in self.groups])
        result = {}
        for key, old, vector in self.turns:
            scores = centers @ vector
            idx = int(np.argmax(scores))
            if scores[idx] > scores[int(old[1:])-1] + .06:
                result[key] = f"s{idx+1}"
        return result


class Recognition:
    def __init__(self, root, online, send):
        self.model = onnx.OnlineRecognizer.from_transducer(
            tokens=str(root/'tokens.txt'), encoder=str(root/'encoder.int8.onnx'),
            decoder=str(root/'decoder.onnx'), joiner=str(root/'joiner.int8.onnx'),
            enable_endpoint_detection=True, rule1_min_trailing_silence=1.5,
            rule2_min_trailing_silence=1.1, rule3_min_utterance_length=12)
        self.voices = Speakers(root/'speaker.onnx')
        self.send = send
        self.online = online
        self.streams = [self.model.create_stream() for _ in range(2 if online else 1)]
        self.frames = [[] for _ in self.streams]
        self.partial = [''] * len(self.streams)
        self.at = [0] * len(self.streams)
        self.quiet = [0] * len(self.streams)
        self.duration = 0

    def push(self, channels):
        start = self.duration
        self.duration += len(channels[0])*1000//RATE
        for i, samples in enumerate(channels):
            # Do not advance the decoder through digital silence. End a turn
            # after a quiet tail, draining look-ahead before resetting the stream.
            silent = np.max(np.abs(samples)) < 0.0001
            if not self.frames[i]:
                if silent:
                    continue
                self.at[i] = start
            self.quiet[i] = self.quiet[i] + 1 if silent else 0
            self.frames[i].append(samples)
            self.streams[i].accept_waveform(RATE, samples)
            if self.quiet[i] >= 8:
                self.finish_turn(i)
            else:
                self.decode(i, False)

    def decode(self, i, flush):
        s = self.streams[i]
        while self.model.is_ready(s):
            self.model.decode_stream(s)
        text = self.model.get_result(s).strip()
        text = re.sub(r'(?<=[\u4e00-\u9fff]) +(?=[\u4e00-\u9fff，。？！])','',text)
        count = len(self.frames[i])
        # Prefer punctuation on long turns. A duration endpoint can land on
        # a subword, so give the decoder a bounded chance to complete it.
        endpoint = self.model.is_endpoint(s)
        if count >= 80 and text:
            if re.search(r"[，。！？；,.!?;]$", text):
                endpoint = True
            elif count >= 120 and re.search(r"[a-zA-Z0-9]$", text):
                endpoint = False
        if flush or endpoint or count >= 150:
            if text:
                key = str(uuid.uuid4())
                audio = np.concatenate(self.frames[i])
                # Trim leading silence for navigation, never use wall time during pauses.
                voiced = np.flatnonzero(np.abs(audio) > .016)
                offset = int(voiced[0]) if len(voiced) else 0
                who = "me" if self.online and i == 0 else self.voices.identify(audio[offset:], key)
                self.send("line", id=key, speaker=who, text=text,
                          at=self.at[i]+offset*1000//RATE)
            self.frames[i].clear()
            if not flush:
                self.model.reset(s)
            text = ""
        if self.partial[i] != text:
            self.partial[i] = text
            self.send("partial", text="\n".join(filter(bool,self.partial)))

    def finish_turn(self, i):
        s = self.streams[i]
        s.accept_waveform(RATE, np.zeros(RATE, dtype=np.float32))
        s.input_finished()
        self.decode(i, True)
        self.streams[i] = self.model.create_stream()
        self.quiet[i] = 0

    def flush(self):
        for i in range(len(self.streams)):
            if self.frames[i]:
                self.finish_turn(i)
