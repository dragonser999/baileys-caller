/**
 * baileys-caller — WhatsApp voice calling for Node.js.
 *
 * Wraps WhatsApp Web's official VoIP WASM stack and routes signaling through
 * Baileys. Public surface:
 *
 *   const client = new VoipClient({ authDir })
 *   await client.connect()
 *   const call = await client.call("12345678901", { audioSource: "./hi.mp3" })
 *
 * @author ShellTear
 */
import { EventEmitter } from "node:events";
import { WasmEngine } from "./wasm-engine.mjs";
import { CallState, type IncomingCallInfo, type JoinGroupCallOptions, type StartGroupCallOptions, type VoipSdkConfig } from "./types.mjs";
export type { VoipSdkConfig, CallOptions, CallEvents, AudioConfig, StartGroupCallOptions, JoinGroupCallOptions, IncomingCallInfo, VoipClientEvents, } from "./types.mjs";
export { CallState } from "./types.mjs";
/** A live or recently-ended call. */
export declare class ActiveCall extends EventEmitter {
    #private;
    readonly callId: string;
    private readonly engine;
    /** @internal mirrors the source path for the audio feeder */
    _audioSource: string;
    /** `outbound` | `group-outbound` | `group-inbound` (inbound 1:1 is unsupported). */
    readonly direction: string;
    /** Inbound caller / group offer route, when known. */
    readonly from: string | null;
    /** Group JID for group calls. */
    readonly groupJid: string | null;
    readonly startedAt: number;
    constructor(callId: string, engine: WasmEngine, durationMs: number, meta?: {
        direction?: string;
        from?: string | null;
        groupJid?: string | null;
    });
    get state(): CallState;
    end: () => void;
    mute: (muted: boolean) => void;
    waitForEnd: () => Promise<string>;
    /** @internal — called by VoipClient on WASM call-state change */
    _updateState: (state: number) => void;
    /** @internal */
    _emitAudio: (pcm: Float32Array) => void;
    /** @internal */
    _forceEnd: (reason: string) => void;
}
/** Top-level client. Connects to WhatsApp and lets you place calls. */
export declare class VoipClient extends EventEmitter {
    #private;
    constructor(config: VoipSdkConfig);
    /** Connect to WhatsApp and bring up the WASM VoIP stack. */
    connect: () => Promise<void>;
    /** Place an outbound voice call. */
    call: (phoneNumber: string, opts?: {
        audioSource?: string;
        durationMs?: number;
    }) => Promise<ActiveCall>;
    /**
     * Start an outbound WhatsApp group call.
     *
     * `participants` may be phone numbers (`"919..."`), PN JIDs
     * (`"919...@s.whatsapp.net"`) or LID JIDs (`"123...@lid"`). When omitted the
     * group's current members are fetched with `groupMetadata()`.
     */
    startGroupCall: (groupJid: string, participants?: string[], opts?: StartGroupCallOptions) => Promise<ActiveCall>;
    /**
     * Join an inbound group call. The offer must still be pending — inspect them
     * with `getPendingCalls()` or listen for the `incoming-call` event.
     */
    joinGroupCall: (callId: string, opts?: JoinGroupCallOptions) => Promise<ActiveCall>;
    /** Rejoin the last group call after a drop. */
    rejoinGroupCall: (overrides?: Partial<JoinGroupCallOptions>) => Promise<ActiveCall>;
    /** Invite a phone number into the active group call. */
    inviteToGroupCall: (phoneNumber: string, deviceJids?: string[]) => Promise<boolean>;
    /** Remove ("kick") a participant from the active group call. */
    removeGroupParticipant: (peerJid: string) => boolean;
    /** Inbound offers (group or 1:1) still waiting to be joined. */
    getPendingCalls: () => IncomingCallInfo[];
    /** True while a call object exists (dialing, ringing or active). */
    isBusy: () => boolean;
    /** The current `ActiveCall`, or `null` when idle. */
    getActiveCall: () => ActiveCall | null;
    /** Tear down the WhatsApp socket and release resources. */
    disconnect: () => void;
}
