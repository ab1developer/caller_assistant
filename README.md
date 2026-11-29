# Call Desk 1.3.0

A Windows desktop assistant that makes outbound phone calls through your SIP account. AI processing runs on your own PC without a cloud AI key.

## Open the updated app

After building, run `zadarma-call-desk/release/win-unpacked/Call Desk.exe` or install `zadarma-call-desk/release/Call Desk Setup 1.3.0.exe`. The installer includes Python, SIP, speech recognition, and starter voices.

Install Ollama separately and keep it running. The default model is `llama3.1:latest`. You can pull it with `ollama pull llama3.1:latest` or choose another installed local model in Settings.

The upgrade reuses your existing Windows profile, including your encrypted account settings and call history. An upgrade fills in the server and STUN settings that earlier releases used implicitly. **Disconnect account** clears saved credentials and resets preferences.

## Set up

1. Open **Settings**. Keep the Ollama address at `http://127.0.0.1:11434`.
2. Select **llama3.1:latest**, or another installed local language model, and save.
3. Click **Check local setup** to discover Ollama models and check the local speech files. This check runs before SIP registration.
4. Under **SIP account**, enter the TLS server or outbound proxy hostname, port, account name and SIP password. The port defaults to 5061. Call Desk uses one SIP account at a time.
5. Open **Advanced SIP settings** if the account's SIP domain differs from the server hostname or the authentication login differs from the account name. Use the provider's STUN server if your network setup requires one. You can request a preferred caller ID in international format. Your provider controls which number is shown.
6. Set **Allowed destination prefixes**, such as `+1,+44`, and save. An empty list disables real calling.

Choose a service that supports outbound calls with SIP Digest registration, TLS 1.2 or later with a trusted certificate, and SDES-SRTP audio using PCMU or PCMA. When switching the server, port, domain or login, enter the password for the selected account again.

The **Try a simulated call** button works without SIP credentials or Ollama inference. It demonstrates the transcript and owner decision flow without dialing.

## Ask for a real call

Supply an actual destination you authorize and the objective, for example:

> Call +[country code and number] and ask whether Monday afternoon is available. Check with me before agreeing to another day. Introduce yourself as my AI assistant.

Review the generated number and brief, then click **Call this number**. The app connects to the configured SIP server and the local AI starts when the recipient answers. You can follow the transcript, send updated instructions, answer decision requests, press keypad tones, or end the call.

Select the conversation language and a matching Piper voice in Settings. The catalog contains 82 voices in 34 languages; English Joe and LJSpeech and Russian Denis are bundled. Other voices download on demand, with progress and integrity checks. Use the preview button before saving a voice. Multispeaker models also expose a speaker selector. Voice files and model cards are pinned to one catalog revision. This version takes turns: recognition is suppressed during AI playback to avoid echo feedback. The recipient does not need the app or an AI account.

English recognition uses Whisper base; other languages use Whisper small with a wider beam. Speech recognition can mishear names, numbers and dates. Review important decisions and use the archived audio to check the actual speech.

## Conversation archive and system prompt

New conversations are archived by default. In **Call history**, search by title or number, open the archive to read both speakers' transcript and owner updates, and load the audio recording for playback and seeking. Archives remain available after restart. Older calls made before archiving was added have metadata only. Simulated calls normally have a transcript but no carrier audio.

Settings separately control saving transcripts and audio for future calls. Disabling saving does not erase existing archives. Both transcript and audio are encrypted on disk. The native worker mixes incoming and outgoing audio in memory and streams PCM chunks to the parent for encryption; no plaintext temporary WAV recording is created. A damaged or interrupted final frame does not discard earlier complete frames. Archives are retained until the user manages their files; no automatic expiry is implemented.

Under **System prompt**, enable and enter custom model instructions (up to 8000 characters). These apply to call planning and spoken dialogue, are encrypted with settings, and are captured in each archived call's context. Built-in number validation, review/confirmation, local-only processing and owner-decision rules remain in force. The selected voice language is applied to recognition and dialogue as well as speech synthesis.

One call runs at a time. Keep Call Desk, Ollama and the PC running. Initial model loading can take longer than subsequent replies. The chosen 1–30 minute limit requests hangup. Verify an unconfirmed call in your SIP account.

Your SIP provider's call charges and account restrictions apply.

## Optional MCP connection

Keep the desktop app open and copy the configuration from **Settings → Connect an AI client** into a client that supports stdio MCP. It runs the bundled MCP helper using the app's runtime; no separate Node installation is needed.

Tools: `caller_status`, `start_call`, `get_call`, `steer_call`, `end_call`, `list_call_archive`, `read_call_archive`.

