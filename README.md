# TH–1

Hand-tracked theremin with an oscilloscope display. Build 0.1.0.

The webcam tracks both hands with MediaPipe HandLandmarker. One hand sets pitch
by its horizontal position and the other sets volume by its height. Opening the
thumb and index finger of the pitch hand adds vibrato. A single Web Audio
oscillator makes the sound, and the display shows its waveform over a dimmed,
mirrored camera feed.

## First run

The page arrives in sequence, each piece blurring into focus (about 1.6 s; a plain fade with reduced motion): the top bar, the frame, the hands, the signal line (drawn on left to right, a warp riding its front), the directions line by line, play, then the dock. It opens on a still diagram: two mapped hands either side of an upright hairline frame, a slow
signal-coloured wave beneath them, with play below the frame and, under it, **video** and **music** buttons to load your own files. The directions for each hand sit
to either side (laid out as you see yourself: your right hand on the right; they follow the pitch-hand
setting). The video plays inside the frame from the start. On play the directions dissipate line by line, the diagram blurs away and the frame opens out to fill the window with the video (about 1 s), as if stepping into it; the live view takes over as soon as it is drawing. Stop returns to the first screen.

## Mapping

| input | source | output | curve |
|---|---|---|---|
| pitch | pitch-hand palm, horizontal (as seen in the mirrored view) | oscillator frequency, low note → high note | logarithmic: equal distance = equal interval; no quantization |
| volume | volume-hand palm, vertical | voice gain, bottom = silent, top = full | squared, so the low end is easier to control |
| vibrato depth | pitch-hand thumb tip ↔ index tip distance ÷ hand size (wrist ↔ middle knuckle) | LFO depth, 0 → vibrato max depth | linear; closed pinch (ratio ≤ 0.3) = none, open (≥ 1.0) = max |
| octave shift | volume-hand pinch: thumb + index tip = up, thumb + middle tip = down | low and high note move ±12 semitones together | one step per pinch; closes at ratio ≤ 0.25, must reopen past 0.45 before the next; 350 ms cooldown; stops at the c1–c7 fader limits |
| effect toggles | volume-hand pinch: thumb + ring tip = Retrocausal Echo on/off, thumb + pinky tip = Quantum Blur on/off | flips the effect; a toast confirms | same thresholds and cooldown as the octave shift; fires only when one fingertip is clearly nearest the thumb (next nearest ≥ 1.4× farther). Blur fades over about a second; echo starts with empty history |
| presence | both hands tracked | gate fades in; either hand lost = fades out (~150 ms) | — |

- "palm" means the average of the wrist and the index, middle and pinky knuckles
  (landmarks 0, 5, 9, 17). The fingertips are left out, so pinching does not
  move the pitch.
- The outer 10% of the frame on each edge is a dead zone, so the ends of the
  range can be reached without leaving the frame.
- Because the pinch is measured relative to hand size, moving toward or away
  from the camera does not change vibrato depth.
- The note ticks along the bottom of the display show where each semitone sits.
  Taller ticks mark each C.

## Controls

Five icons at the bottom centre each open one panel; only one is open at a time.
Esc or a click outside closes it.

- **theremin**: pitch hand, range, waveform, glide, lowpass, vibrato, output, plus play/stop, preset export/import and the skin
- **blur**: Quantum Blur on/off and strength
- **echo**: Retrocausal Echo
- **media**: two drop zones. Video (drop or click to load; switch video / webcam) and audio (drop or click to load; play / pause, volume)
- **info**: how to play, what the effects do, and what is and isn't quantum here

