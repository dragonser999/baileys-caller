/**
 * Example: start a group call.
 *
 *   npx tsx examples/group-call.mts <authDir> <groupJid> [audioSource] [participant...]
 *
 *   authDir       Path to a Baileys multi-file auth state (default: ./auth)
 *   groupJid      Group JID, e.g. "1203630XXXXXXXX@g.us" (required)
 *   audioSource   Path to MP3/WAV, or "silence" (default: silence)
 *   participant   Optional phone numbers / JIDs; omitted = every group member
 *
 * Environment:
 *   CALL_DURATION_MS  Auto-hangup after N ms (default: 60000)
 *
 * @author ShellTear
 */
import { VoipClient } from "../src/index.mjs";

const [, , authDir = "./auth", groupJid, audioSource = "silence", ...participants] =
  process.argv;
const durationMs = Number(process.env.CALL_DURATION_MS) || 60_000;

if (!groupJid) {
  console.error(
    "Usage: npx tsx examples/group-call.mts <authDir> <groupJid> [audioSource] [participant...]",
  );
  process.exit(1);
}

const client = new VoipClient({ authDir });

client.on("incoming-call", (info) => {
  if (info.isGroupCall) {
    console.log(`Incoming group call ${info.callId} in ${info.groupJid}`);
  }
});

console.log(`Connecting (auth: ${authDir})`);
await client.connect();
console.log(`Connected. Starting group call in ${groupJid}...`);

const call = await client.startGroupCall(groupJid, participants, {
  audioSource,
  durationMs,
});

call.on("ringing", () => console.log("Ringing"));
call.on("connected", () => console.log("Group call connected"));
call.on("ended", (reason) => console.log(`Call ended: ${reason}`));

console.log(`Call id=${call.callId}, auto-end in ${durationMs / 1000}s`);
await call.waitForEnd();

client.disconnect();
process.exit(0);
