# Synthesizes the SFX bed from sfx.json cues. usage: python3 sfx.py sfx.json out.wav duration
import json, sys, wave, numpy as np
SR = 48000
rng = np.random.default_rng(7)
def env(n, a=.002, d=.2):
    t = np.arange(n) / SR; return np.minimum(1, t / a) * np.exp(-t / d)
def lp(x, k):  # one-pole lowpass, k in 0..1
    y = np.empty_like(x); s = 0.
    for i, v in enumerate(x): s += k * (v - s); y[i] = s
    return y
def noise(sec): return rng.standard_normal(int(SR * sec))
def sweep(f0, f1, sec):
    t = np.arange(int(SR * sec)) / SR; f = np.geomspace(f0, f1, len(t)); return np.sin(2 * np.pi * np.cumsum(f) / SR)
def S(name):
    if name == 'click': return noise(.02) * env(int(SR * .02), .0005, .004) * .6
    if name == 'pop': n = int(SR * .12); return sweep(900, 300, .12) * env(n, .001, .03) * .5
    if name == 'tick':
        out = np.zeros(int(SR * 2.4))
        for i in range(28):
            p = int(SR * (2.4 * (1 - (1 - i / 28) ** 1.6)));
            c = noise(.012) * env(int(SR * .012), .0003, .002) * .35; out[p:p + len(c)] += c[:len(out) - p]
        return out
    if name == 'whoosh':
        n = int(SR * .5); x = noise(.5); k = np.sin(np.linspace(0, np.pi, n)) ** 2
        return lp(x, .08) * k * 1.4 + lp(x, .3) * k * .15
    if name == 'riser':
        n = int(SR * 1.5); k = np.linspace(0, 1, n) ** 2.5
        return (lp(noise(1.5), .15) * .8 + sweep(200, 1600, 1.5) * .25) * k * .7
    if name in ('slam', 'boom'):
        sec = .6 if name == 'slam' else 1.4; n = int(SR * sec)
        body = sweep(140 if name == 'slam' else 90, 38, sec) * env(n, .001, .18 if name == 'slam' else .5)
        crack = lp(noise(sec), .35) * env(n, .0005, .03)
        return (body * 1.1 + crack * .8) * .9
    if name == 'sub': n = int(SR * 1.2); return sweep(60, 30, 1.2) * env(n, .01, .5) * .9
    if name == 'glitch':
        x = noise(.35); x = np.round(x * 3) / 3; g = (np.floor(np.arange(len(x)) / 900) % 3 > 0)
        return lp(x, .5) * g * .35
    if name == 'cash':
        t = np.arange(int(SR * .9)) / SR
        b = sum(np.sin(2 * np.pi * f * t) * a for f, a in ((1568, .5), (2093, .4), (3136, .2)))
        return (b * env(len(t), .001, .25) + noise(.9) * env(len(t), .0005, .02) * .3) * .45
    if name == 'ding':
        t = np.arange(int(SR * 1.2)) / SR
        return sum(np.sin(2 * np.pi * f * t) * a for f, a in ((1320, .5), (1980, .25), (2640, .12))) * env(len(t), .001, .35) * .4
    if name == 'shimmer':
        t = np.arange(int(SR * 1.6)) / SR; out = np.zeros(len(t))
        for i, f in enumerate((1760, 2217, 2637, 3520, 4435)):
            out += np.sin(2 * np.pi * f * t) * env(len(t), .3 + i * .05, .5) * .07
        return out
    if name == 'type':
        out = np.zeros(int(SR * .7))
        for i in range(14):
            p = int(SR * .05 * i); c = noise(.015) * env(int(SR * .015), .0003, .003) * .25; out[p:p + len(c)] += c
        return out
    if name == 'snip':
        return noise(.06) * env(int(SR * .06), .0005, .01) * .5 + sweep(3000, 1500, .06) * env(int(SR * .06), .0005, .01) * .2
    if name == 'kick': n = int(SR * .35); return sweep(120, 42, .35) * env(n, .001, .09) * .55
    if name == 'hat': n = int(SR * .05); return lp(noise(.05), .9) * env(n, .0005, .012) * .09
    raise ValueError(name)
cues, out, dur = json.load(open(sys.argv[1])), sys.argv[2], float(sys.argv[3])
mix = np.zeros((int(SR * (dur + 1)), 2))
for i, (name, t) in enumerate(cues):
    s = S(name); p = int(SR * t); pan = 0 if name in ('boom', 'slam', 'sub', 'riser', 'cash') else (i % 3 - 1) * .3
    end = min(len(mix), p + len(s)); seg = s[:end - p]
    mix[p:end, 0] += seg * (1 - pan); mix[p:end, 1] += seg * (1 + pan)
mix = mix[:int(SR * dur)]
mix = np.tanh(mix * 1.2)  # soft limiter
mix *= .89 / np.abs(mix).max()
assert np.isfinite(mix).all()
with wave.open(out, 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((mix * 32767).astype('<i2').tobytes())