| control | what it does | default |
|---|---|---|
| image | what you play over: a video (default: `assets/redhook-fireworks.mp4`; drop a file on the video zone, or click it, for your own), or the webcam. Hands are always tracked from the camera | video |
| music | background music (drop an audio file on the audio zone, or click it); starts when loaded, loops, play / pause is its own (independent of the instrument), goes straight to the speakers rather than through the scope | off |
| music level | music volume | 60% |
| pitch hand | which of your hands plays pitch; the other plays volume | left |
| low note / high note | pitch at the left and right edges of the mapped area | c3 / c6 |
| waveform | oscillator shape: sine, triangle, sawtooth, square | sine |
| glide | time constant (`setTargetAtTime`) for pitch, volume and vibrato depth; higher = smoother and slower | 40 ms |
| lowpass cutoff | 12 dB/oct lowpass, Q 0.5, after the oscillator; mainly affects saw and square | 6.0 khz |
| vibrato rate | LFO frequency | 5.5 hz |
| vibrato max depth | depth reached at full pinch-open, in semitones (± around the pitch) | 1.00 st |
| output level | gain after the limiter | 70% |
| quantum blur | Quantum Blur on/off (also: pinch thumb + pinky) | off |
| blur strength | how far the sound can push the Quantum Blur; 0% = the clean image always | 100% |
| retrocausal echo | multi-tap frame delay whose taps come from a quantum OTOC tap map from a simulated circuit (`retrocausal-echo.js`, maps in `assets/`); runs before Quantum Blur, at 30 fps, up to 1280×720; also toggled by pinching thumb + ring | off |
| tap map | echo-real, echo-complex, or slapback (echo-real's first 5 depths + its own settings). The bundled maps come from a local exact simulation (the rc-vfx demo IRs), not a quantum measurement | echo-complex |
| negative taps | invert, negative, reverse, phase (phase needs echo-complex) | invert |
| master time / decay / echo mix / spatial width / drift / feedback / grain | the echo's timing, tail, wet/dry, site spread, displacement, loop gain and reverse-grain length | 2 s / 0.82 / 60% / 1 / 1 / 1.2 / 6 |
| drift from | hand spacing: the distance between your palms sets drift (together = 0, near the frame's edges = 1), and the drift fader shows it read-only; fader: set drift by hand | hand spacing |
| aluminum / black | colourway | aluminum |

**Export preset** downloads `th-1-preset.json` and **import preset** loads one.
Imported values are clamped to each control's range, and unknown keys are
ignored.

```json
{
  "instrument": "TH–1",
  "version": "0.1.0",
  "settings": {
    "skin": "aluminum", "lowNote": 48, "highNote": 84, "glide": 40,
    "vibRate": 5.5, "vibMax": 1, "lowpass": 6000, "output": 0.7,
    "qblur": 1, "pitchHand": "left", "waveform": "sine"
  }
}
```

Notes are stored as MIDI numbers (48 = c3), glide in ms, lowpass in Hz and vibMax in semitones.

## Quantum Blur

The image runs through a live, in-browser simulation of the Moth Quantum Blur method
(as described on its showcase page). The frame is a quantum state on a 512×256 grid, 17 qubits:
each pixel is a basis state labelled by Gray code, with amplitude √brightness. One rotation is
applied to every qubit, one GPU pass per qubit, and the picture is read back as |amplitude|².
Amplitudes are never normalised and the rotations are unitary, so total brightness is kept and
strength 0 is an exact round trip. Colour video runs once per channel; the camera is grayscale.

| sound | drives | |
|---|---|---|
| volume | strength | silence = clean image; strength 1 = a quarter turn (maximum spread) — TH–1's reading of "maximum rotation" |
| pitch | reach | low notes rotate only the low-order qubits (fine, local shimmer); high notes all of them (echoes across the frame) |
| vibrato | strength pulse | at the vibrato rate, scaled by its depth |
| waveform | gate | sine / tri = RX (soft, even spread); saw / square = RY (keeps edges, collapses toward a lattice of points at high strength) |

Needs WebGL2 with float render targets; without them the plain camera image shows.

## Signal chain

```
lfo ─▶ vibrato depth (gain, cents) ─▶ osc.detune
osc ─▶ lowpass ─▶ volume ─▶ gate ─▶ limiter ─▶ analyser ─▶ output level ─▶ speakers
```

The limiter is a `DynamicsCompressor` set to a −6 dB threshold, 20:1 ratio,
hard knee and 2 ms attack. The voice peaks at 0.5 before it reaches the limiter.

## Phase 2 hook

`window.TH1.audio` is set while the instrument is running and is `null` when it
is stopped. It exposes:

| member | meaning |
|---|---|
| `analyser` | `AnalyserNode` after the limiter, fftSize 2048; use `getFloatTimeDomainData` for scanlines |
| `pitch` | current oscillator frequency in Hz (smoothed, without vibrato) |
| `volume` | current output 0–1 (volume × presence gate) |
| `vibrato` | `{ rate, depth }`: LFO rate in Hz and depth in semitones |
| `ctx` | the `AudioContext` |

`window.TH1.settings` is the live settings object. The values are read from the
`AudioParam`s, so they follow the glide rather than jumping to the target. The
vibrato LFO is a sine, so a ripple effect can run its own sine at `vibrato.rate`
scaled by `vibrato.depth`.

## Run locally

The camera needs a secure context, so serve over `localhost` rather than opening
the file directly:

```
python3 -m http.server 8000   # → http://localhost:8000
```

## Deploy (Vercel)

This is a static site with no build step. From this folder:

```
vercel          # preview
vercel --prod   # production
```

Vercel serves over HTTPS, which the camera needs. MediaPipe (`@mediapipe/tasks-vision@1.0.0`)
and the hand model load from jsDelivr and Google Storage when you press play, so the
first play needs a network connection.

## Known limits

- **Latency.** Camera capture plus inference adds roughly 50–100 ms between a
  movement and the sound. The glide control adds its time constant on top. This
  instrument suits slow, legato playing, not fast articulation.
- **Lighting.** Tracking degrades in dim or strongly backlit rooms and against
  skin-toned backgrounds. Light should fall on your hands.
- **Tracking fps is capped by the camera.** Most built-in webcams deliver
  30 fps, and some drop to 15 fps in low light.
- **Handedness.** TH–1 passes MediaPipe the raw, unmirrored frame, and
  MediaPipe's label names your own hand there: "Left" is your left hand.
  If both hands get the same label, which happens with crossed or overlapping
  hands, the hand on the right of the screen is treated as your right hand. If
  pitch and volume are reversed on your setup, use the pitch hand switch.
- **Both hands are required.** Losing either hand closes the gate. This is
  deliberate: with one hand missing, pitch or volume has no defined value.
- **Vibrato depth in cents.** Vibrato modulates `osc.detune` (in cents) rather
  than `osc.frequency` (in Hz). It is still an audio-rate LFO, but the depth
  stays one musical interval as the pitch glides.
- **Browsers.** Tested in Chrome on macOS. Safari and Firefox support the APIs,
  but performance under the MediaPipe GPU delegate varies.
