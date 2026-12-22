import { Peer, type DataConnection } from "peerjs";
import type { NetMsg } from "./types";

/**
 * Online rooms. The free public PeerJS broker introduces players to each other;
 * game traffic then flows over WebRTC in a star around the host.
 */
const PREFIX = "lastzone-v2-";
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const MAX_PLAYERS = 8;

const makeCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");

export function openPeer(id?: string): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id) : new Peer();
    const timer = setTimeout(() => fail("network"), 15000);
    const fail = (type: string) => {
      clearTimeout(timer);
      peer.destroy();
      reject(new Error(type === "unavailable-id" ? type : "Could not reach the matchmaking server"));
    };
    const onError = (e: { type: string }) => fail(e.type);
    peer.on("error", onError);
    peer.on("open", () => {
      clearTimeout(timer);
      peer.off("error", onError);
      peer.on("error", () => undefined);
      resolve(peer);
    });
    peer.on("disconnected", () => {
      if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.disconnected && peer.reconnect(), 2000);
    });
  });
}

export interface HostHandlers {
  /** return a reason to refuse a new player, or null to let them in */
  refuse: () => string | null;
  onMessage: (player: number, msg: NetMsg) => void;
  onLeave: (player: number) => void;
}

export class HostSession {
  private readonly conns = new Map<number, DataConnection>();
  readonly code: string;
  private readonly peer: Peer;

  private constructor(peer: Peer, code: string, h: HostHandlers) {
    this.peer = peer;
    this.code = code;
    peer.on("connection", (conn) => {
      let id = 0;
      conn.on("data", (data) => {
        const msg = data as NetMsg;
        if (id) {
          h.onMessage(id, msg);
          return;
        }
        if (msg.t !== "hello") return;
        const reason = this.conns.size >= MAX_PLAYERS - 1 ? "That room is full" : h.refuse();
        if (reason) {
          void conn.send({ t: "full", reason } satisfies NetMsg);
          setTimeout(() => conn.close(), 500);
          return;
        }
        id = 1;
        while (this.conns.has(id)) id++;
        this.conns.set(id, conn);
        this.send(id, { t: "welcome", id });
        h.onMessage(id, msg);
      });
      const leave = () => {
        if (id && this.conns.get(id) === conn) {
          this.conns.delete(id);
          h.onLeave(id);
        }
      };
      conn.on("close", leave);
      conn.on("error", leave);
      conn.on("iceStateChanged", (state) => (state === "failed" || state === "closed") && leave());
    });
  }

  static async create(h: HostHandlers) {
    for (let attempt = 0; ; attempt++) {
      const code = makeCode();
      try {
        return new HostSession(await openPeer(PREFIX + code.toLowerCase()), code, h);
      } catch (e) {
        if ((e as Error).message !== "unavailable-id" || attempt > 4) throw e;
      }
    }
  }

  /** the underlying PeerJS peer (for voice media calls) */
  get rawPeer(): Peer {
    return this.peer;
  }

  /** this host's own PeerJS id (`lastzone-v2-<code>`) */
  get ownId(): string {
    return this.peer.id;
  }

  /** PeerJS id of the client in a given slot, if connected */
  peerIdOf(id: number): string | undefined {
    return this.conns.get(id)?.peer;
  }

  send(id: number, msg: NetMsg) {
    const c = this.conns.get(id);
    if (c?.open) void c.send(msg);
  }

  broadcast(msg: NetMsg) {
    for (const c of this.conns.values()) if (c.open) void c.send(msg);
  }

  destroy() {
    this.conns.clear();
    this.peer.destroy();
  }
}

export class ClientSession {
  private readonly peer: Peer;
  private readonly conn: DataConnection;

  private constructor(peer: Peer, conn: DataConnection) {
    this.peer = peer;
    this.conn = conn;
  }

  static async join(code: string, onMessage: (msg: NetMsg) => void, onClose: () => void): Promise<ClientSession> {
    const peer = await openPeer();
    return new Promise((resolve, reject) => {
      const conn = peer.connect(PREFIX + code.trim().toLowerCase(), { reliable: true, serialization: "json" });
      let opened = false;
      const fail = (message: string) => {
        clearTimeout(timer);
        peer.destroy();
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail("Connection timed out — try another network"), 20000);
      peer.on("error", (e: { type: string }) => e.type === "peer-unavailable" && fail("Room not found — check the code"));
      conn.on("data", (d) => onMessage(d as NetMsg));
      conn.on("open", () => {
        opened = true;
        clearTimeout(timer);
        resolve(new ClientSession(peer, conn));
      });
      const closed = () => opened && onClose();
      conn.on("close", closed);
      conn.on("error", closed);
      conn.on("iceStateChanged", (s) => s === "failed" && closed());
    });
  }

  /** the underlying PeerJS peer (for voice media calls) */
  get rawPeer(): Peer {
    return this.peer;
  }

  /** this client's own PeerJS id */
  get ownId(): string {
    return this.peer.id;
  }

  send(msg: NetMsg) {
    if (this.conn.open) void this.conn.send(msg);
  }

  destroy() {
    this.peer.destroy();
  }
}