An external AI client should check status first, place calls only to destinations explicitly authorized by the user, and supervise by polling `get_call`. Reuse the same request UUID after an uncertain result. Calls authorized in that client do not show an additional desktop confirmation card. The desktop window can still observe and control them.

This does not install a ChatGPT Web connector. Also, local speech inside Call Desk does not make an external AI client's own processing local; choose that client separately if that matters.

## Architecture

The Electron main process runs the Node service that owns call state. The desktop interface and the optional MCP helper use the same authenticated loopback API. Ollama handles planning and dialogue. A separate Python worker handles SIP and the audio path with PJSIP, Whisper, and Piper.

```mermaid
flowchart LR
    subgraph PC["Windows PC"]
        UI["Electron desktop UI"]
        Client["Optional AI client"]
        MCP["MCP helper"]
        Relay["Node service<br/>planning and call control"]
        Ollama["Ollama<br/>local language model"]
        Worker["Python worker<br/>PJSIP, Whisper, Piper"]
        Gateway["SIP TLS gateway"]
        Store[("Windows user profile")]

        UI <-->|"Loopback HTTP"| Relay
        Client <-->|"MCP over stdio"| MCP
        MCP <-->|"Loopback HTTP"| Relay
        Relay <-->|"Local model requests"| Ollama
        Relay <-->|"JSON over stdin/stdout"| Worker
        Relay <-->|"Settings, journal, archives"| Store
        Worker <-->|"Loopback SIP over TCP"| Gateway
    end

    Gateway <-->|"SIP over verified TLS"| Provider["SIP provider"]
    Worker <-->|"SRTP to negotiated media endpoint"| Provider
    Provider <-->|"Telephone network"| Recipient["Recipient"]
```

### Call lifecycle

1. **Plan and authorize.** The desktop sends the task to `POST /api/plan`. The planner asks Ollama for the destination and brief, then checks that the user actually supplied the number. The user reviews that plan before dialing. An MCP client supplies its own authorized destination and brief through `start_call`.
2. **Record the request and connect.** The service checks the E.164 destination and permitted prefixes. It writes the request UUID and recovery state before starting the worker, so repeating the UUID returns the existing call. The worker registers with the SIP provider through the TLS gateway.
3. **Listen, respond, and steer.** Whisper transcribes a recipient's turn. Ollama uses that text and the authorized brief to decide what to say. Piper synthesizes the reply, and PJSIP sends it over the encrypted media path. The desktop and MCP client can follow new events from the last cursor, add instructions, and answer a `decision_requested` event when the assistant needs the owner's input.
4. **Finish and recover.** The service saves the final outcome and flushes the archive if enabled. When an answered call disconnects locally without carrier confirmation, the app records `unconfirmed` and keeps a recovery notice so the owner can verify the call before dialing again.

### Source map

Paths in this table are relative to the [application directory](zadarma-call-desk/).

| Component | Responsibility |
| --- | --- |
| [`desktop/`](zadarma-call-desk/desktop/) and [`ui/`](zadarma-call-desk/ui/) | Electron startup, Windows encryption, and the screens for planning, monitoring, settings, and history. The preload bridge gives the renderer its local API connection. |
| [`src/service.mjs`](zadarma-call-desk/src/service.mjs), [`src/planner.mjs`](zadarma-call-desk/src/planner.mjs), and [`src/mcp.mjs`](zadarma-call-desk/src/mcp.mjs) | The shared API, plan validation, durable request IDs, and MCP tools. |
| [`src/local-call.mjs`](zadarma-call-desk/src/local-call.mjs), [`src/live.mjs`](zadarma-call-desk/src/live.mjs), and [`src/ollama.mjs`](zadarma-call-desk/src/ollama.mjs) | Worker lifecycle, event cursors, local dialogue, and owner handoffs. |
| [`native/engine.py`](zadarma-call-desk/native/engine.py) and [`src/sip-tunnel.mjs`](zadarma-call-desk/src/sip-tunnel.mjs) | Speech and SIP media, plus the verified TLS signaling hop. The gateway preserves Digest request URIs and established dialog routes for messages such as ACK and BYE. |
| [`src/store.mjs`](zadarma-call-desk/src/store.mjs) and [`src/archive.mjs`](zadarma-call-desk/src/archive.mjs) | Encrypted user settings and conversation archives, with a separate journal for call metadata and recovery. |

### Upstream design

