import { friendKey, friendTag, makeFriendCode, parseFriendTag, sanitizeFriend, type FriendEntry } from "./friends";

/**
 * Player accounts stored on this device (there is no game server). Passwords are
 * salted and hashed, and a "save code" moves an account to another device.
 */
export interface Profile {
  name: string;
  guest: boolean;
  xp: number;
  /** highest campaign level unlocked */
  unlocked: number;
  best: number;
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  headshots: number;
  /** this player's public friend code — their tag is `name#friendCode` */
  friendCode: string;
  /** friends this player has added (by tag); travels with the save code */
  friends: FriendEntry[];
  /** shop currency earned from matches */
  coins: number;
  /** worn outfit / gun skin ids (see cosmetics.ts) */
  outfit: string;
  gunSkin: string;
  outfitsOwned: string[];
  gunSkinsOwned: string[];
}

export { friendTag };

interface Record_ {
  salt: string;
  hash: string;
  algo: "pbkdf2" | "fnv";
  profile: Profile;
}

const KEY = "lastzone.accounts.v1";
const SESSION = "lastzone.session.v1";
const GUEST = "lastzone.guest.v1";
const LEGACY_BEST = "lastzone.best.v1";

export const RANKS: [number, string][] = [
  [0, "Bronze"], [600, "Silver"], [1800, "Gold"], [4000, "Platinum"], [8000, "Diamond"], [14000, "Crown"], [24000, "Conqueror"],
];

export function rankOf(xp: number) {
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1][0]) i++;
  const floor = RANKS[i][0];
  const next = RANKS[i + 1]?.[0];
  return { name: RANKS[i][1], progress: next ? (xp - floor) / (next - floor) : 1, next };
}

const freshProfile = (name: string, guest: boolean): Profile => ({
  name, guest, xp: 0, unlocked: 1, best: 0, matches: 0, wins: 0, kills: 0, deaths: 0, headshots: 0,
  friendCode: makeFriendCode(), friends: [],
  coins: 100, outfit: "recruit", gunSkin: "standard",
  outfitsOwned: ["recruit", "nightops"], gunSkinsOwned: ["standard"],
});

