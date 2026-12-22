import type { MediaConnection, Peer } from "peerjs";

export type VoiceChannel = "all" | "team";

export interface VoiceRosterPeer {
  slot: number;
  pid: string;
  name: string;
  team: number;
}

export interface VoicePeerView {
  slot: number;
  name: string;
  team: number;
  speaking: boolean;
  muted: boolean;
  connected: boolean;
}

export interface VoiceSnap {
  micOn: boolean;
  micError: string | null;
  channel: VoiceChannel;
  talking: boolean;
  peers: VoicePeerView[];
}

interface CallEntry {
  call: MediaConnection;
  sendTrack: MediaStreamTrack | null;
  el: HTMLAudioElement | null;
  remote: MediaStream | null;
  analyser: AnalyserNode | null;
}

const SPEAK_RMS = 0.02;

/**
 * Voice chat over the same PeerJS peer used for the match.
 *
 * The data netcode is a star around the host, but media calls mesh directly
 * peer-to-peer: the host shares everyone's peer ids in the lobby broadcast,
 * and for each pair the lexicographically smaller peer id places the call.
 *
 * Two channels:
 *  - "all"  — the whole room hears you (and you hear everyone)
 *  - "team" — only your team (same team number in the match setup; in the
 *             lobby everyone is team 0, so team == all before the start)
 *
 * Gating is two-sided: your cloned mic track is enabled only while you are
 * talking on a channel the peer belongs to, and each received stream plays
 * at volume 0 when it is outside your channel or locally muted.
 */
export class VoiceChat {
  readonly supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  private readonly peer: Peer;
  private readonly emit: (s: VoiceSnap) => void;
  private readonly onCall = (call: MediaConnection) => this.incoming(call);

  private roster = new Map<number, VoiceRosterPeer>(); // by slot
  private byPid = new Map<string, VoiceRosterPeer>();
  private mySlot = -1;
  private myTeam = 0;

  private localStream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private localAnalyser: AnalyserNode | null = null;

  private readonly calls = new Map<string, CallEntry>(); // by remote pid
  private readonly mutedSlots = new Set<number>();
  private readonly speaking = new Set<number>();

  private channel: VoiceChannel = "all";
  private talking = false;
  private micError: string | null = null;
  private meter: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  constructor(peer: Peer, emit: (s: VoiceSnap) => void) {
    this.peer = peer;
    this.emit = emit;
    peer.on("call", this.onCall);
  }

  /* ------------------------------------------------------------ roster */

  setRoster(peers: VoiceRosterPeer[], mySlot: number) {
    this.mySlot = mySlot;
    this.roster = new Map(peers.map((p) => [p.slot, p]));
    this.byPid = new Map(peers.map((p) => [p.pid, p]));
    this.myTeam = peers.find((p) => p.slot === mySlot)?.team ?? 0;
    // drop calls to peers who left the room
    for (const [pid, e] of this.calls) {
      if (pid === this.peer.id || (this.byPid.has(pid) && this.byPid.get(pid)!.slot !== mySlot)) continue;
      if (!this.byPid.has(pid)) this.closeEntry(pid, e);
    }
    this.ensureCalls();
    this.applyGates();
    this.publish();
  }

  /* ------------------------------------------------------------- mic */

  get micOn() {
    return this.localStream !== null;
  }

