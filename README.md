# Piano Transcriber

Record piano on an iPhone, turn it into notes on an editable piano roll, play it back against the recording, and export MIDI. Runs entirely on the phone and works offline once installed.

Open the site in Safari, then Share → **Add to Home Screen**. On first launch it downloads the two transcription models (about 70 MB) and keeps them on the phone.

## Transcription models
- **Transkun** (piano specific, most accurate) — Yujia Yan, MIT licence. https://github.com/Yujia-Yan/Transkun
- **Basic Pitch** (any instrument, fast) — Spotify, Apache 2.0 licence. https://github.com/spotify/basic-pitch-ts

Both run with ONNX Runtime Web (MIT) and TensorFlow.js (Apache 2.0). Recordings never leave the phone.
