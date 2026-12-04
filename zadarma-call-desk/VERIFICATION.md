# Call Desk verification

## Windows 1.5.2

Verified on Windows on 2026-12-04.

- All **44 automated tests** passed. The tests cover the explicit voicemail field, the review controls, common Russian voicemail instructions, required call confirmation, and separation of a callback number from the destination. A simulated call verified that only the approved text was passed to the call transport and saved in the encrypted archive.
- The packaged app and installed Ollama model produced a revised review with the exact voicemail and original number in a separate test profile. The check stopped at call review. The Windows computer-use helper was unavailable for visual inspection.

## Windows 1.5.1

Verified on Windows on 2026-12-04.

- All **43 automated tests** passed. Regression coverage includes the mailbox greeting with post-recording keypad instructions, the recording option in the callback menu, a stale tone and repeated prompts, and blocking verbatim playback of a private controller update. The desktop integration checks that **Send** and **Speak exact words** use separate call controls.
- Local Piper-to-Whisper synthesis and recognition replay identified the recording invitation and option 7 from synthetic mail-system prompts. The native SIP/SRTP loopback test verified speech, keypad tone delivery, and hangup.
- The native visual check was blocked because the Windows computer-use helper was unavailable. Public-carrier recording was outside these checks.

## Windows 1.5.0

Verified on Windows on 2026-12-04.

- All **40 automated tests** passed. The tests cover migrating the shared prompt, keeping planning and live preferences separate, saving and selecting templates, resetting a preference, and previewing a plan without saving settings or creating a callable plan. Existing calling, voicemail and archive checks also passed.
- The packaged app used local Ollama to preview a plan in a dedicated QA profile. The package saved distinct prompt preferences and request templates and passed voice preview and Windows-encrypted archive checks. No public number was dialed.
- The desktop controls passed the DOM integration test. The native visual walkthrough was blocked because the Windows computer-use helper was unavailable.

## Windows 1.4.1

Verified on Windows on 2026-12-04.

- All **38 automated tests** passed. Regression coverage includes preserving a supplied voicemail verbatim, rejecting a destination mismatch, and invalidating the previous call card on a new planning turn.
- The unpacked Windows app and installed Ollama model produced the exact voicemail from an explicit request. A follow-up revocation removed it from the next review. The check used a separate test profile and stopped at call review.

## Windows 1.4.0

Verified on Windows on 2026-12-03.

- All **37 automated tests** passed. The suite covers prompt authorization and revocation for voicemail, playback after a recording cue, offered keypad and spoken options, language switching before a response, and deleting prompts and call records. Deletion checks include removal of encrypted archive files and retention of request IDs.
- The installed local Ollama model produced a reviewed voicemail draft and chose the menu option that matched the call goal in a scripted dialogue. The scripted call used a simulated worker.
- Native Windows checks passed Russian detection and synthesis, single-tone detection on synthetic samples, SIP/SRTP loopback speech and keypad delivery, and hangup. The fake-carrier gateway check used simulated TLS.
- The unpacked Windows app opened with a dedicated QA profile and passed voice preview, encrypted archive and settings smoke checks, including persisting language detection and deleting a synthetic recording. The Windows session was locked during the visual walkthrough. The desktop flows were exercised in the isolated DOM integration test. Public-carrier calls remain unverified.

## Windows 1.3.0

Verified on Windows on 2026-11-29.

- All **32 automated tests** passed. They cover configurable SIP identity and endpoint, encrypted profile migration, password isolation after a provider change, and persisting SIP settings through the desktop interface.
- The native worker registered with a local fake carrier over real, certificate-verified TLS on a custom port. The test used separate TLS and SIP hostnames and a separate Digest login. It verified the preferred caller ID header, mandatory SRTP negotiation, dialog routing, synthesized audio recording, and confirmed hangup.
- The separate native SIP/SRTP loopback media test passed synthesis, encrypted transmission, recognition, and hangup.
- The packaged executable passed SIP settings, DPAPI encryption, credential redaction, local Ollama discovery, MCP, archive playback, and voice preview checks in the synthetic QA profile. The renamed window and the SIP settings panel were visually inspected.
- `release/Call Desk Setup 1.3.0.exe` and `release/win-unpacked/Call Desk.exe` were built. The installer retains the previous upgrade GUID. Installation and calls through a public SIP provider were outside these checks.

## Local edition 1.2.1 verification (previous release)

