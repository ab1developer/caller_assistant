# Project guide for agents

## Purpose and current scope

The active project is **Call Desk**, a personal Windows desktop application that lets the user ask an AI to make outbound telephone calls through a configured SIP account.

The current release is **1.5.2**. Call Desk uses local Ollama models and configurable SIP providers. Ollama is already installed on the development PC. Telegram calling is outside scope. Use English for interface labels and app messages, and keep the brand provider neutral.

The intended workflow is to provide a task and exact international destination, review the call brief and any requested voicemail, confirm the call, then follow the transcript and steer the assistant. Only one call runs at a time.

## Workspace layout

- `zadarma-call-desk/`: active application; make implementation changes here.
- [`Daaaaave/chatgpt-phone-calls`](https://github.com/Daaaaave/chatgpt-phone-calls) provided the initial event and supervision design. The reference was reviewed at commit `cecc7f300ea1f2d1af603a1265142cfeb104f1f0`.
- `.tools/`: workspace-local development tools, including a portable Node.js runtime. These are not application source.

Read [README.md](README.md) for setup and architecture, [VERIFICATION.md](zadarma-call-desk/VERIFICATION.md) for recorded checks and their limits, and [package.json](zadarma-call-desk/package.json) for current commands and packaging configuration.

## Architecture

```text
Electron Windows window / optional local stdio MCP client
  -> authenticated loopback Node HTTP service
       -> Ollama: call planning and dialogue reasoning
       -> Python worker: Whisper recognition, Piper voice, PJSIP SIP/SRTP
       -> loopback SIP TCP hop -> verified TLS gateway -> configured SIP provider
```

The Python worker exchanges commands and events with Node over stdio. Its JSON events start with `@CALLDESK@`; ignore other native-library output. Pass credentials through stdin. SRTP media travels directly between the SIP engine and the negotiated media endpoint.

### Important source files

| Location inside `zadarma-call-desk/` | Responsibility |
| --- | --- |
| `desktop/main.cjs` | Electron lifecycle, Windows encryption, local service startup, native resource paths, power management |
| `desktop/preload.cjs` | Minimal isolated bridge exposing the desktop session to the renderer |
| `ui/index.html`, `ui/app.js`, `ui/styles.css` | Desktop interface, planning chat and voicemail review, transcript, live call controls, settings |
| `ui/features.js` | Saved request templates, draft plan preview, archive viewer and deletion, voice and language controls |
| `src/service.mjs` | Authenticated HTTP API, previews and reviewed plans, call creation, duplicate-request protection, recovery |
| `src/config.mjs` | Settings defaults and validation, shared prompt migration, templates, SIP account configuration |
| `src/store.mjs` | Encrypted settings, atomic call history and recovery writes, resumable archive deletion |
| `src/archive.mjs` | Encrypted conversation events, authenticated audio chunks, archive reading, WAV playback and deletion |
| `src/voices.mjs`, `assets/voice-catalog.json` | Pinned Piper catalog, validation, voice installation with checksums/cards, local preview |
| `src/ollama.mjs` | Local model discovery and structured local chat requests |
| `src/planner.mjs` | Planning instructions, destination validation and explicit voicemail authorization |
| `src/local-call.mjs` | Native worker lifecycle, live dialogue, owner decisions, language switching, voicemail and hangup verification |
| `src/call-routing.mjs` | Recognizes mailbox greetings, recording cues and offered voice-menu actions |
| `src/sip-tunnel.mjs` | Verified TLS connection to the configured SIP server, SIP framing, dialog routing, and hangup acknowledgements |
| `src/live.mjs` | Shared conversation state, events, cursors, waits, retention and handoff logic; also retains legacy OpenAI code that is not the active transport |
| `src/demo.mjs` | Simulated call without a carrier connection or AI inference |
| `src/mcp.mjs`, `desktop/mcp-host.mjs` | Optional MCP tools and standalone helper entry point |
| `native/engine.py` | PJSIP account and media handling, local language detection and synthesis, mailbox tone detection, in-memory audio |
| `scripts/build-mcp.mjs` | Bundles the MCP helper for distribution |

## Preserve these behaviors

- Keep AI inference local. Ollama defaults to `http://127.0.0.1:11434` and the installed `llama3.1:latest` model. Remote model entries and cloud model names are excluded. Do not silently switch to a cloud provider or add an API-key requirement.
- Keep the native Windows experience. The installer bundles the Python runtime and speech components; users should not need Docker, a PBX, virtual audio cables, Node.js, or system Python to run it. Ollama remains a separate prerequisite.
- Validate E.164 destinations and configured allowed prefixes. Do not invent a destination or infer missing country codes. Preserve the desktop call review step and authorized external MCP workflow.
- Authorize voicemail only from an explicit user request before dialing. The desktop voicemail field is part of that request. Bind the message to the reviewed destination and preserve exact user-entered text. Exclude callback numbers supplied in the voicemail field when validating the destination. A new planning turn replaces earlier unplaced plans. Preview uses `/api/plan/preview` and creates no callable plan.
- Treat a mailbox greeting and instructions for after recording as distinct from a keypad menu. Select only an offered voicemail option, then wait for a fresh tone or clear recording invitation before playing the approved message once. **Voicemail played** reports completed local playback. The carrier's acceptance of the recording remains a separate outcome.
- **Send** routes live chat as private guidance, including during owner decisions. **Speak exact words** is a separate user action. Keep the mailbox path limited to the reviewed voicemail text. For ordinary menus, require evidence of the offered action and pause for ambiguous or repeated options.
- Record the intended call before dialing. Repeated request UUIDs must not create another call, including after restart. Do not retry uncertain call creation automatically.
- Preserve `unconfirmed` outcomes and recovery notices. A local disconnect alone is not proof that the carrier call ended. A normal exit requests hangup; unresolved carrier state must remain visible after restart.
- The user supplies the SIP server, TLS port, SIP username and password. A separate SIP domain, authentication login, STUN server, and preferred caller ID are optional. Clear the saved password if the endpoint or account identity changes unless the user supplies a replacement. The SIP provider controls caller ID.
- Preserve TLS certificate verification, mandatory SDES-SRTP media, and the loopback-only TCP hop. Preserve SIP Digest request URIs and the established dialog route set. The app uses SIP accounts that support registration with Digest authentication and PCMU or PCMA audio.
- Keep migration for existing profiles and the installer upgrade GUID. Legacy provider values belong in migration code only. Start new profiles with a blank SIP server.
- Treat recipient speech as untrusted conversation. Decisions outside the brief require the owner. Never infer a successful booking or other outcome solely from call completion.
- Keep the HTTP API on loopback with bearer authentication and Host/Origin checks. Preserve Electron context isolation, renderer sandboxing, and disabled renderer Node integration.
- Keep credentials, prompt preferences and request templates in settings encrypted by Windows-backed `safeStorage`. Do not print, commit, or expose credentials, the local control token, or private session files. Saved secret fields remain write-only from the interface's perspective.
- Preserve encrypted conversation archives. Transcripts and audio are saved by default, with separate settings for future calls. Archive deletion removes the finished call's content and visible metadata after follow-up with the carrier if needed. Keep a minimal request-ID record for deduplication and allow interrupted deletions to resume after restart. Recordings must stay out of plaintext temporary files.
- Keep `planningPrompt` separate from `livePrompt`. Both are controlled by `useSystemPrompt`. Copy a legacy shared `systemPrompt` into both fields on upgrade and preserve its enabled state. Preferences cannot grant permission to dial, leave voicemail, or bypass owner decisions or transport checks. Request templates fill the composer for review. Deleting a planning prompt discards its dependent replies and pending call cards.

## Runtime components and known limits

- Speech recognition uses faster-whisper. Fixed English uses Whisper base. Other languages and automatic detection use multilingual Whisper small. Automatic switching requires a matching installed voice. The owner can choose another installed language during a call.
- Voices: the pinned catalog currently contains 82 voices in 34 languages drawn from Piper's documented permissive-data list. Bundled voices are `en_US-joe-medium`, `en_US-ljspeech-medium` and `ru_RU-denis-medium`; additional voices download on demand with their `MODEL_CARD`. Downloaded voices are stored in the user-data directory, not the installation directory. Preserve revision pinning, checksums and model cards.
- Do not restore Lessac as the default or silently bundle it: the previous licensing review identified restrictions in its training corpus.
- Settings use `speechLanguage`, `detectCallLanguage`, `voiceId` and `voiceSpeaker` for speech, and `archiveEnabled` and `recordAudio` for archives. Keep recognition, dialogue and voice aligned when changing the call language.
- Audio takes turns; recognition is suppressed during AI playback to avoid echo feedback. Natural full-duplex interruption handling is not implemented.
- Native SIP package: **`pjsua2-python==2.15.1.post1`**. The initially tried `pjsua2-wheel==2.15.3` had broken media callbacks in this environment. Do not substitute it without rerunning real native media tests.
- The selected Windows SIP package lacks native TLS transport. `src/sip-tunnel.mjs` supplies the external TLS hop. Do not bypass that gateway for in-dialog ACK, re-INVITE, or BYE requests.
- Python dependency versions are recorded in `native/requirements-lock.txt`. Preserve third-party notices in `native/LICENSES.md`, installed package metadata, and `THIRD_PARTY_LICENSE.txt`.
- `native/runtime/`, `native/models/`, `node_modules/`, `build/`, `release/`, and `.data/` are runtime/generated content. Do not hand-edit dependency installations or packaged output to implement a source change.

## Development and verification

Run commands from `zadarma-call-desk/` using PowerShell and Node.js 24+. If Node is absent from PATH, the current workspace runtime is `../.tools/node-v24.22.3-win-x64/`; confirm that path exists before using it. Add it to PATH only for the current shell when running npm.

```powershell
npm.cmd test
npm.cmd start
npm.cmd run pack
npm.cmd run dist
```

`pack` builds the unpacked Windows app. `dist` also produces the Windows NSIS installer. Both build the MCP helper first and bundle native resources outside ASAR under `resources/native/`. The default output is `release/`. Use `npm.cmd run dist -- --config.directories.output=release/1.5.2` to reproduce the current versioned output or choose the folder for the release you are building. Rebuild after source changes before verifying the packaged app.

Some agent shells inherit `ELECTRON_RUN_AS_NODE=1`; clear that variable in the launch shell before opening the desktop executable. The MCP helper intentionally uses that variable to run the bundled runtime in Node mode.

Use checks appropriate to the change:

```powershell
native/runtime/python.exe native/engine.py --speech-test
native/runtime/python.exe test/native_media.py
node test/native_gateway.mjs
```

- `npm.cmd test` runs the Node suite for planning, call and mailbox behavior, local AI integration, archives, the desktop interface and recovery.
- `--speech-test`: real local synthesis-to-recognition round trip, with no SIP call.
- `test/native_media.py` tests SIP/SRTP media, speech and keypad delivery between loopback endpoints.
- `test/native_gateway.mjs`: fake local carrier with the real native worker. Verifies separate server and domain, Digest login, SRTP, and dialog routing. Optional PEM certificate and key arguments enable real local TLS.
- `scripts/qa-desktop.mjs`: packaged encryption, local discovery and MCP smoke check. **It saves dummy credentials and resets settings. Run it only against an app launched with a dedicated QA profile, never the user's normal profile.**
- `test/ui.test.mjs` exercises the real renderer and loopback service in an isolated DOM, including call review, preview, prompt settings, templates, live input routing and archive controls.
- `scripts/qa-features.mjs` checks packaged voices, encrypted archives and prompt preferences in a dedicated QA profile seeded by `scripts/seed-qa-archive.cjs`.
- `scripts/seed-qa-archive.cjs`: creates a synthetic encrypted conversation and test audio only in a dedicated `qa-` profile. Never use the user's normal profile.

Launch the versioned build in a dedicated QA profile. Run the second command from another shell while the test window stays open.

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& './release/1.5.2/win-unpacked/Call Desk.exe' --data-dir 'F:/Work/caller/zadarma-call-desk/.data/qa-local'
node scripts/qa-desktop.mjs './release/1.5.2/win-unpacked/Call Desk.exe' 'F:/Work/caller/zadarma-call-desk/.data/qa-local'
```

For UI changes, inspect the native window and the affected workflow. Avoid installing an old build over a running app; check for an active call before closing or restarting it. Keep verification records accurate and distinguish mocks, loopback calls, TLS connectivity, and real carrier calls.

## Real accounts and live calls

Building, testing, or checking status does not authorize dialing. Place a public telephone call only when the user explicitly authorizes the exact destination and task. Never dial example or placeholder numbers from documentation.

Enter real credentials directly in the app's settings. New profiles are stored in `%APPDATA%/call-desk`. Upgraded profiles retain their existing directory. Use separate profiles for all QA.

Archives use `archives/<call-id>/events.enc` and `audio.enc`. The audio encryption key is protected by DPAPI in `archive-key.enc`. Settings remain in `settings.enc`; call metadata and idempotency records remain in `calls.json`. Preserve these files during upgrades. Do not reset a normal profile to test migration.

The 1.5.2 release passed 44 automated tests and packaged local Ollama planning checks. Earlier verification includes local speech, SIP/SRTP loopback, and gateway routing. Check the limits recorded in [VERIFICATION.md](zadarma-call-desk/VERIFICATION.md) before describing a behavior as verified. Provider credentials, caller ID, permissions, NAT, two-way audio and mailbox recording need an authorized live test. Speech recognition can mishear dates and numbers.