Call Desk adapts the relay, live event stream, and owner-steering design from [Daaaaave/chatgpt-phone-calls](https://github.com/Daaaaave/chatgpt-phone-calls), originally reviewed at commit `cecc7f300ea1f2d1af603a1265142cfeb104f1f0`. The upstream project runs a relay that uses GPT-Live for voice. Call Desk runs the relay inside the Windows app and implements the phone transport and voice pipeline locally. See the [upstream setup guide](https://github.com/Daaaaave/chatgpt-phone-calls/blob/main/SETUP.md) and the [MIT attribution](zadarma-call-desk/THIRD_PARTY_LICENSE.txt).

## Privacy and recovery

- Call planning, dialogue reasoning, recognition and synthesis run locally. Ollama connections are restricted to loopback, and cloud models are excluded.
- The app connects to the configured SIP server for signaling, sends SRTP audio to the negotiated media endpoint, and uses a STUN server for network discovery if configured.
- The Python speech worker receives the SIP password through stdin, never command-line arguments or a temporary credential file. It does not capture your microphone or play call audio through your speakers.
- Settings are encrypted with Electron `safeStorage`, backed by Windows DPAPI for the current account. The API excludes saved passwords. A blank password retains the saved value for the same server and account.
- New profiles use `%APPDATA%/call-desk`. Upgraded installations use their existing profile directory. It contains encrypted `settings.enc`, call metadata in `calls.json`, and a temporary local MCP control token in `connection.json`. The token is removed on normal exit. Do not share these files.
- Call metadata includes number, task title, timestamps, state and request IDs. The live event buffer still has a 1,500-event limit and 15-minute retention, while enabled archives separately keep the full conversation event stream.
- Enabled archives save the brief, transcript, owner updates and selected context in DPAPI-encrypted frames under `archives/<call-id>/events.enc`. Audio is saved in independently authenticated AES-256-GCM chunks under `audio.enc`; `archive-key.enc` protects its key with Windows encryption. These files must remain together when backing up the profile. They are tied to the Windows encryption context and are not a portable unencrypted export.
- Downloaded voices are stored under `voices/<catalog-revision>/<voice-id>/` inside the user-data directory. No SIP credentials or conversations are sent to the voice download server.
- The relay binds to a random loopback port and requires a random bearer token. Host/Origin checks reject cross-site requests. Electron uses a sandboxed, isolated renderer with Node disabled.
- The app saves intended calls before dialing and uses request UUIDs to prevent duplicate calls. An abrupt shutdown or unconfirmed hangup leaves a recovery notice. Verify that the call ended with the SIP provider shown in the notice before clearing it.
- The native SIP wheel uses a loopback-only TCP hop to the app's TLS gateway. The gateway verifies the configured server certificate, preserves Digest authentication and carrier routes, and checks hangup acknowledgements. Media uses mandatory SRTP.

## Verification

See [VERIFICATION.md](zadarma-call-desk/VERIFICATION.md) for checks and limits. Local tests do not prove that your personal SIP credentials, caller ID, provider permissions or real carrier audio will work. Those still require one explicitly authorized live test call after setup.

## Development

Development requires Node.js 24 or later. The build expects the portable Python runtime in `zadarma-call-desk/native/runtime/` and the speech models in `zadarma-call-desk/native/models/`. A fresh clone needs those resources before running the native tests or building the installer. See the [pinned Python dependencies](zadarma-call-desk/native/requirements-lock.txt) and [component notices](zadarma-call-desk/native/LICENSES.md).

```powershell
Set-Location .\zadarma-call-desk
npm ci
npx install-electron
npm test
npm start
npm run dist
```

`npm run pack` creates the unpacked app. `npm run dist` creates the Windows NSIS installer. Builds are unsigned. A separate QA data profile can be selected with `--data-dir PATH`; use a dedicated profile for `scripts/qa-desktop.mjs`, which saves and removes dummy credentials.

Additional offline native tests:

```powershell
native/runtime/python.exe native/engine.py --speech-test
native/runtime/python.exe native/engine.py --speech-test --language ru
native/runtime/python.exe test/native_media.py
node test/native_gateway.mjs
```

The media test makes a SIP/SRTP call between loopback endpoints, sends Piper speech, and transcribes the received audio. The gateway test uses a fake local carrier to verify Digest registration and dialog routing. It can use real TLS when given a PEM certificate for `edge.example.test` and its private key as arguments. Both tests run locally.

## Component references

- [Ollama API](https://docs.ollama.com/api/chat)
- [PJSIP accounts](https://docs.pjsip.org/en/latest/pjsua2/using/account.html) and [PJSIP media](https://docs.pjsip.org/en/latest/pjsua2/using/media_audio.html)
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and [Piper](https://github.com/OHF-Voice/piper1-gpl)