/** Fill in fields older saved profiles don't have yet (friend code/list). */
export function normalizeProfile(p: Profile): Profile {
  const seen = new Set<string>();
  const friends: FriendEntry[] = [];
  for (const raw of Array.isArray(p.friends) ? p.friends : []) {
    const f = sanitizeFriend(raw);
    if (!f || seen.has(friendKey(f))) continue;
    seen.add(friendKey(f));
    friends.push(f);
  }
  const code = typeof p.friendCode === "string" && sanitizeFriend({ name: "x".repeat(3), code: p.friendCode }) ? p.friendCode.toUpperCase() : makeFriendCode();
  const ownedList = (raw: unknown, defaults: string[]) => {
    const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && /^[a-z0-9]+$/.test(x)) : [];
    return [...new Set([...defaults, ...list])];
  };
  const coins = typeof p.coins === "number" && Number.isFinite(p.coins) && p.coins >= 0 ? Math.floor(p.coins) : 100;
  return {
    ...freshProfile(p.name, p.guest), ...p, friendCode: code, friends, coins,
    outfit: typeof p.outfit === "string" && p.outfit ? p.outfit : "recruit",
    gunSkin: typeof p.gunSkin === "string" && p.gunSkin ? p.gunSkin : "standard",
    outfitsOwned: ownedList(p.outfitsOwned, ["recruit", "nightops"]),
    gunSkinsOwned: ownedList(p.gunSkinsOwned, ["standard"]),
  };
}

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string, algo: Record_["algo"]) {
  if (algo === "pbkdf2") {
    if (!crypto.subtle) throw new Error("This browser can't open that account here (needs HTTPS)");
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    return toHex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: enc.encode(salt), iterations: 120000, hash: "SHA-256" }, key, 256));
  }
  let h = 0x811c9dc5;
  for (let round = 0; round < 3000; round++) {
    for (const ch of salt + password) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export class Accounts {
  /** false when the browser blocks storage, so progress only lasts for this visit */
  readonly persistent: boolean;
  current: Profile | null = null;
  private readonly memory = new Map<string, string>();

  constructor() {
    let ok = false;
    try {
      localStorage.setItem("lastzone.probe", "1");
      localStorage.removeItem("lastzone.probe");
      ok = true;
    } catch {
      /* sandboxed or private */
    }
    this.persistent = ok;
  }

  private read<T>(key: string): T | null {
    try {
      const raw = this.persistent ? localStorage.getItem(key) : (this.memory.get(key) ?? null);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: unknown) {
    try {
      const raw = JSON.stringify(value);
      if (this.persistent) localStorage.setItem(key, raw);
      else this.memory.set(key, raw);
    } catch {
      /* storage full */
    }
  }

  private all() {
    return this.read<Record<string, Record_>>(KEY) ?? {};
  }

  restore() {
    const id = this.read<string>(SESSION);
    if (id === "~guest") return this.guest();
    const rec = id ? this.all()[id] : undefined;
    this.current = rec ? normalizeProfile(rec.profile) : null;
    if (this.current) this.save(this.current); // persist migrated friend code/list
    return this.current;
  }

  private validate(name: string, password: string) {
    if (!/^[A-Za-z0-9_-]{3,14}$/.test(name)) throw new Error("Name: 3–14 letters, numbers, _ or -");
    if (password.length < 4) throw new Error("Password needs at least 4 characters");
  }

  async register(name: string, password: string) {
    this.validate(name, password);
    const all = this.all();
    const id = name.toLowerCase();
    if (all[id]) throw new Error("That name already exists on this device");
    const salt = toHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const algo = crypto.subtle ? "pbkdf2" : "fnv";
    const profile = freshProfile(name, false);
    // carry over the best score from before accounts existed
    if (!Object.keys(all).length) {
      const old = this.read<{ score: number; level: number }>(LEGACY_BEST);
      if (old) {
        profile.best = old.score || 0;
        profile.unlocked = Math.max(1, old.level || 1);
      }
    }
    all[id] = { salt, algo, hash: await hashPassword(password, salt, algo), profile };
    this.write(KEY, all);
    this.write(SESSION, id);
    return (this.current = profile);
  }

  async login(name: string, password: string) {
    const rec = this.all()[name.toLowerCase()];
    if (!rec || rec.hash !== (await hashPassword(password, rec.salt, rec.algo))) throw new Error("Wrong name or password");
    this.write(SESSION, name.toLowerCase());
    this.current = normalizeProfile(rec.profile);
    this.save(this.current); // persist migrated friend code/list
    return this.current;
  }

  guest() {
    const stored = this.read<Profile>(GUEST);
    this.current = stored ? normalizeProfile(stored) : freshProfile("Player" + Math.floor(100 + Math.random() * 900), true);
    this.write(GUEST, this.current);
    this.write(SESSION, "~guest");
    return this.current;
  }

  logout() {
    this.current = null;
    this.write(SESSION, "");
  }

  save(profile: Profile) {
    this.current = profile;
    if (profile.guest) {
      this.write(GUEST, profile);
      return;
    }
    const all = this.all();
    const rec = all[profile.name.toLowerCase()];
    if (rec) {
      rec.profile = profile;
      this.write(KEY, all);
    }
  }

  /** This player's shareable tag, e.g. `SgtSalt#7KQX`. */
  myTag() {
    return this.current ? friendTag(this.current.name, this.current.friendCode) : "";
  }

  addFriend(rawTag: string): Profile {
    const p = this.current;
    if (!p) throw new Error("Log in first");
    const entry = parseFriendTag(rawTag);
    if (entry.name.toLowerCase() === p.name.toLowerCase() && entry.code === p.friendCode.toUpperCase()) throw new Error("That's your own tag");
    if (p.friends.some((f) => friendKey(f) === friendKey(entry))) throw new Error("That player is already in your friends list");
    p.friends = [...p.friends, entry];
    this.save(p);
    return p;
  }

  removeFriend(entry: FriendEntry): Profile {
    const p = this.current;
    if (!p) throw new Error("Log in first");
    p.friends = p.friends.filter((f) => friendKey(f) !== friendKey(entry));
    this.save(p);
    return p;
  }

  exportCode() {
    const p = this.current;
    if (!p || p.guest) return "";
    const rec = this.all()[p.name.toLowerCase()];
    return rec ? "LZ1." + btoa(JSON.stringify(rec)) : "";
  }

  /** Adds an account from a save code; the player then logs in with its password. */
  importCode(code: string) {
    let rec: Record_;
    try {
      rec = JSON.parse(atob(code.trim().replace(/^LZ1\./, ""))) as Record_;
      if (!rec.hash || !rec.salt || !rec.profile?.name) throw new Error();
    } catch {
      throw new Error("That save code isn't valid");
    }
    const all = this.all();
    const id = rec.profile.name.toLowerCase();
    if (all[id] && all[id].hash !== rec.hash) throw new Error("A different account with that name is already here");
    all[id] = { ...rec, profile: normalizeProfile(rec.profile) };
    this.write(KEY, all);
    return rec.profile.name;
  }
}
