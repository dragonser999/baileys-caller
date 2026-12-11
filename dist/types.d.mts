/**
 * Shared type definitions for baileys-caller.
 *
 * @author ShellTear
 */
/** Audio stream configuration reported by the WASM. */
export type AudioConfig = {
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    framesPerChunk: number;
};
/** Options for placing a call. */
export type CallOptions = {
    /** Phone number, digits only (e.g. `"12345678901"`). */
    to: string;
    /** Audio source: file path to MP3/WAV, or `"silence"` for an empty uplink. */
    audioSource?: string;
    /** Auto-hangup after N ms (default: 120000). */
    durationMs?: number;
};
/** Events emitted by an `ActiveCall`. */
export type CallEvents = {
    ringing: () => void;
    connected: () => void;
    /** 16 kHz mono Float32 PCM frame from the remote peer. */
    audio: (pcm: Float32Array) => void;
    /** Reason: `"hangup"` | `"timeout"` | `"rejected"` | `"remote_end"` | `"disconnect"` | etc. */
    ended: (reason: string) => void;
    error: (err: Error) => void;
};
/** Options for starting an outbound group call. */
export type StartGroupCallOptions = {
    /** Audio source: file path to MP3/WAV, or `"silence"` for an empty uplink. */
    audioSource?: string;
    /** Auto-hangup after N ms (default: 120000). */
    durationMs?: number;
    /** Start the call as a video call (default: false). */
    useVideo?: boolean;
    /** Display name sent with the call (defaults to the group subject when known). */
    chatName?: string;
};
/** Options for joining an ongoing group call (from a pending offer). */
export type JoinGroupCallOptions = {
    /** Audio source: file path to MP3/WAV, or `"silence"` for an empty uplink. */
    audioSource?: string;
    /** Auto-hangup after N ms (default: 120000). */
    durationMs?: number;
    /** Join with video enabled (default: false). */
    hasVideo?: boolean;
    /** Accept the call while joining (default: true). */
    joinAndAccept?: boolean;
    /** Display name sent with the join. */
    chatName?: string;
};
/** Inbound call/group-call offer surfaced by `VoipClient`. */
export type IncomingCallInfo = {
    callId: string;
    /** Route used for the call (participant device JID, or the group JID for group offers). */
    from: string;
    senderDeviceJid?: string;
    /** `call-creator` attribute from the offer. */
    callCreator?: string;
    /** Set when the offer arrived through a WhatsApp group. */
    groupJid?: string;
    isGroupCall: boolean;
    platform?: string;
    appVersion?: string;
    timestamp?: number;
    isOffline?: boolean;
    /** `Date.now()` when the offer was received. */
    receivedAt: number;
    /** Set when another call is already active and this offer is ignored. */
    busy?: boolean;
    ignored?: boolean;
};
/** Events emitted by `VoipClient` itself (not by a call). */
export type VoipClientEvents = {
    "incoming-call": (info: IncomingCallInfo) => void;
    "group-call-started": (info: {
        callId: string;
        groupJid: string;
    }) => void;
    "group-call-joined": (info: {
        callId: string;
        groupJid: string;
        from: string;
    }) => void;
    "group-call-rejoined": (info: {
        callId: string;
        groupJid: string;
    }) => void;
    "call-ended": (info: {
        callId: string;
        reason: string;
    }) => void;
};
/** Top-level SDK configuration. */
export type VoipSdkConfig = {
    /** Path to a Baileys multi-file auth state directory. */
    authDir: string;
    /** Automatically join inbound group calls (default: false). */
    autoJoinGroup?: boolean;
    /** Audio source used for `autoJoinGroup` (default: `"silence"`). */
    audioSource?: string;
};
/** Mirrors the WhatsApp WASM `CallState` enum. */
export declare const CallState: {
    readonly Idle: 0;
    readonly Calling: 1;
    readonly PreacceptReceived: 2;
    readonly ReceivedCall: 3;
    readonly AcceptSent: 4;
    readonly AcceptReceived: 5;
    readonly Active: 6;
    readonly ActiveElsewhere: 7;
    readonly Ending: 13;
};
export type CallState = (typeof CallState)[keyof typeof CallState];
/** Relay list update payload from WASM call event 156. */
export type RelayListUpdate = {
    relay_key: string;
    relay_tokens: string[];
    auth_tokens?: string[];
    enable_edgeray_dtls_active_mode?: boolean;
    relays: ReadonlyArray<{
        relay_id: number;
        relay_name: string;
        token_id: number;
        auth_token_id?: number;
        addresses: ReadonlyArray<{
            protocol: number;
            ipv4?: string;
            ipv6?: string;
            port?: number;
            port_v6?: number;
        }>;
    }>;
};
