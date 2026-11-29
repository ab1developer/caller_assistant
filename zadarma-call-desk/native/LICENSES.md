# Bundled local components

This private local build includes a portable Python runtime and third-party packages. Their individual license texts are retained in the runtime and each package's `.dist-info` directory.

- Python 3.12.10: PSF license. https://www.python.org/downloads/release/python-31210/
- PJSIP 2.15.1 / PJSUA2, packaged as `pjsua2-python==2.15.1.post1`: GPL-2.0-or-later. Upstream source: https://github.com/pjsip/pjproject/tree/2.15.1 . Wheel build/source links are in `runtime/Lib/site-packages/pjsua2_python-2.15.1.post1.dist-info/METADATA`.
- faster-whisper: MIT. https://github.com/SYSTRAN/faster-whisper
- CTranslate2: MIT. https://github.com/OpenNMT/CTranslate2
- Whisper base model: MIT. https://huggingface.co/Systran/faster-whisper-base
- Piper engine 1.8.0: GPL-3.0-or-later. https://github.com/OHF-Voice/piper1-gpl/tree/v1.8.0
- Bundled Piper Joe medium and Russian Denis medium: current model cards describe CC0 datasets and the CC0 rdh base. LJSpeech medium is listed with public-domain data. Each bundled voice retains its own `<voice-id>.MODEL_CARD`; consult that exact copy. Voice catalog: https://huggingface.co/rhasspy/piper-voices . Lessac is excluded from the new installer.
- Whisper small multilingual model: MIT. https://huggingface.co/Systran/faster-whisper-small
- NumPy, ONNX Runtime, PyAV and dependencies retain their own licenses in the runtime's package metadata.

`requirements-lock.txt` records the versions included in this build. Ollama and the user's installed language models are separate installations; this installer does not redistribute those models. Review model-specific licenses before redistributing a modified build.
