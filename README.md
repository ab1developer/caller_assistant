# Call Desk 1.5.2

A Windows desktop assistant that makes outbound phone calls through your SIP account. AI processing runs on your own PC without a cloud AI key.

## Open the updated app

Run `Call Desk Setup 1.5.2.exe` to install the app. The versioned build described under [Development](#development) writes the installer to `zadarma-call-desk/release/1.5.2/`. To run the unpacked build directly, open `win-unpacked/Call Desk.exe` in that folder. The installer includes Python, SIP, speech recognition, and starter voices.

Install Ollama separately and keep it running. The default model is `llama3.1:latest`. You can pull it with `ollama pull llama3.1:latest` or choose another installed local model in Settings.

An upgrade reuses your existing Windows profile, including your encrypted account settings and call history. Older profiles that relied on implicit SIP server and STUN settings receive those values during migration. A previous shared system prompt is copied into the separate planning and live-call fields, with its enabled state preserved. **Disconnect account** clears saved credentials and resets preferences.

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

Include the full international number and what the assistant should do. A typical request looks like this.

> Call +[country code and number] and ask whether Monday afternoon is available. Check with me before agreeing to another day. Introduce yourself as my AI assistant.

Review the generated number and brief. The button says **Call with voicemail ready** when a message is approved, or **Call without voicemail** when there’s no approved message. The app connects through your SIP provider after you confirm.

### Leave a voicemail

In the desktop Assistant, open **Add voicemail to request** and enter the exact text, or explicitly ask in the chat for the assistant to draft a message. If the review says **Call without voicemail**, use **Add voicemail to request**, enter your message, and send the updated request. Check that the revised card shows the intended number and message before dialing.

Call Desk can select a mailbox’s offered voice-message option. It waits for a tone or a clear invitation to record, plays the approved message once, and requests hangup. **Voicemail played** means Call Desk finished sending the message audio. **Voicemail uncertain** means it could not establish recording readiness or complete playback. **Voicemail reached · no message authorized** means the call reached a mailbox without an approved message in its review.

### Follow and steer a call

Read the transcript and use **Send** to give the assistant private guidance, including when a decision is pending. After a decision request, use **Speak exact words** to relay the text in the message box to a person. Voicemail uses the text approved on the call card.

Call Desk follows the reviewed goal through voice menus. It can send an offered keypad digit or say an offered option, then wait for the next prompt. It asks for help when the menu is unclear or repeats. You can also use the manual keypad or end the call.

Only one call runs at a time. Keep Call Desk, Ollama and the PC running. The configured 1–30 minute call limit requests hangup. If the call ends with **Check with provider**, verify the call in your SIP account. Your SIP provider’s charges and account restrictions apply.

## Language and voice

Select a preferred call language and a matching Piper voice in Settings. Call Desk lists 82 voices in 34 languages. It bundles English Joe, English LJSpeech and Russian Denis. Additional voices download on demand with integrity checks and model cards. Use **Preview voice** to hear your selection. Multispeaker models also offer a speaker selector.

Turn on **Detect the recipient’s language during calls** to use multilingual Whisper small. The assistant switches when it confidently detects a different language with a matching installed voice, and records the change in the transcript. Use **Call language** during a call to choose an installed language manually. Fixed English uses Whisper base, and other fixed languages use Whisper small.

Call audio takes turns. Recognition pauses during AI playback to reduce echo. Speech recognition can mishear names, numbers and dates, so review important decisions against the recording. The recipient uses an ordinary phone.

## Conversation archive

New conversations are archived by default. In **Call history**, search by title or number, open the archive to read both speakers' transcript and owner updates, and load the audio recording for playback and seeking. Archives remain available after restart. Older calls made before archiving was added have metadata only. Simulated calls normally have a transcript but no carrier audio.

Settings separately control transcripts and audio for future calls. To delete existing content, use **Delete call record** after a call and any carrier recovery are complete. This removes the transcript, audio and visible history entry. Call Desk keeps the request ID to prevent duplicate dialing.

## Prompt preferences and templates

Under **Advanced prompt settings**, enter separate **Call planning preferences** and **Live call preferences**, up to 8,000 characters each. Enable **Apply custom preferences** and save settings to use them. **Reset to default** clears the selected field. **Preview call plan** tests a sample request with your draft planning preferences and saved local model, without dialing or saving the draft.

Use **Manage templates** in the Assistant to add, edit, or remove up to eight templates. Selecting a template fills the message box for editing before you send it. **Delete prompt** removes a planning request and discards later replies and unplaced call briefs that used it. Call Desk encrypts saved prompt preferences and templates with settings and stores the effective preferences alongside archived calls. Built-in number validation, call confirmation and voicemail approval apply to every desktop call.

## Optional MCP connection

Keep the desktop app open and copy the configuration from **Settings → Connect an AI client** into a client that supports stdio MCP. It runs the bundled MCP helper using the app's runtime; no separate Node installation is needed.

Tools: `caller_status`, `start_call`, `get_call`, `steer_call`, `end_call`, `list_call_archive`, `read_call_archive`.

An external AI client should check status first, place calls only to destinations explicitly authorized by the user, and supervise by polling `get_call`. Keep the same request UUID when checking an uncertain result. The external client handles authorization for calls it starts, and the desktop window can observe and control them. Use the desktop call request when you want to approve a voicemail message for playback.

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

1. **Plan and authorize.** The desktop sends the task to `POST /api/plan`. The planner asks Ollama for the destination and brief, validates the number against the user’s request, and ties any explicitly requested voicemail to that destination. The user reviews and confirms the call. `POST /api/plan/preview` exercises local planning without creating a callable plan. An MCP client supplies its own authorized destination and brief through `start_call`.
2. **Record the request and connect.** The service checks the E.164 destination and permitted prefixes. It writes the request UUID and recovery state before starting the worker, so repeating the UUID returns the existing call. The worker registers with the SIP provider through the TLS gateway.
3. **Listen, respond, and steer.** Whisper transcribes the recipient. The local call controller checks for mailbox cues and voice menu options. Ollama uses the transcript and authorized brief to guide the conversation. Piper synthesizes replies or the approved voicemail, and PJSIP sends the audio over SRTP. The desktop and MCP client can follow new events from the last cursor, give instructions, and respond when the assistant asks for the owner’s input.
4. **Finish and recover.** The service saves the final outcome and flushes the archive if enabled. When an answered call disconnects locally without carrier confirmation, the app records `unconfirmed` and keeps a recovery notice so the owner can verify the call before dialing again.

### Source map

Paths in this table are relative to the [application directory](zadarma-call-desk/).

| Component | Responsibility |
| --- | --- |
| [`desktop/`](zadarma-call-desk/desktop/) and [`ui/`](zadarma-call-desk/ui/) | Electron startup, Windows encryption, and the screens for planning, monitoring, settings, and history. The preload bridge gives the renderer its local API connection. |
| [`src/service.mjs`](zadarma-call-desk/src/service.mjs), [`src/planner.mjs`](zadarma-call-desk/src/planner.mjs), and [`src/mcp.mjs`](zadarma-call-desk/src/mcp.mjs) | The shared API, plan validation, durable request IDs, and MCP tools. |
| [`src/local-call.mjs`](zadarma-call-desk/src/local-call.mjs), [`src/call-routing.mjs`](zadarma-call-desk/src/call-routing.mjs), [`src/live.mjs`](zadarma-call-desk/src/live.mjs), and [`src/ollama.mjs`](zadarma-call-desk/src/ollama.mjs) | Worker lifecycle, voice-menu and mailbox routing, event cursors, local dialogue, and owner handoffs. |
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
- Enabled archives save the brief, approved voicemail, transcript, owner updates and effective prompt preferences in DPAPI-encrypted frames under `archives/<call-id>/events.enc`. The native worker keeps recording audio in memory and streams it to the service for encryption. Audio is stored in independently authenticated AES-256-GCM chunks under `audio.enc`, with the key protected by Windows encryption in `archive-key.enc`. Keep these files together when backing up the profile.
- Downloaded voices are stored under `voices/<catalog-revision>/<voice-id>/` inside the user-data directory. No SIP credentials or conversations are sent to the voice download server.
- The relay binds to a random loopback port and requires a random bearer token. Host/Origin checks reject cross-site requests. Electron uses a sandboxed, isolated renderer with Node disabled.
- The app saves intended calls before dialing and uses request UUIDs to prevent duplicate calls. An abrupt shutdown or unconfirmed hangup leaves a recovery notice. Verify that the call ended with the SIP provider shown in the notice before clearing it.
- The native SIP wheel uses a loopback-only TCP hop to the app's TLS gateway. The gateway verifies the configured server certificate, preserves Digest authentication and carrier routes, and checks hangup acknowledgements. Media uses mandatory SRTP.

## Verification

Version 1.5.2 passed 44 automated tests and a packaged local Ollama check of the exact voicemail text and reviewed number. The Windows computer-use helper was unavailable for visual inspection. Carrier credentials, caller ID, two-way audio and voicemail delivery need an explicitly authorized live test. [Verification history](zadarma-call-desk/VERIFICATION.md)

## Development

Development requires Node.js 24 or later. The build expects the portable Python runtime in `zadarma-call-desk/native/runtime/` and the speech models in `zadarma-call-desk/native/models/`. A fresh clone needs those resources before running the native tests or building the installer. See the [pinned Python dependencies](zadarma-call-desk/native/requirements-lock.txt) and [component notices](zadarma-call-desk/native/LICENSES.md).

```powershell
Set-Location .\zadarma-call-desk
npm.cmd ci
npm.cmd exec -- install-electron
npm.cmd test
npm.cmd start
```

Run the installer build from the repository root. Use a separate PowerShell session if the development app is running.

```powershell
Set-Location .\zadarma-call-desk
npm.cmd run dist -- --config.directories.output=release/1.5.2
```

`npm.cmd run pack` creates the unpacked app. Without an output override, `pack` and `dist` write to `release/`. Builds are unsigned. If your shell has `ELECTRON_RUN_AS_NODE=1`, clear it before launching the desktop app. Use `--data-dir PATH` for a dedicated QA profile. The packaged QA scripts save test settings and credentials, so run them only in that profile.

Additional offline native tests:

```powershell
native/runtime/python.exe native/engine.py --speech-test
native/runtime/python.exe native/engine.py --speech-test --language ru
native/runtime/python.exe test/native_media.py
node test/native_gateway.mjs
```

The media test connects two loopback SIP/SRTP endpoints and checks Piper speech, transcription, keypad delivery and hangup. The gateway test uses a local fake carrier for Digest registration and dialog routing. Run it with a PEM certificate for `edge.example.test` and the matching key to exercise real TLS. Both tests run locally.

## Component references

- [Ollama API](https://docs.ollama.com/api/chat)
- [PJSIP accounts](https://docs.pjsip.org/en/latest/pjsua2/using/account.html) and [PJSIP media](https://docs.pjsip.org/en/latest/pjsua2/using/media_audio.html)
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and [Piper](https://github.com/OHF-Voice/piper1-gpl)
