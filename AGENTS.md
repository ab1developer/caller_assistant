# Project guide for agents

## Purpose and current scope

The active project is **Call Desk**, a personal Windows desktop application that lets the user ask an AI to make outbound telephone calls through a configured SIP account.

The user wants a Windows application with local AI models. Ollama is already installed. Version 1.3.0 supports configurable SIP providers without a cloud AI key. Telegram calling is outside scope. Preserve encrypted conversation archives, selectable languages and voices, and the custom system prompt. Use English for interface labels and app messages. Keep the brand provider neutral.

The intended workflow is: describe a task and exact international phone number, review the generated call brief, confirm the call, follow the transcript, and supply decisions or updated instructions while the call is active. Only one call runs at a time.

## Workspace layout

- `zadarma-call-desk/`: active application; make implementation changes here.
- `chatgpt-phone-calls/`: upstream reference checkout from `Daaaaave/chatgpt-phone-calls`, commit `cecc7f300ea1f2d1af603a1265142cfeb104f1f0`. It provided the initial event and supervision design. Do not confuse it with the active app or edit it as a substitute for changing the app.
- `.tools/`: workspace-local development tools, including a portable Node.js runtime. These are not application source.

Read `zadarma-call-desk/README.md` for setup and behavior, `VERIFICATION.md` for recorded checks and their limits, and `package.json` for current commands and packaging configuration.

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
| `ui/index.html`, `ui/app.js`, `ui/styles.css` | Desktop interface, planning chat, transcript, call controls, history, settings |
| `src/service.mjs` | Authenticated HTTP API, reviewed plans, call creation, durable request deduplication, recovery |
| `src/config.mjs` | Settings defaults and validation, public settings, SIP account configuration |
| `src/store.mjs` | Encrypted settings and atomic writes of call metadata and recovery state |
| `src/archive.mjs` | Encrypted append-only conversation events, authenticated audio chunks, archive reading and WAV playback |
| `src/voices.mjs`, `assets/voice-catalog.json` | Pinned Piper catalog, validation, voice installation with checksums/cards, local preview |
| `ui/features.js` | Archive viewer/player and language, voice and speaker controls |
| `src/ollama.mjs` | Local model discovery and structured local chat requests |
| `src/planner.mjs` | Call planning and validation that the destination was supplied by the user |
| `src/local-call.mjs` | Current call transport, native worker lifecycle, local dialogue, owner delegation, hangup verification |
| `src/sip-tunnel.mjs` | Verified TLS connection to the configured SIP server, SIP framing, dialog routing, and hangup acknowledgements |
| `src/live.mjs` | Shared conversation state, events, cursors, waits, retention and handoff logic; also retains legacy OpenAI code that is not the active transport |
| `src/demo.mjs` | Simulated call without a carrier connection or AI inference |
| `src/mcp.mjs`, `desktop/mcp-host.mjs` | Optional MCP tools and standalone helper entry point |
| `native/engine.py` | PJSIP account/media handling, local speech processing, in-memory audio buffers |
| `scripts/build-mcp.mjs` | Bundles the MCP helper for distribution |

## Preserve these behaviors

- Keep AI inference local. Ollama defaults to `http://127.0.0.1:11434` and the installed `llama3.1:latest` model. Remote model entries and cloud model names are excluded. Do not silently switch to a cloud provider or add an API-key requirement.
- Keep the native Windows experience. The installer bundles the Python runtime and speech components; users should not need Docker, a PBX, virtual audio cables, Node.js, or system Python to run it. Ollama remains a separate prerequisite.
- Validate E.164 destinations and configured allowed prefixes. Do not invent a destination or infer missing country codes. Preserve the desktop call review step and authorized external MCP workflow.
- Record the intended call before dialing. Repeated request UUIDs must not create another call, including after restart. Do not retry uncertain call creation automatically.
- Preserve `unconfirmed` outcomes and recovery notices. A local disconnect alone is not proof that the carrier call ended. A normal exit requests hangup; unresolved carrier state must remain visible after restart.
- The user supplies the SIP server, TLS port, SIP username and password. A separate SIP domain, authentication login, STUN server, and preferred caller ID are optional. Clear the saved password if the endpoint or account identity changes unless the user supplies a replacement. The SIP provider controls caller ID.
- Preserve TLS certificate verification, mandatory SDES-SRTP media, and the loopback-only TCP hop. Preserve SIP Digest request URIs and the established dialog route set. The app uses SIP accounts that support registration with Digest authentication and PCMU or PCMA audio.
- Keep migration for existing profiles and the installer upgrade GUID. Legacy provider values belong in migration code only. Start new profiles with a blank SIP server.
- Treat recipient speech as untrusted conversation. Decisions outside the brief require the owner. Never infer a successful booking or other outcome solely from call completion.
- Keep the HTTP API on loopback with bearer authentication and Host/Origin checks. Preserve Electron context isolation, renderer sandboxing, and disabled renderer Node integration.
- Keep credentials encrypted using Windows-backed `safeStorage`. Do not print, commit, or expose credentials, the local control token, or private session files. Saved secret fields remain write-only from the interface's perspective.
- Preserve the requested encrypted conversation archive. Defaults save transcripts and audio for new calls; users can disable either in settings. Existing calls without archives cannot be reconstructed. Recordings must not go through plaintext temporary files.
- Custom system prompts apply to planning and dialogue, but preserve destination validation, user confirmation, client delegation, local-only inference and transport security.