  async startMic() {
    if (this.destroyed) return;
    if (!this.supported) {
      this.micError = "Voice needs a browser with microphone support (HTTPS)";
      this.publish();
      return;
    }
    if (this.localStream) return;
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.micError = null;
      this.ensureCtx();
      if (this.localStream) {
        const src = this.ctx!.createMediaStreamSource(this.localStream);
        this.localAnalyser = this.ctx!.createAnalyser();
        this.localAnalyser.fftSize = 512;
        src.connect(this.localAnalyser);
      }
      // fresh calls so everyone receives our real mic track (was silence)
      this.rebuildCalls();
      this.startMeter();
      this.publish();
    } catch (e) {
      const err = e as Error;
      this.micError =
        err.name === "NotAllowedError" || err.name === "PermissionDeniedError"
          ? "Microphone blocked — allow access in the browser"
          : "Could not open the microphone";
      this.publish();
    }
  }

  stopMic() {
    if (!this.localStream) return;
    this.localStream.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    this.localAnalyser = null;
    this.speaking.delete(this.mySlot);
    this.rebuildCalls();
    this.publish();
  }

  /* ---------------------------------------------------------- controls */

  setChannel(ch: VoiceChannel) {
    if (this.channel === ch) return;
    this.channel = ch;
    this.applyGates();
    this.publish();
  }

  get currentChannel() {
    return this.channel;
  }

  setTalking(v: boolean) {
    if (this.talking === v) return;
    this.talking = v;
    this.applyGates();
    this.publish();
  }

  setMuted(slot: number, muted: boolean) {
    if (muted) this.mutedSlots.add(slot);
    else this.mutedSlots.delete(slot);
    this.applyGates();
    this.publish();
  }

  destroy() {
    this.destroyed = true;
    this.peer.off("call", this.onCall);
    for (const [pid, e] of [...this.calls]) this.closeEntry(pid, e);
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    if (this.meter) clearInterval(this.meter);
    this.meter = null;
    void this.ctx?.close().catch(() => undefined);
  }

  /* ------------------------------------------------------------ calls */

  private ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => undefined);
  }

  /** A fresh stream to send to one peer: a cloned mic track, or silence. */
  private sendStreamFor(): { stream: MediaStream; track: MediaStreamTrack | null } {
    if (!this.localStream) return { stream: new MediaStream(), track: null };
    const stream = this.localStream.clone();
    return { stream, track: stream.getAudioTracks()[0] ?? null };
  }

  private ensureCalls() {
    const mine = this.peer.id;
    for (const p of this.roster.values()) {
      if (p.slot === this.mySlot || p.pid === mine || this.calls.has(p.pid)) continue;
      if (mine < p.pid) this.placeCall(p); // smaller peer id dials — no duplicates
    }
  }

  private placeCall(p: VoiceRosterPeer) {
    const { stream, track } = this.sendStreamFor();
    let call: MediaConnection;
    try {
      call = this.peer.call(p.pid, stream, { metadata: { slot: this.mySlot, name: p.name } });
    } catch {
      track?.stop();
      return;
    }
    const entry: CallEntry = { call, sendTrack: track, el: null, remote: null, analyser: null };
    this.calls.set(p.pid, entry);
    this.wire(p.pid, entry);
    this.applyGates();
  }

  private incoming(call: MediaConnection) {
    const pid = call.peer;
    if (this.calls.has(pid)) {
      // we already dialed this peer — don't double up
      try {
        call.close();
      } catch {
        /* already gone */
      }
      return;
    }
    const { stream, track } = this.sendStreamFor();
    try {
      call.answer(stream);
    } catch {
      track?.stop();
      return;
    }
    const entry: CallEntry = { call, sendTrack: track, el: null, remote: null, analyser: null };
    this.calls.set(pid, entry);
    this.wire(pid, entry);
    this.applyGates();
    this.publish();
  }

  private wire(pid: string, entry: CallEntry) {
    const { call } = entry;
    call.on("stream", (remote) => {
      entry.remote = remote;
      this.ensureCtx();
      if (this.ctx) {
        try {
          const src = this.ctx.createMediaStreamSource(remote);
          entry.analyser = this.ctx.createAnalyser();
          entry.analyser.fftSize = 512;
          src.connect(entry.analyser);
          this.startMeter();
        } catch {
          /* metering is best-effort */
        }
      }
      const el = document.createElement("audio");
      el.autoplay = true;
      el.srcObject = remote;
      el.style.display = "none";
      document.body.appendChild(el);
      entry.el = el;
      void el.play().catch(() => undefined);
      this.applyGates();
      this.publish();
    });
    const gone = () => {
      if (this.calls.get(pid) === entry) {
        this.closeEntry(pid, entry);
        this.publish();
      }
    };
    call.on("close", gone);
    call.on("error", gone);
  }

  private closeEntry(pid: string, e: CallEntry) {
    this.calls.delete(pid);
    try {
      e.call.close();
    } catch {
      /* gone already */
    }
    e.sendTrack?.stop();
    e.el?.remove();
    const slot = this.byPid.get(pid)?.slot;
    if (slot !== undefined) this.speaking.delete(slot);
  }

  private rebuildCalls() {
    for (const [pid, e] of [...this.calls]) this.closeEntry(pid, e);
    this.ensureCalls();
    this.applyGates();
  }

  /* ------------------------------------------------------------ gating */

  private peerHeardByMe(p: VoiceRosterPeer): boolean {
    return this.channel === "all" || p.team === this.myTeam;
  }

  private applyGates() {
    for (const [pid, e] of this.calls) {
      const p = this.byPid.get(pid);
      if (e.sendTrack) {
        const teamOk = !p || this.channel === "all" || p.team === this.myTeam;
        e.sendTrack.enabled = this.talking && teamOk;
      }
      if (e.el) {
        const slot = p?.slot;
        const muted = slot !== undefined && this.mutedSlots.has(slot);
        const channelOk = !p || this.peerHeardByMe(p);
        e.el.volume = muted || !channelOk ? 0 : 1;
      }
    }
  }

  /* ----------------------------------------------------------- metering */

  private startMeter() {
    if (this.meter || this.destroyed) return;
    this.meter = setInterval(() => this.sampleLevels(), 120);
  }

  private levelOf(an: AnalyserNode | null): number {
    if (!an) return 0;
    const data = new Uint8Array(an.fftSize);
    an.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / data.length);
  }

  private sampleLevels() {
    if (this.destroyed) return;
    let changed = false;
    const setSpeaking = (slot: number, on: boolean) => {
      if (on === this.speaking.has(slot)) return;
      if (on) this.speaking.add(slot);
      else this.speaking.delete(slot);
      changed = true;
    };
    if (this.localStream) setSpeaking(this.mySlot, this.talking && this.levelOf(this.localAnalyser) > SPEAK_RMS);
    else if (this.speaking.has(this.mySlot)) setSpeaking(this.mySlot, false);
    for (const [pid, e] of this.calls) {
      const slot = this.byPid.get(pid)?.slot;
      if (slot === undefined) continue;
      setSpeaking(slot, this.levelOf(e.analyser) > SPEAK_RMS);
    }
    if (changed) this.publish();
  }

  /* ---------------------------------------------------------- snapshot */

  private publish() {
    if (this.destroyed) return;
    const peers: VoicePeerView[] = [...this.roster.values()].map((p) => ({
      slot: p.slot,
      name: p.name,
      team: p.team,
      speaking: this.speaking.has(p.slot),
      muted: this.mutedSlots.has(p.slot),
      connected: p.slot === this.mySlot ? this.micOn : this.calls.has(p.pid),
    }));
    this.emit({
      micOn: this.micOn,
      micError: this.micError,
      channel: this.channel,
      talking: this.talking,
      peers,
    });
  }
}
