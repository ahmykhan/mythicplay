import type { DataConnection, Peer } from "peerjs";
import { openPeer } from "./net";
import type { FriendInviteData, FriendMsg, FriendPresenceState } from "./types";

/**
 * Friends: identity, presence and invites.
 *
 * There is no game server, so a friend is identified by a player tag
 * (`Name#CODE`, the code stored in the profile) and presence/invites travel
 * over the same public PeerJS broker as rooms. Each signed-in player runs a
 * presence peer under an ID derived from their tag; friends who have added
 * that tag can ping it to see whether they are in the menu, in a lobby
 * (joinable, with its room code) or in a match, and can push a room invite
 * straight to them.
 */

export interface FriendEntry {
  name: string;
  code: string;
}

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function makeFriendCode() {
  return Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
}

export function friendTag(name: string, code: string) {
  return `${name}#${code.toUpperCase()}`;
}

/** Case-insensitive map key for a friend / tag. */
export function friendKey(entry: { name: string; code: string }) {
  return `${entry.name.toLowerCase()}#${entry.code.toUpperCase()}`;
}

export function normalizeTag(raw: string) {
  try {
    const f = parseFriendTag(raw);
    return friendKey(f);
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** Parse `Name#CODE` (whitespace tolerant). Throws a player-readable error. */
export function parseFriendTag(raw: string): FriendEntry {
  const s = raw.trim().replace(/\s+/g, " ");
  const m = s.match(/^([A-Za-z0-9_-]{3,14})#([A-Za-z0-9]{4})$/);
  if (!m) throw new Error("Enter a full player tag like Name#ABCD — your friend sees theirs at the top of the Friends panel");
  const code = m[2].toUpperCase();
  if (![...code].every((c) => CODE_CHARS.includes(c))) throw new Error("That friend code has invalid characters");
  return { name: m[1], code };
}

/** Sanitise a stored friend entry; returns null for anything malformed. */
export function sanitizeFriend(raw: unknown): FriendEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<FriendEntry>;
  if (typeof r.name !== "string" || typeof r.code !== "string") return null;
  try {
    return parseFriendTag(`${r.name}#${r.code}`);
  } catch {
    return null;
  }
}

/** Link a friend can open to land on the join-room box with the code filled in. */
export function roomInviteLink(code: string) {
  const base = typeof location !== "undefined" ? location.href.split(/[?#]/)[0] : "";
  return `${base}?room=${code.toUpperCase()}`;
}

async function hashTag(norm: string) {
  try {
    if (crypto?.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* fall through to the simple hash */
  }
  let h = 0x811c9dc5;
  for (const ch of norm) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The stable PeerJS id a friend's presence peer listens on for this tag. */
export async function presencePeerId(tag: string) {
  return `lastzone-friend-${(await hashTag(normalizeTag(tag))).slice(0, 32)}`;
}

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));

export interface FriendPresence {
  name: string;
  state: FriendPresenceState;
  room: string | null;
}

export interface PresenceHandlers {
  getStatus: () => { state: FriendPresenceState; room: string | null };
  onInvite: (invite: FriendInviteData & { id: string }) => void;
  onInviteReply: (fromName: string, fromTag: string, accepted: boolean) => void;
}

const ROOM_RE = /^[A-Z0-9]{4}$/;

function validInvite(raw: unknown): (FriendInviteData & { id: string }) | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { id?: unknown; invite?: FriendInviteData };
  const inv = m.invite;
  if (typeof m.id !== "string" || !inv) return null;
  if (typeof inv.fromName !== "string" || !inv.fromName.trim() || inv.fromName.length > 20) return null;
  if (typeof inv.fromTag !== "string" || inv.fromTag.length > 30) return null;
  if (typeof inv.room !== "string" || !ROOM_RE.test(inv.room.toUpperCase())) return null;
  if (inv.mode !== "ffa" && inv.mode !== "team") return null;
  if (typeof inv.bots !== "number" || !Number.isFinite(inv.bots)) return null;
  return { id: m.id, fromName: inv.fromName, fromTag: inv.fromTag, room: inv.room.toUpperCase(), mode: inv.mode, bots: Math.max(0, Math.min(18, Math.round(inv.bots))) };
}

/**
 * One player's presence peer plus short-lived connections to friends'
 * presence peers for status checks and invites. Runs alongside any room
 * session (each PeerJS Peer is its own broker connection).
 */
export class PresenceService {
  private peer: Peer | null = null;
  private name = "";
  private tag = "";
  private handlers: PresenceHandlers | null = null;
  private readonly inviteConns = new Map<string, DataConnection>();
  /** bumped on stop/start so a slow connect finishing after disposal can't resurrect a ghost peer */
  private generation = 0;

  get ready() {
    return !!this.peer && !this.peer.destroyed && !!this.peer.id;
  }

  async start(tag: string, name: string, handlers: PresenceHandlers) {
    this.stop();
    const gen = this.generation;
    this.tag = tag;
    this.name = name;
    this.handlers = handlers;
    let peer: Peer;
    try {
      peer = await openPeer(await presencePeerId(tag));
    } catch (e) {
      // already online under this tag on another device — a shadow peer can
      // still ping/invite friends, it just can't be found by them
      if ((e as Error).message !== "unavailable-id") throw e;
      peer = await openPeer();
    }
    if (gen !== this.generation) {
      peer.destroy();
      return;
    }
    this.peer = peer;
    peer.on("connection", (conn) => this.handleConn(conn));
  }

  stop() {
    this.generation++;
    this.inviteConns.clear();
    this.peer?.destroy();
    this.peer = null;
  }

  private handleConn(conn: DataConnection) {
    const drop = () => {
      for (const [id, c] of this.inviteConns) if (c === conn) this.inviteConns.delete(id);
    };
    conn.on("data", (d) => {
      const msg = d as FriendMsg;
      if (!msg || typeof msg !== "object" || typeof (msg as { t?: unknown }).t !== "string") return;
      switch (msg.t) {
        case "f-ping": {
          if (typeof msg.name !== "string" || typeof msg.tag !== "string" || !this.handlers) return;
          const st = this.handlers.getStatus();
          void conn.send({ t: "f-status", name: this.name, tag: this.tag, state: st.state, room: st.state === "lobby" ? st.room : null } satisfies FriendMsg);
          break;
        }
        case "f-invite": {
          const invite = validInvite(msg);
          if (!invite || !this.handlers) return;
          this.inviteConns.set(invite.id, conn);
          this.handlers.onInvite(invite);
          break;
        }
        case "f-invite-reply":
          if (typeof msg.name === "string" && typeof msg.tag === "string") this.handlers?.onInviteReply(msg.name, msg.tag, msg.accepted === true);
          break;
      }
    });
    conn.on("close", drop);
    conn.on("error", drop);
  }

  /** Ask a friend where they are. Resolves null when they appear offline. */
  async ping(entry: FriendEntry): Promise<FriendPresence | null> {
    const peer = this.peer;
    if (!peer || peer.destroyed || !peer.id) return null;
    const targetTag = normalizeTag(friendTag(entry.name, entry.code));
    const target = await presencePeerId(friendTag(entry.name, entry.code));
    if (this.peer !== peer) return null;
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: FriendPresence | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          conn.close();
        } catch {
          /* already closed */
        }
        resolve(v);
      };
      const conn = peer.connect(target, { reliable: true, serialization: "json" });
      const timer = setTimeout(() => finish(null), 4000);
      conn.on("open", () => void conn.send({ t: "f-ping", name: this.name, tag: this.tag } satisfies FriendMsg));
      conn.on("data", (d) => {
        const msg = d as FriendMsg;
        if (msg?.t !== "f-status" || typeof msg.tag !== "string" || normalizeTag(msg.tag) !== targetTag) return;
        const state = msg.state === "lobby" || msg.state === "playing" ? msg.state : "menu";
        const room = state === "lobby" && typeof msg.room === "string" && ROOM_RE.test(msg.room.toUpperCase()) ? msg.room.toUpperCase() : null;
        finish({ name: typeof msg.name === "string" && msg.name ? msg.name : entry.name, state, room });
      });
      conn.on("error", () => finish(null));
      conn.on("close", () => finish(null));
    });
  }

  /** Push a room invite to a friend. Resolves true once they are connected. */
  async invite(entry: FriendEntry, invite: FriendInviteData): Promise<boolean> {
    const peer = this.peer;
    if (!peer || peer.destroyed || !peer.id) return false;
    const target = await presencePeerId(friendTag(entry.name, entry.code));
    if (this.peer !== peer) return false;
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      };
      const conn = peer.connect(target, { reliable: true, serialization: "json" });
      const timer = setTimeout(() => {
        try {
          conn.close();
        } catch {
          /* already closed */
        }
        finish(false);
      }, 6000);
      conn.on("open", () => {
        void conn.send({ t: "f-invite", id: newId(), invite } satisfies FriendMsg);
        // give the invite a moment to land before closing our side
        setTimeout(() => {
          try {
            conn.close();
          } catch {
            /* already closed */
          }
          finish(true);
        }, 350);
      });
      conn.on("error", () => finish(false));
    });
  }

  /** Answer an invite that arrived on `onInvite`, over its connection. */
  respond(inviteId: string, accepted: boolean) {
    const conn = this.inviteConns.get(inviteId);
    this.inviteConns.delete(inviteId);
    if (!conn?.open) return;
    void conn.send({ t: "f-invite-reply", id: inviteId, name: this.name, tag: this.tag, accepted } satisfies FriendMsg);
    setTimeout(() => {
      try {
        conn.close();
      } catch {
        /* already closed */
      }
    }, 300);
  }
}