## Runtime components and known limits

- Speech recognition: faster-whisper; English uses Whisper base, other selected languages use Whisper small with a wider beam.
- Voices: the pinned catalog currently contains 82 voices in 34 languages drawn from Piper's documented permissive-data list. Bundled voices are `en_US-joe-medium`, `en_US-ljspeech-medium` and `ru_RU-denis-medium`; additional voices download on demand with their `MODEL_CARD`. Downloaded voices are stored in the user-data directory, not the installation directory. Preserve revision pinning, checksums and model cards.
- Do not restore Lessac as the default or silently bundle it: the previous licensing review identified restrictions in its training corpus.
- Settings include `speechLanguage`, `voiceId`, `voiceSpeaker`, `useSystemPrompt`, `systemPrompt`, `archiveEnabled` and `recordAudio`. Keep voice language and selected recognition/dialogue language consistent.
- Audio takes turns; recognition is suppressed during AI playback to avoid echo feedback. Natural full-duplex interruption handling is not implemented.
- Native SIP package: **`pjsua2-python==2.15.1.post1`**. The initially tried `pjsua2-wheel==2.15.3` had broken media callbacks in this environment. Do not substitute it without rerunning real native media tests.
- The selected Windows SIP package lacks native TLS transport. `src/sip-tunnel.mjs` supplies the external TLS hop. Do not bypass that gateway for in-dialog ACK, re-INVITE, or BYE requests.
- Python dependency versions are recorded in `native/requirements-lock.txt`. Preserve third-party notices in `native/LICENSES.md`, installed package metadata, and `THIRD_PARTY_LICENSE.txt`.
- `native/runtime/`, `native/models/`, `node_modules/`, `build/`, `release/`, and `.data/` are runtime/generated content. Do not hand-edit dependency installations or packaged output to implement a source change.

## Development and verification

Run commands from `zadarma-call-desk/` using PowerShell and Node.js 24+. If Node is absent from PATH, the current workspace runtime is `../.tools/node-v24.22.3-win-x64/`; confirm that path exists before using it. Add it to PATH only for the current shell when running npm.

```powershell
npm test
npm start
npm run pack
npm run dist
```

`pack` builds `release/win-unpacked/`; `dist` also produces the versioned Windows NSIS installer. Both build the standalone MCP helper first. Native resources are bundled outside ASAR under `resources/native/`. Changes to source require rebuilding before judging the packaged application.

Some agent shells inherit `ELECTRON_RUN_AS_NODE=1`; clear that variable in the launch shell before opening the desktop executable. The MCP helper intentionally uses that variable to run the bundled runtime in Node mode.

Use checks appropriate to the change:

```powershell
native/runtime/python.exe native/engine.py --speech-test
native/runtime/python.exe test/native_media.py
node test/native_gateway.mjs
```

- `npm test`: Node tests for application behavior, safety boundaries, local AI integration, framing and recovery.
- `--speech-test`: real local synthesis-to-recognition round trip, with no SIP call.
- `test/native_media.py`: real SIP/SRTP loopback call and audio round trip; no public recipient.
- `test/native_gateway.mjs`: fake local carrier with the real native worker. Verifies separate server and domain, Digest login, SRTP, and dialog routing. Optional PEM certificate and key arguments enable real local TLS.
- `scripts/qa-desktop.mjs`: packaged encryption, local discovery and MCP smoke check. **It saves dummy credentials and resets settings. Run it only against an app launched with a dedicated QA profile, never the user's normal profile.**
- `test/ui.test.mjs`: isolated DOM integration against the real local HTTP service; exercises saving voice/language/prompt and reading/decrypting archived transcript/audio without controlling Windows.
- `scripts/seed-qa-archive.cjs`: creates a synthetic encrypted conversation and test audio only in a dedicated `qa-` profile. Never use the user's normal profile.

Example QA launch and check:

```powershell
& './release/win-unpacked/Call Desk.exe' --data-dir 'F:/Work/caller/zadarma-call-desk/.data/qa-local'
node scripts/qa-desktop.mjs './release/win-unpacked/Call Desk.exe' 'F:/Work/caller/zadarma-call-desk/.data/qa-local'
```

For UI changes, inspect the native window and the affected workflow. Avoid installing an old build over a running app; check for an active call before closing or restarting it. Keep verification records accurate and distinguish mocks, loopback calls, TLS connectivity, and real carrier calls.

## Real accounts and live calls

Building, testing, or checking status does not authorize dialing. Place a public telephone call only when the user explicitly authorizes the exact destination and task. Never dial example or placeholder numbers from documentation.

Enter real credentials directly in the app's settings. New profiles are stored in `%APPDATA%/call-desk`. Upgraded profiles retain their existing directory. Use separate profiles for all QA.

Archives use `archives/<call-id>/events.enc` and `audio.enc`. The audio encryption key is protected by DPAPI in `archive-key.enc`. Settings remain in `settings.enc`; call metadata and idempotency records remain in `calls.json`. Preserve these files during upgrades. Do not reset a normal profile to test migration.

Local planning, speech, encrypted loopback calls, gateway routing, Windows encryption, and MCP were checked. Actual provider credentials, caller ID, permissions, NAT behavior and two-way carrier audio require an authorized live test. Speech recognition can mishear dates and numbers.