Verified on Windows on 2026-11-29. All 30 tests passed. The UI integration test verified the English label for Russian, a Russian voice preview, and an archived Russian transcript displayed with English controls. The packaged app served UI resources without Cyrillic labels and passed the archive, audio, voice preview, and custom prompt smoke check in a separate QA profile.

The 1.2.1 Windows window opened successfully. The window closed before the visual checks of Settings and Call history could finish. Those flows passed the automated checks above.

## Local edition 1.2 verification (previous release)

Verified on Windows on 2026-11-28, using this computer's existing Ollama installation. No public telephone call was placed.

- All **30 automated tests** passed (`npm test`). The suite covers the earlier call safety/recovery and SIP gateway behavior plus encrypted archives, incomplete-frame recovery, audio authentication, language/voice/speaker validation, prompt persistence, a real local Russian voice preview, authenticated archive APIs and UI flows.
- The UI integration test runs the actual interface scripts against the actual local HTTP service in an isolated DOM. It selects Russian/Denis, saves and reloads a custom prompt and archive preferences, opens a transcript, renders recipient text safely and loads authenticated WAV audio. This is functional DOM testing, not a visual inspection of the Windows window.
- Encrypted transcripts and audio survived reopening the store. Tests confirmed that transcript text is absent from encrypted files, complete frames survive an interrupted last write, and modified audio fails authentication.
- The native fake-carrier test passed Digest registration, ringing/answer, mandatory SRTP negotiation, in-dialog ACK/re-INVITE/BYE routing, hangup and recording. The worker emitted 89,600 PCM bytes including nonzero synthesized speech.
- The native PJSIP media test passed a real SIP/SRTP loopback call, synthesized speech transmission, local Whisper recognition and hangup.
- The pinned voice catalog contains **82 voices in 34 languages**. Joe, LJSpeech and Russian Denis were downloaded with their model cards and integrity checks and bundled. Other voices install on demand. Individual model cards remain the reference for voice-specific terms; the entire catalog has not been auditioned.
- A real Russian Piper/Whisper small round trip passed in both the source and **packaged** runtime. The packaged test recognized the general test sentence in approximately 1.8 seconds after initialization. This is not telephone turn latency or a guarantee of exact transcription: an earlier Russian appointment/date sentence was misrecognized.
- The **packaged Windows executable**, using a separate synthetic QA profile, passed Windows DPAPI settings encryption, API credential redaction, Ollama discovery, bundled speech-file checks and MCP initialization/listing/status. All seven MCP tools were present, including archive listing and reading.
- The packaged app read a synthetic transcript and two-second test-tone recording created by a different Electron process using Windows encryption. It returned a valid WAV, previewed Russian Denis locally, listed the full catalog and saved the selected language/voice and enabled custom system prompt. The QA recording is a tone, not a real conversation recording.
- Built the 1.2.0 Windows installer and unpacked executable, including portable Python, Whisper base/small and three starter voices. Builds are unsigned.

Earlier 1.1 checks established local Ollama planning and owner delegation, English speech round trips, and certificate-verified connectivity to the previous SIP endpoint. The tested SIP package remains `pjsua2-python==2.15.1.post1`.

## Limits and remaining checks

Native-window visual inspection of the new controls could not be completed because the computer-use app approval timed out. The isolated DOM checks and packaged API/native checks above passed; they do not establish the visual layout at every window size.

Real SIP credentials, account balance, enabled SRTP, caller ID and destination permissions, NAT behavior and two-way carrier audio require verification on the selected provider. No public destination was dialed.

Recognition is imperfect and playback/recognition take turns. Recipient speech during AI playback is ignored to prevent echo feedback; natural full-duplex interruption handling is not implemented. Old conversations without saved archives cannot be reconstructed.

## Repeat checks

```powershell
npm test
native/runtime/python.exe native/engine.py --speech-test
native/runtime/python.exe native/engine.py --speech-test --language ru
native/runtime/python.exe test/native_media.py
node test/native_gateway.mjs
```

With the packaged app separately running in a dedicated QA profile:

```powershell
node scripts/qa-desktop.mjs "release/win-unpacked/Call Desk.exe" ".data/qa-generic130"
node scripts/qa-features.mjs ".data/qa-generic130"
```

The first script saves dummy credentials and resets settings. The second expects an archive seeded by `scripts/seed-qa-archive.cjs` and writes Russian/custom-prompt settings. Never point these scripts at a personal production profile. Seed and launch Electron with `ELECTRON_RUN_AS_NODE` unset and Windows encryption available.
