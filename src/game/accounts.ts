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
}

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
});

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
    this.current = rec ? rec.profile : null;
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
    return (this.current = rec.profile);
  }

  guest() {
    this.current = this.read<Profile>(GUEST) ?? freshProfile("Player" + Math.floor(100 + Math.random() * 900), true);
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
    all[id] = { ...rec, profile: { ...freshProfile(rec.profile.name, false), ...rec.profile } };
    this.write(KEY, all);
    return rec.profile.name;
  }
}
