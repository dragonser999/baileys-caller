# baileys-caller

Place WhatsApp voice calls from Node.js.

Wraps WhatsApp Web's official VoIP WASM stack and uses [Baileys](https://github.com/WhiskeySockets/Baileys) for authentication and signaling. Audio (MP3, WAV, or `Float32Array`) is encoded with Opus and sent over the live RTP session.

> **Author:** ShellTear

## Status

- ✅ Outbound 1:1 voice calls
- ✅ Stream audio from MP3/WAV files
- ✅ Receive remote audio as `Float32Array`
- ✅ Mute / unmute / hang up
- ✅ Outbound group calls (`startGroupCall`)
- ✅ Join ongoing group calls from a pending offer (`joinGroupCall`)
- ✅ Invite / remove group participants
- ✅ Inbound group-call offers via the `incoming-call` event
- ❌ Video
- ❌ Inbound 1:1 calls

## Requirements

- Node.js ≥ 20
- `ffmpeg` on `PATH` (used to decode/resample audio sources)
- A linked WhatsApp account (you'll scan a QR on first run)

## Install

This package isn't published on npm. Pull it in directly from git:

```bash
git clone https://github.com/SheIITear/baileys-caller
cd baileys-caller
npm install
npm run build
```

You can also depend on it from another project via a git URL in `package.json`:

```json
{
  "dependencies": {
    "baileys-caller": "git+https://github.com/SheIITear/baileys-caller.git",
    "@whiskeysockets/baileys": "^7.0.0-rc11"
  }
}
```

`@whiskeysockets/baileys` is a peer dependency — install it in your project alongside this one.

## Quick Start

```ts
import { VoipClient } from "baileys-caller";

const client = new VoipClient({ authDir: "./auth" });

await client.connect(); // first run prints a QR for WhatsApp > Linked Devices

const call = await client.call("12345678901", {
  audioSource: "./hello.mp3",
});

call.on("ringing",   () => console.log("ringing"));
call.on("connected", () => console.log("connected"));
call.on("audio",     (pcm) => { /* 16 kHz mono Float32Array from the peer */ });
call.on("ended",     (reason) => console.log("ended:", reason));

await call.waitForEnd();
client.disconnect();
```

Run the bundled example from a clone:

```bash
npx tsx examples/call.mts ./auth 12345678901 ./hello.mp3
```

### Group calls

Start a call in a WhatsApp group. Pass the members (phone numbers or JIDs) or
omit them to use the group's current roster:

```ts
const call = await client.startGroupCall("1203630XXXXXXXX@g.us", [], {
  audioSource: "./hello.mp3",
});

call.on("connected", () => console.log("joined"));
call.on("ended", (reason) => console.log("ended:", reason));
await call.waitForEnd();
```

Join a group call that somebody else started. The offer arrives through the
`incoming-call` event and stays pending (see `getPendingCalls()`):

```ts
client.on("incoming-call", async (info) => {
  if (!info.isGroupCall) return;
  const call = await client.joinGroupCall(info.callId, {
    audioSource: "./hello.mp3",
  });
  await call.waitForEnd();
});
```

Or auto-join every group call:

```ts
const client = new VoipClient({
  authDir: "./auth",
  autoJoinGroup: true,
  audioSource: "./hello.mp3",
});
```

Run the group example:

```bash
npx tsx examples/group-call.mts ./auth 1203630XXXXXXXX@g.us ./hello.mp3
```

## API

### `new VoipClient(options)`

| Option          | Type      | Description                                                |
|-----------------|-----------|------------------------------------------------------------|
| `authDir`       | `string`  | Baileys multi-file auth state directory                    |
| `autoJoinGroup` | `boolean` | Automatically join inbound group calls (default: `false`)  |
| `audioSource`   | `string`  | Audio used for `autoJoinGroup` (default: `"silence"`)      |

### `client.connect(): Promise<void>`

Connects to WhatsApp. On first run a QR code is printed; scan it from `WhatsApp > Settings > Linked Devices`. Subsequent runs reuse `authDir`.

### `client.call(phoneNumber, opts?): Promise<ActiveCall>`

Places an outbound call. `phoneNumber` is digits only (e.g. `"12345678901"`).

| Option        | Type                  | Description                                              |
|---------------|-----------------------|----------------------------------------------------------|
| `audioSource` | `string \| "silence"` | Path to MP3/WAV, or `"silence"` for an empty stream      |
| `durationMs`  | `number?`             | Auto-hangup after N ms                                   |

### `client.startGroupCall(groupJid, participants?, opts?): Promise<ActiveCall>`

Starts an outbound group call. `participants` may be phone numbers
(`"919..."`), PN JIDs (`"919...@s.whatsapp.net"`) or LID JIDs (`"...@lid"`).
Pass an empty array to call every current member of the group.

| Option        | Type      | Description                                         |
|---------------|-----------|-----------------------------------------------------|
| `audioSource` | `string?` | Path to MP3/WAV, or `"silence"`                     |
| `durationMs`  | `number?` | Auto-hangup after N ms                              |
| `useVideo`    | `boolean?`| Start as a video call (default: `false`)            |
| `chatName`    | `string?` | Display name (defaults to the group subject)        |

### `client.joinGroupCall(callId, opts?): Promise<ActiveCall>`

Joins a group call from a pending inbound offer. Offers are kept in
`getPendingCalls()` and also emitted as `incoming-call` on the client.

### `client.rejoinGroupCall(overrides?): Promise<ActiveCall>`

Rejoins the last group call after a drop.

### `client.inviteToGroupCall(phoneNumber, deviceJids?): Promise<boolean>`

Invites a phone number into the active group call.

### `client.removeGroupParticipant(peerJid): boolean`

Removes ("kicks") a participant from the active group call.

### `client.getPendingCalls(): IncomingCallInfo[]`

Lists inbound group offers that have not been joined or expired yet.

### `client.isBusy(): boolean` / `client.getActiveCall(): ActiveCall | null`

Inspect the current call.

### `client.disconnect(): void`

Closes the WhatsApp socket and releases resources.

### Client events

`VoipClient` extends `EventEmitter`.

| Event                 | Payload                                      | When                                     |
|-----------------------|----------------------------------------------|------------------------------------------|
| `incoming-call`       | `IncomingCallInfo`                           | A 1:1 or group offer arrives             |
| `group-call-started`  | `{ callId, groupJid }`                       | `startGroupCall()` issued                |
| `group-call-joined`   | `{ callId, groupJid, from }`                 | `joinGroupCall()` succeeded              |
| `group-call-rejoined` | `{ callId, groupJid }`                       | `rejoinGroupCall()` issued               |
| `call-ended`          | `{ callId, reason }`                         | Any active call has ended                |

### `ActiveCall`

Returned by `client.call()`, `startGroupCall()` and `joinGroupCall()`. Extends `EventEmitter`.

#### Events

| Event       | Payload         | When                                          |
|-------------|-----------------|-----------------------------------------------|
| `ringing`   | —               | Remote device is ringing                      |
| `connected` | —               | Call answered, media flowing                  |
| `audio`     | `Float32Array`  | 16 kHz mono PCM frame from the remote peer    |
| `ended`     | `string`        | Call ended (`hangup`, `timeout`, `rejected`)  |
| `error`     | `Error`         | Fatal error                                   |

#### Methods

- `call.end(): void` — hang up
- `call.mute(muted: boolean): void` — toggle outgoing mute
- `call.waitForEnd(): Promise<string>` — resolves with end reason

#### Properties

- `call.callId: string`
- `call.direction: string` — `outbound`, `group-outbound` or `group-inbound`
- `call.from: string | null` — inbound route (participant device JID)
- `call.groupJid: string | null` — group JID for group calls

## How it works

1. Baileys handles WhatsApp authentication, encryption, and signaling stanzas.
2. The WhatsApp Web VoIP WASM stack runs in-process to negotiate the call, encode/decode Opus, and manage the RTP/SRTP session.
3. A pthread pool of `worker_threads` mirrors the browser's Web Worker pool the WASM expects.
4. Outbound audio is decoded with `ffmpeg`, resampled to 16 kHz mono, fed into the WASM, and delivered to the relay.
5. Inbound audio is exposed as `Float32Array` chunks via the `audio` event (for group calls the WASM mixes all participants into the same stream).
6. Group calls use the WASM's `startVoipGroupCall` / `joinVoipOngoingCall` bindings; offers are tracked by the signaling bridge so `joinGroupCall()` can consume them.

## Auth state

`authDir` stores Baileys session keys after the first QR scan. Treat it like a credential — anyone with that directory can act as your linked device.

## WASM resources

The WASM binary and its loader (`whatsapp.wasm`, `loader.js`, `worker-modules.js`) live under `assets/wasm/`. To refresh them from a current WhatsApp Web session:

```bash
npm run fetch-wasm
```

## License

MIT © ShellTear
