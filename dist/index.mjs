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
import { randomBytes, createHmac } from "node:crypto";
import { resolve } from "node:path";
import { WasmEngine } from "./wasm-engine.mjs";
import { RelayRtcTransport } from "./relay-transport.mjs";
import { SignalingBridge } from "./signaling.mjs";
import { AudioFeeder } from "./audio-feeder.mjs";
import { CallState, } from "./types.mjs";
export { CallState } from "./types.mjs";
const SHA256_LEN = 32;
const loadBaileys = async () => {
    try {
        return await import("@whiskeysockets/baileys");
    }
    catch {
        throw new Error("Could not import @whiskeysockets/baileys. Install it as a peer dependency.");
    }
};
const toBareJid = (jid) => {
    if (!jid)
        return jid;
    const at = jid.indexOf("@");
    if (at < 0)
        return jid;
    const user = jid.slice(0, at).split(":")[0];
    return `${user}@${jid.slice(at + 1)}`;
};
const computeHkdf = (key, salt, info, length) => {
    const effectiveSalt = salt && salt.length > 0 ? Buffer.from(salt) : Buffer.alloc(SHA256_LEN, 0);
    const prk = createHmac("sha256", effectiveSalt).update(key).digest();
    const blocks = Math.ceil(length / SHA256_LEN);
    const okm = Buffer.alloc(blocks * SHA256_LEN);
    let prev = Buffer.alloc(0);
    for (let i = 1; i <= blocks; i += 1) {
        prev = createHmac("sha256", prk)
            .update(prev)
            .update(info)
            .update(Buffer.from([i]))
            .digest();
        prev.copy(okm, (i - 1) * SHA256_LEN);
    }
    return new Uint8Array(okm.buffer, okm.byteOffset, length);
};
const computeHmacSha256 = (data, key) => {
    const result = createHmac("sha256", Buffer.from(key)).update(data).digest();
    return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
};
const isCallReceiptNode = (node) => {
    if (node?.tag !== "receipt")
        return false;
    const child = Array.isArray(node.content) ? node.content[0] : null;
    return !!(child?.attrs?.["call-id"] || child?.attrs?.call_id);
};
/** A live or recently-ended call. */
export class ActiveCall extends EventEmitter {
    callId;
    engine;
    #state = CallState.Idle;
    #endResolver;
    #endPromise;
    #endTimer = null;
    #endGraceTimer = null;
    #endRequested = false;
    #ended = false;
    /** @internal mirrors the source path for the audio feeder */
    _audioSource = "silence";
    /** `outbound` | `group-outbound` | `group-inbound` (inbound 1:1 is unsupported). */
    direction;
    /** Inbound caller / group offer route, when known. */
    from;
    /** Group JID for group calls. */
    groupJid;
    startedAt = Date.now();
    constructor(callId, engine, durationMs, meta = {}) {
        super();
        this.callId = callId;
        this.engine = engine;
        this.direction = meta.direction ?? "outbound";
        this.from = meta.from ?? null;
        this.groupJid = meta.groupJid ?? null;
        this.#endPromise = new Promise((res) => { this.#endResolver = res; });
        if (durationMs > 0) {
            this.#endTimer = setTimeout(() => this.end(), durationMs);
        }
    }
    get state() { return this.#state; }
    end = () => {
        // `end()` only REQUESTS the hangup; `_forceEnd()` owns the ended state so
        // the engine can still confirm the transition (and `waitForEnd()` resolves).
        if (this.#ended || this.#endRequested)
            return;
        this.#endRequested = true;
        if (this.#endTimer) {
            clearTimeout(this.#endTimer);
            this.#endTimer = null;
        }
        try {
            this.engine.endCall(0, true);
        }
        catch {
            this._forceEnd("end_failed");
            return;
        }
        this.#endGraceTimer = setTimeout(() => this._forceEnd("end_timeout"), 5000);
        if (typeof this.#endGraceTimer.unref === "function")
            this.#endGraceTimer.unref();
    };
    mute = (muted) => {
        try {
            this.engine.setMute(muted);
        }
        catch { }
    };
    waitForEnd = () => this.#endPromise;
    /** @internal — called by VoipClient on WASM call-state change */
    _updateState = (state) => {
        this.#state = state;
        if (state === CallState.PreacceptReceived)
            this.emit("ringing");
        else if (state === CallState.Active)
            this.emit("connected");
        else if (state === CallState.Idle || state === CallState.Ending) {
            this._forceEnd("ended");
        }
    };
    /** @internal */
    _emitAudio = (pcm) => { this.emit("audio", pcm); };
    /** @internal */
    _forceEnd = (reason) => {
        if (this.#ended)
            return;
        this.#ended = true;
        if (this.#endTimer) {
            clearTimeout(this.#endTimer);
            this.#endTimer = null;
        }
        if (this.#endGraceTimer) {
            clearTimeout(this.#endGraceTimer);
            this.#endGraceTimer = null;
        }
        this.emit("ended", reason);
        this.#endResolver(reason);
    };
}
/** Top-level client. Connects to WhatsApp and lets you place calls. */
export class VoipClient extends EventEmitter {
    #config;
    #engine = null;
    #relay = null;
    #signaling = null;
    #sock = null;
    #activeCall = null;
    #baileys = null;
    #lastGroupJoin = null;
    // Capture state populated when WASM negotiates audio params
    #capturePtr = 0;
    #captureChunkBytes = 0;
    #captureSampleRate = 16000;
    #captureChannels = 1;
    #captureFramesPerChunk = 320;
    #feeder = null;
    constructor(config) {
        super();
        this.#config = config;
    }
    /** Connect to WhatsApp and bring up the WASM VoIP stack. */
    connect = async () => {
        this.#baileys = await loadBaileys();
        const { useMultiFileAuthState, default: makeWASocket, DisconnectReason } = this.#baileys;
        const makeSocket = makeWASocket ?? this.#baileys.makeWASocket ?? this.#baileys;
        const authDir = resolve(this.#config.authDir);
        const { state, saveCreds } = await useMultiFileAuthState(authDir);
        const silentLogger = {
            level: "silent",
            child: () => silentLogger,
            trace: () => { },
            debug: () => { },
            info: () => { },
            warn: () => { },
            error: () => { },
            fatal: () => { },
        };
        const createSocket = () => makeSocket({
            auth: state,
            emitOwnEvents: true,
            logger: silentLogger,
        });
        // Connect with auto-reconnect on the post-QR 515 stream-error path.
        await new Promise((resolveOpen, rejectOpen) => {
            let opened = false;
            let retries = 0;
            const maxRetries = 5;
            const connectSocket = () => {
                this.#sock = createSocket();
                this.#sock.ev.on("creds.update", saveCreds);
                process.removeAllListeners("uncaughtException");
                process.on("uncaughtException", (err) => {
                    const code = err?.output?.statusCode ?? err?.data?.attrs?.code;
                    if ((code === 515 || code === "515") && !opened && retries < maxRetries) {
                        retries += 1;
                        setTimeout(connectSocket, 1500);
                    }
                    else if (!opened) {
                        rejectOpen(err);
                    }
                });
                this.#sock.ev.on("connection.update", (update) => {
                    if (update.qr) {
                        void import("qrcode-terminal")
                            .then((qrt) => (qrt.default ?? qrt).generate(update.qr, { small: true }))
                            .catch(() => {
                            console.log("Scan this QR code in WhatsApp > Linked Devices:");
                            console.log(update.qr);
                        });
                    }
                    if (update.connection === "open") {
                        opened = true;
                        process.removeAllListeners("uncaughtException");
                        resolveOpen();
                        return;
                    }
                    if (update.connection === "close" && !opened) {
                        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
                        const shouldReconnect = statusCode === 515 || statusCode === DisconnectReason?.restartRequired;
                        if (shouldReconnect && retries < maxRetries) {
                            retries += 1;
                            setTimeout(connectSocket, 1000);
                        }
                        else {
                            rejectOpen(update.lastDisconnect?.error ?? new Error("socket closed before open"));
                        }
                    }
                });
            };
            connectSocket();
        });
        this.#signaling = new SignalingBridge({
            sock: this.#sock,
            onIncomingCall: (info) => this.#handleIncomingCall(info),
        });
        await this.#signaling.init();
        this.#relay = new RelayRtcTransport({
            onTransportMessage: (data, ip, port) => this.#engine?.handleOnTransportMessage(data, ip, port),
            onIceRtt: (rttMs, ip, port) => this.#engine?.updateIceRtt(rttMs, ip, port),
        });
        this.#engine = new WasmEngine({
            callbacks: {
                onSignalingXmpp: (peerJid, callId, xmlPayload) => this.#signaling.sendSignaling(peerJid, callId, xmlPayload),
                onCallEvent: (eventType, eventData) => this.#handleCallEvent(eventType, eventData),
                sendDataToRelay: (data, ip, port) => this.#relay.send(data, ip, port),
                onAudioCaptureInit: (config) => this.#handleAudioCaptureInit(config),
                onAudioCaptureStart: () => this.#handleAudioCaptureStart(),
                onAudioCaptureStop: () => this.#handleAudioCaptureStop(),
                onAudioPlaybackData: (audioData) => this.#activeCall?._emitAudio(audioData),
                cryptoHkdf: computeHkdf,
                hmacSha256: computeHmacSha256,
            },
        });
        await this.#engine.initialize();
        this.#signaling.attachEngine(this.#engine);
        const selfPnJid = this.#sock.authState.creds.me?.id;
        const selfLidJid = this.#sock.authState.creds.me?.lid;
        this.#engine.initVoipStack(selfPnJid, toBareJid(selfPnJid), selfLidJid);
        await this.#engine.waitForVoipStackReady();
        try {
            this.#engine.updateNetworkMedium(2, 0);
        }
        catch { }
        this.#sock.ws.on("CB:call", (node) => {
            this.#signaling.processIncomingCall(node, this.#engine, this.#activeCall?.callId ?? "");
        });
        this.#sock.ws.on("CB:receipt", (node) => {
            if (!isCallReceiptNode(node))
                return;
            this.#signaling.processIncomingReceipt(node, this.#engine, this.#activeCall?.callId ?? "");
        });
    };
    /** Place an outbound voice call. */
    call = async (phoneNumber, opts = {}) => {
        if (!this.#engine || !this.#signaling)
            throw new Error("Not connected. Call connect() first.");
        if (this.#activeCall)
            throw new Error("A call is already active.");
        const targetNumber = phoneNumber.replace(/\D/g, "");
        const targetPnJid = `${targetNumber}@s.whatsapp.net`;
        const durationMs = opts.durationMs ?? 120_000;
        const audioSource = opts.audioSource ?? "silence";
        const peerLid = await this.#signaling.resolveLid(targetPnJid);
        if (!peerLid)
            throw new Error(`Could not resolve LID for ${targetPnJid}`);
        for (const jid of [targetPnJid, peerLid]) {
            try {
                await this.#sock.presenceSubscribe(jid);
            }
            catch { }
        }
        await new Promise((r) => setTimeout(r, 750));
        const peerDeviceJids = await this.#signaling.discoverPeerDevices(peerLid);
        const deviceList = peerDeviceJids.length ? peerDeviceJids : [toBareJid(peerLid)];
        await this.#signaling.ensureSessionsForPeers(deviceList);
        await new Promise((r) => setTimeout(r, 500));
        await this.#signaling.issueTcToken(peerLid);
        const tcToken = await this.#signaling.ensureTcToken(peerLid, targetPnJid);
        const callId = ("00" + randomBytes(16).toString("hex").slice(2)).toUpperCase();
        const call = new ActiveCall(callId, this.#engine, durationMs);
        call._audioSource = audioSource;
        this.#trackCall(call);
        this.#engine.startCall({
            peerJid: peerLid,
            peerPn: targetPnJid,
            peerList: deviceList,
            callId,
            isVideo: false,
            isLidCall: true,
            isFromDialer: false,
            extraData: tcToken,
        });
        return call;
    };
    /**
     * Start an outbound WhatsApp group call.
     *
     * `participants` may be phone numbers (`"919..."`), PN JIDs
     * (`"919...@s.whatsapp.net"`) or LID JIDs (`"123...@lid"`). When omitted the
     * group's current members are fetched with `groupMetadata()`.
     */
    startGroupCall = async (groupJid, participants = [], opts = {}) => {
        if (!this.#engine || !this.#signaling)
            throw new Error("Not connected. Call connect() first.");
        if (this.#activeCall)
            throw new Error("A call is already active.");
        if (!groupJid)
            throw new Error("startGroupCall() needs a group JID");
        let metadata = null;
        if (!participants.length || !opts.chatName) {
            try {
                metadata = await this.#sock.groupMetadata(groupJid);
            }
            catch { }
        }
        const rawParticipants = participants.length
            ? participants
            : (metadata?.participants ?? []).map((p) => p?.phoneNumber ?? p?.jid ?? p?.id ?? "");
        const pnJids = [];
        const lidJids = [];
        for (const raw of rawParticipants) {
            const value = String(raw ?? "").trim();
            if (!value)
                continue;
            if (value.endsWith("@lid")) {
                if (!lidJids.includes(value))
                    lidJids.push(value);
                continue;
            }
            const digits = value.replace(/\D/g, "");
            if (!digits)
                continue;
            const pn = `${digits}@s.whatsapp.net`;
            if (!pnJids.includes(pn))
                pnJids.push(pn);
        }
        if (!pnJids.length && !lidJids.length) {
            throw new Error("startGroupCall() found no callable participants in the group");
        }
        for (const pn of pnJids) {
            try {
                await this.#sock.presenceSubscribe(pn);
            }
            catch { }
            try {
                const lid = await this.#signaling.resolveLid(pn);
                if (lid && !lidJids.includes(lid))
                    lidJids.push(lid);
            }
            catch { }
        }
        const deviceJids = [];
        for (const peer of [...lidJids, ...pnJids]) {
            try {
                const devices = await this.#signaling.discoverPeerDevices(peer);
                for (const d of devices)
                    if (!deviceJids.includes(d))
                        deviceJids.push(d);
            }
            catch { }
        }
        if (!deviceJids.length)
            deviceJids.push(...lidJids, ...pnJids);
        await this.#signaling.ensureSessionsForPeers(deviceJids);
        const callId = ("00" + randomBytes(16).toString("hex").slice(2)).toUpperCase();
        const call = new ActiveCall(callId, this.#engine, opts.durationMs ?? 120_000, {
            direction: "group-outbound",
            groupJid,
        });
        call._audioSource = opts.audioSource ?? "silence";
        this.#trackCall(call);
        this.emit("group-call-started", { callId, groupJid });
        this.#engine.startGroupCall({
            pnUserJids: pnJids,
            lidUserJids: lidJids,
            deviceJidsCsv: deviceJids.slice(0, 32),
            callId,
            useVideo: !!opts.useVideo,
            groupJid,
            chatName: opts.chatName ?? metadata?.subject ?? "",
        });
        return call;
    };
    /**
     * Join an inbound group call. The offer must still be pending — inspect them
     * with `getPendingCalls()` or listen for the `incoming-call` event.
     */
    joinGroupCall = async (callId, opts = {}) => {
        if (!this.#engine || !this.#signaling)
            throw new Error("Not connected. Call connect() first.");
        if (this.#activeCall)
            throw new Error("A call is already active.");
        const offer = this.#signaling.takePendingOffer(callId);
        if (!offer) {
            throw new Error(`No pending group offer for ${callId} (expired, joined, or unknown)`);
        }
        if (!offer.isGroupCall) {
            throw new Error(`Offer ${callId} is not a group call`);
        }
        const groupJid = offer.groupJid ?? "";
        const call = new ActiveCall(callId, this.#engine, opts.durationMs ?? 120_000, {
            direction: "group-inbound",
            from: offer.from,
            groupJid,
        });
        call._audioSource = opts.audioSource ?? "silence";
        this.#lastGroupJoin = {
            callId,
            callCreatorJid: offer.callCreator ?? "",
            initialPeerJid: offer.from,
            hasVideo: !!opts.hasVideo,
            groupJid,
            joinAndAccept: opts.joinAndAccept !== false,
            chatName: opts.chatName ?? "",
        };
        this.#trackCall(call);
        this.#engine.joinOngoingCall({ ...this.#lastGroupJoin });
        this.emit("group-call-joined", { callId, groupJid, from: offer.from });
        return call;
    };
    /** Rejoin the last group call after a drop. */
    rejoinGroupCall = async (overrides = {}) => {
        if (!this.#engine)
            throw new Error("Not connected. Call connect() first.");
        if (this.#activeCall)
            throw new Error("A call is already active.");
        if (!this.#lastGroupJoin)
            throw new Error("No previous group call to rejoin");
        const params = { ...this.#lastGroupJoin };
        const call = new ActiveCall(params.callId, this.#engine, overrides.durationMs ?? 120_000, {
            direction: "group-inbound",
            groupJid: params.groupJid,
        });
        call._audioSource = overrides.audioSource ?? "silence";
        this.#trackCall(call);
        this.#engine.joinOngoingCall(params);
        this.emit("group-call-rejoined", { callId: params.callId, groupJid: params.groupJid });
        return call;
    };
    /** Invite a phone number into the active group call. */
    inviteToGroupCall = async (phoneNumber, deviceJids = []) => {
        if (!this.#activeCall)
            throw new Error("No active call");
        const digits = String(phoneNumber).replace(/\D/g, "");
        if (!digits)
            return false;
        const pnJid = `${digits}@s.whatsapp.net`;
        let lid = "";
        try {
            lid = (await this.#signaling?.resolveLid(pnJid)) ?? "";
        }
        catch { }
        let devices = deviceJids;
        if (!devices.length) {
            try {
                devices = (await this.#signaling?.discoverPeerDevices(lid || pnJid)) ?? [];
            }
            catch { }
        }
        try {
            this.#engine.inviteToCall({
                invitedParticipantPnUserJid: pnJid,
                invitedParticipantLidUserJid: lid,
                deviceJids: devices,
            });
            return true;
        }
        catch {
            return false;
        }
    };
    /** Remove ("kick") a participant from the active group call. */
    removeGroupParticipant = (peerJid) => {
        if (!this.#activeCall || !this.#engine)
            throw new Error("No active call");
        try {
            this.#engine.removeCallParticipant(peerJid);
            return true;
        }
        catch {
            return false;
        }
    };
    /** Inbound offers (group or 1:1) still waiting to be joined. */
    getPendingCalls = () => this.#signaling?.listPendingOffers() ?? [];
    /** True while a call object exists (dialing, ringing or active). */
    isBusy = () => !!this.#activeCall;
    /** The current `ActiveCall`, or `null` when idle. */
    getActiveCall = () => this.#activeCall;
    /** @internal — register the active call and clear it when it ends. */
    #trackCall = (call) => {
        this.#activeCall = call;
        call.once("ended", (reason) => {
            if (this.#activeCall === call)
                this.#activeCall = null;
            this.emit("call-ended", { callId: call.callId, reason });
        });
    };
    /** @internal — inbound offer observer. */
    #handleIncomingCall = (info) => {
        this.emit("incoming-call", info);
        if (info.busy || info.ignored)
            return;
        if (info.isGroupCall && this.#config.autoJoinGroup) {
            void this.joinGroupCall(info.callId, {
                audioSource: this.#config.audioSource ?? "silence",
            }).catch(() => { });
        }
    };
    /** Tear down the WhatsApp socket and release resources. */
    disconnect = () => {
        this.#activeCall?._forceEnd("disconnect");
        this.#activeCall = null;
        this.#lastGroupJoin = null;
        this.#signaling?.dispose();
        this.#relay?.closeAll();
        this.#engine?.destroy();
        this.#sock?.end?.();
        this.#engine = null;
        this.#relay = null;
        this.#signaling = null;
        this.#sock = null;
    };
    // ─── private ──────────────────────────────────────────────────────────────
    #handleCallEvent = (eventType, eventData) => {
        if (eventType === 16 && eventData) {
            try {
                const parsed = JSON.parse(eventData);
                const info = parsed.call_info ?? parsed.callInfo ?? {};
                const callState = Number(info.call_state ?? info.callState ?? 0);
                this.#activeCall?._updateState(callState);
            }
            catch { }
        }
        else if (eventType === 156 && eventData) {
            try {
                const update = JSON.parse(eventData);
                this.#relay?.updateRelayList(update);
            }
            catch { }
        }
        else if (eventType === 2) {
            this.#activeCall?._forceEnd("remote_end");
        }
    };
    #handleAudioCaptureInit = (config) => {
        if (!this.#engine)
            return;
        this.#captureSampleRate = config.sampleRate || 16000;
        this.#captureChannels = config.channels || 1;
        this.#captureFramesPerChunk = config.framesPerChunk || 320;
        const chunkSamples = this.#captureFramesPerChunk * this.#captureChannels;
        this.#captureChunkBytes = chunkSamples * Float32Array.BYTES_PER_ELEMENT;
        this.#capturePtr = this.#engine.malloc(this.#captureChunkBytes);
    };
    #handleAudioCaptureStart = () => {
        if (!this.#engine || !this.#capturePtr)
            return;
        const audioSource = this.#activeCall?._audioSource ?? "silence";
        this.#feeder = new AudioFeeder(this.#captureSampleRate, this.#captureChannels, this.#captureFramesPerChunk, (chunk) => {
            if (this.#engine && this.#capturePtr)
                this.#engine.sendAudioData(chunk, this.#capturePtr);
        }, audioSource);
        this.#feeder.start();
    };
    #handleAudioCaptureStop = () => {
        this.#feeder?.stop();
        this.#feeder = null;
        if (this.#engine && this.#capturePtr) {
            try {
                this.#engine.free(this.#capturePtr);
            }
            catch { }
            this.#capturePtr = 0;
        }
    };
}
