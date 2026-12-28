import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { rankOf, type Profile } from "../game/accounts";
import { GUN_SKINS, OUTFITS, isGunSkinOwned, isOutfitOwned, unlockLabel } from "../game/cosmetics";
import { friendTag, roomInviteLink } from "../game/friends";
import { damageAt, effectiveDef, getLevel, OPTICS, OPTIC_ORDER, opticLegal, WEAPONS, WEAPON_ORDER, type WeaponDef, type WeaponId } from "../game/config";
import { META_PRESETS, PERK_SLOT1, PERK_SLOT2, PERK_SLOT3, applyCustomSlot, applyPreset, saveCustomSlot, syncLoadout, type WeaponAttachments } from "../game/loadout";
import { FIELD_INFO, FIELD_KINDS } from "../game/fieldUpgrades";
import type { Game } from "../game/engine";
import { MAX_PLAYERS } from "../game/net";
import type { FriendView, HudState, Results, Toast as ToastData } from "../game/store";
import type { Loadout } from "../game/loadout";
import type { LethalId, Perk1, Perk2, Perk3, TacticalId } from "../game/types";
import { BIND_CATEGORIES, BIND_DEFS, bindLabel, bindingLabel, findBindingConflict, getBinding, onBindingsChanged, resetBindings, setBinding } from "../game/keybinds";
import { cn } from "../utils/cn";
import { Icon, WeaponIcon } from "./Icons";

function Button({ children, onClick, primary, className }: { children: ReactNode; onClick: () => void; primary?: boolean; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "pointer-events-auto rounded-sm px-6 py-2 font-display text-2xl tracking-wider transition active:scale-95 short:py-1 short:text-xl",
        primary ? "bg-pubg text-neutral-900 shadow-[0_4px_0_#9a6b00] hover:bg-[#ffbb1c]" : "border border-white/30 bg-black/55 text-white hover:bg-white/15",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.code === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm">
      <div className="max-h-full w-full max-w-2xl overflow-y-auto border-t-4 border-pubg bg-[#171b1f] p-5 shadow-2xl short:p-3">
        <div className="mb-3 flex items-center justify-between short:mb-1">
          <h2 className="font-display text-3xl tracking-wide short:text-2xl">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-sm border border-white/25 px-3 py-1 text-sm font-bold hover:bg-white/10">
            CLOSE ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Toggle({ label, value, on, off, onChange }: { label: string; value: boolean; on: string; off: string; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="font-bold">{label}</span>
      <div className="flex overflow-hidden rounded-sm border border-white/25 text-sm font-bold">
        {[true, false].map((v) => (
          <button
            key={String(v)}
            type="button"
            onClick={() => onChange(v)}
            className={cn("w-20 py-1", value === v ? "bg-pubg text-neutral-900" : "bg-black/40 text-white/70")}
          >
            {v ? on : off}
          </button>
        ))}
      </div>
    </div>
  );
}

function VolSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="font-bold">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-36 accent-[#f2a900]"
        />
        <span className="w-10 text-right text-sm tabular-nums">{Math.round(value * 100)}%</span>
      </span>
    </label>
  );
}

function KeybindPanel() {
  const [, setVer] = useState(0);
  const [captureId, setCaptureId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ id: string; code: string; other: string } | null>(null);

  useEffect(() => onBindingsChanged(() => setVer((v) => v + 1)), []);

  // while capturing, the next key or mouse button becomes the new binding
  useEffect(() => {
    if (!captureId) return;
    const apply = (code: string) => {
      const other = findBindingConflict(captureId, code);
      setCaptureId(null);
      if (other) setConflict({ id: captureId, code, other });
      else setBinding(captureId, code);
    };
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") setCaptureId(null); // ESC cancels (it stays the fixed pause key)
      else apply(e.code);
    };
    const onMouse = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      apply(`mouse${e.button}`);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onMouse, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onMouse, true);
    };
  }, [captureId]);

  const swapConflict = () => {
    if (!conflict) return;
    setBinding(conflict.other, getBinding(conflict.id));
    setBinding(conflict.id, conflict.code);
    setConflict(null);
  };
  const labelOf = (id: string) => BIND_DEFS.find((d) => d.id === id)?.label ?? id;
  const miniBtn = "pointer-events-auto rounded-sm border border-white/30 bg-black/55 px-2 py-0.5 text-[11px] font-bold tracking-wider text-white transition hover:bg-white/15 active:scale-95";

  return (
    <div className="space-y-3">
      <p className="text-xs font-semibold text-white/50">Click a binding, then press any key or mouse button. ESC cancels. Changes apply instantly and are saved.</p>
      {BIND_CATEGORIES.map((cat) => (
        <div key={cat}>
          <div className="mb-1 mt-2 font-display text-sm tracking-widest text-pubg">{cat.toUpperCase()}</div>
          {BIND_DEFS.filter((d) => d.category === cat).map((d) => (
            <div key={d.id}>
              <div className="flex items-center justify-between gap-3 border-b border-white/5 py-1">
                <span className="text-sm font-bold text-white/85">
                  {d.label}
                  {d.hint && <span className="block text-[10px] font-semibold text-white/40">{d.hint}</span>}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConflict(null);
                    setCaptureId(captureId === d.id ? null : d.id);
                  }}
                  className={cn(
                    "pointer-events-auto min-w-28 rounded-sm border px-3 py-1 text-center font-display text-base tracking-wider transition active:scale-95",
                    captureId === d.id ? "animate-pulse border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white hover:bg-white/15",
                  )}
                >
                  {captureId === d.id ? "PRESS KEY…" : bindingLabel(getBinding(d.id))}
                </button>
              </div>
              {conflict && conflict.id === d.id && (
                <div className="flex items-center gap-2 bg-amber-500/15 px-2 py-1.5 text-xs font-bold text-amber-200">
                  <span className="flex-1">
                    {bindingLabel(conflict.code)} is already bound to {labelOf(conflict.other)}. Swap the two?
                  </span>
                  <button type="button" onClick={swapConflict} className={miniBtn}>SWAP</button>
                  <button type="button" onClick={() => setConflict(null)} className={miniBtn}>CANCEL</button>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 pt-1">
        <p className="text-[11px] font-semibold leading-snug text-white/45">
          Fixed keys: ESC pause · mouse wheel cycles weapons · Ctrl+1–4 vehicle seats · middle mouse optic/ping · side buttons melee · 7/8/9 buy quick-select
        </p>
        <button
          type="button"
          onClick={() => {
            setConflict(null);
            setCaptureId(null);
            resetBindings();
          }}
          className={cn(miniBtn, "!px-3 !py-1 !text-xs shrink-0")}
        >
          RESET DEFAULTS
        </button>
      </div>
    </div>
  );
}

function SettingsPanel({ game, hud }: { game: Game; hud: HudState }) {
  const s = hud.settings;
  return (
    <div className="space-y-3 short:space-y-2">
      <label className="flex items-center justify-between gap-4">
        <span className="font-bold">Look sensitivity</span>
        <span className="flex items-center gap-2">
          <input
            type="range"
            min={0.3}
            max={2.5}
            step={0.1}
            value={s.sensitivity}
            onChange={(e) => game.updateSettings({ sensitivity: Number(e.target.value) })}
            className="w-36 accent-[#f2a900]"
          />
          <span className="w-8 text-right text-sm tabular-nums">{s.sensitivity.toFixed(1)}</span>
        </span>
      </label>
      <Toggle label="Sound" value={s.sound} on="ON" off="OFF" onChange={(v) => game.updateSettings({ sound: v })} />
      <VolSlider label="Master volume" value={s.volMaster} onChange={(v) => game.updateSettings({ volMaster: v })} />
      <VolSlider label="Effects volume" value={s.volSfx} onChange={(v) => game.updateSettings({ volSfx: v })} />
      <VolSlider label="Vehicle volume" value={s.volVeh} onChange={(v) => game.updateSettings({ volVeh: v })} />
      <Toggle label="Audio preset" value={s.audioPreset === "boost_high"} on="BOOST HIGH" off="BALANCED" onChange={(v) => game.updateSettings({ audioPreset: v ? "boost_high" : "balanced" })} />
      <Toggle label="Muted (0)" value={s.muted} on="ON" off="OFF" onChange={(v) => game.updateSettings({ muted: v })} />
      <Toggle label="Touch auto-fire" value={s.autoFire} on="ON" off="OFF" onChange={(v) => game.updateSettings({ autoFire: v })} />
      <Toggle label="Shift-lock sprint" value={s.sprintLock} on="ON" off="OFF" onChange={(v) => game.updateSettings({ sprintLock: v })} />
      <Toggle label="Auto tactical sprint" value={s.autoTac} on="ON" off="OFF" onChange={(v) => game.updateSettings({ autoTac: v })} />
      <Toggle label="Open microphone" value={s.openMic} on="ON" off="OFF" onChange={(v) => game.updateSettings({ openMic: v })} />
      <div className="flex items-center justify-between gap-4">
        <span className="font-bold">Graphics quality</span>
        <div className="flex overflow-hidden rounded-sm border border-white/25 text-sm font-bold">
          {(["high", "medium", "low"] as const).map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => game.updateSettings({ graphicsQuality: q })}
              className={cn("w-20 py-1 uppercase", s.graphicsQuality === q ? "bg-pubg text-neutral-900" : "bg-black/40 text-white/70")}
            >
              {q}
            </button>
          ))}
        </div>
      </div>
      <Toggle label="Performance HUD (F3)" value={s.perfHud} on="ON" off="OFF" onChange={(v) => game.updateSettings({ perfHud: v })} />
      <Toggle label="Detailed 3D models" value={s.models} on="ON" off="OFF" onChange={(v) => game.updateSettings({ models: v })} />
      <Toggle label="BR format (local)" value={s.brMode === "duos"} on="DUOS" off="SOLOS" onChange={(v) => game.updateSettings({ brMode: v ? "duos" : "solos" })} />
      <div className="grid grid-cols-[1fr_auto] items-center gap-3 py-1">
        <span className="text-sm text-white/80">Bot difficulty</span>
        <span className="flex gap-1">
          {(["casual", "tactical", "veteran"] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => game.updateSettings({ botDifficulty: d })}
              className={cn("rounded-sm border px-2 py-1 text-xs font-bold", s.botDifficulty === d ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
            >
              {d.toUpperCase()}
            </button>
          ))}
        </span>
      </div>
      <Toggle label="Resurgence (12s early redeploy)" value={s.resurgence} on="ON" off="OFF" onChange={(v) => game.updateSettings({ resurgence: v })} />
      <Toggle label="Sixth Sense Alerts" value={s.sixthSense} on="ON" off="OFF" onChange={(v) => game.updateSettings({ sixthSense: v })} />
      <Toggle label="Visual preset" value={s.visual !== "bright"} on="TACTICAL GRITTY" off="CLASSIC BRIGHT" onChange={(v) => game.updateSettings({ visual: v ? "gritty" : "bright" })} />
      <Toggle label="Quick drop (skip cargo intro)" value={s.quickDrop} on="ON" off="OFF" onChange={(v) => game.updateSettings({ quickDrop: v })} />
    </div>
  );
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen?.();
  else void document.documentElement.requestFullscreen?.().catch(() => undefined);
}

const KEYBOARD_CATS: [string, [string, string][]][] = [
  [
    "Move & look",
    [
      ["W A S D", "Move · steer a skydive · drive"],
      ["Mouse", "Look and aim"],
      ["Shift", "Sprint (tap to lock sprint on)"],
      ["C / Ctrl", "Crouch / go prone"],
      ["Shift + C", "Slide (while sprinting)"],
      ["Space", "Jump · mantle low walls · open chute · detach zipline"],
      ["Alt / E (hold)", "Peek left / right"],
    ],
  ],
  [
    "Combat",
    [
      ["Left click / J", "Fire"],
      ["Right click / K", "Aim down sights / scope"],
      ["R", "Reload"],
      ["V / side mouse", "Melee — gun-butt combo / blade slash"],
      ["1 · 2 / Wheel", "Switch weapon"],
      ["5", "Killstreak — or cycle optic if none equipped"],
      ["T / Middle mouse (ADS)", "Optic mode — cant roll · flip magnifier · thermal · 6x/11x · range zero"],
      ["Shift (while scoped 6x+)", "Hold breath — steady aim up to 4.5s"],
      ["B (while Ballistic scoped)", "Lock rangefinder zero — red drop dot compensates"],
      ["I", "Inspect weapon"],
    ],
  ],
  [
    "Interact & traverse",
    [
      ["F", "Use — doors · supply crates · ziplines & ascenders · balloons"],
      ["F (at train)", "Sound horn · brake lever · refill ammo"],
      ["Middle mouse", "Ping (double-tap an enemy = danger ping)"],
    ],
  ],
  [
    "Vehicle & train",
    [
      ["E", "Drive — climb into the driver's seat / get out"],
      ["F", "Ride — climb in as a passenger"],
      ["Tab (in vehicle)", "Switch seat"],
      ["Ctrl + 1–4", "Jump straight to that seat"],
      ["Shift (driving)", "Boost"],
    ],
  ],
  [
    "Gear & equipment",
    [
      ["G / Q", "Hold to prime + aim lethal/tactical, release to throw (frag cooks 4s; 1/2/R cancels the draw)"],
      ["H", "Use medkit"],
      ["4", "Use armor plate"],
      ["B", "Stim — speed & HP surge"],
      ["X", "Field upgrade — Silent Step / Interceptor Pod / Munitions Crate"],
      ["N", "Deploy trophy defense"],
      ["U", "Call in UAV (charge)"],
      ["6", "Buy Station menu"],
      ["7 · 8 · 9", "Quick-buy health / armor / ammo"],
      ["0", "Mute audio"],
    ],
  ],
  [
    "Squad & system",
    [
      ["Z (hold) / Y", "Voice chat (push-to-talk) / switch ALL ↔ TEAM channel"],
      ["Tab (on foot)", "Inventory & squad status"],
      ["M", "Full map"],
      ["P / Esc", "Pause & settings"],
    ],
  ],
];

const TOUCH: [string, string][] = [
  ["Left stick", "Move — push far up to sprint"],
  ["Drag the screen", "Look around"],
  ["Bullet buttons", "Shoot (drag while holding to aim)"],
  ["Scope", "Aim down sights"],
  ["Curved arrows", "Peek left / right"],
  ["Jump · Crouch · Prone", "Dodge and take cover"],
  ["Grenade", "Throw (tap the card to swap type)"],
  ["Car button", "Enter or leave a buggy"],
  ["Weapon cards · Minimap", "Switch weapon · open map"],
];

function HowToPlay() {
  const table = (title: string, rows: [string, string][]) => (
    <div>
      <h3 className="mb-1 font-display text-xl text-pubg">{title}</h3>
      <dl className="space-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[118px_1fr] items-baseline gap-3 border-b border-white/10 pb-1">
            <dt className="whitespace-nowrap font-bold text-white">{k}</dt>
            <dd className="text-white/70">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
  return (
    <>
      <p className="mb-3 text-sm text-white/80">
        Jump from the plane, steer your skydive, land, loot and be the <b className="text-pubg">last one standing</b>. Bots fight
        each other as well as you. There is no enemy radar: listen for footsteps and gunfire. Lie prone to stay hidden, peek
        around cover, and use smoke to cross open ground. Sprint builds into a tac-sprint, crouching while sprinting slides,
        and jumping at a low wall mantles you onto it. Thin walls can be shot through. Matches pay out coins (more for kills, placement
        and wins) — spend them on outfits and gun skins from the main menu.
      </p>
      <h3 className="mb-2 font-display text-xl text-pubg">Keyboard & mouse</h3>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {KEYBOARD_CATS.map(([title, rows]) => table(title, rows))}
      </div>
      <div className="mt-4">{table("Touch", TOUCH)}</div>
      <h3 className="mb-1 mt-4 font-display text-xl text-[#7ab8ff]">Online</h3>
      <p className="text-sm text-white/70">
        Create a room and share the 4-letter code with up to {MAX_PLAYERS - 1} friends. The host picks <b>Solo</b> (no teams,
        everyone fights everyone) or <b>Team vs bots</b>, and how many bots join. Bots always play on <b>HARD</b> difficulty
        online — tougher, faster and more accurate than in early campaign levels. The host's device runs the match, so it needs
        to keep the game open. Add friends by their player tag from <b>Friends</b> on the main menu, then <b>Invite</b> them straight
        from the lobby — or send them the room's invite link.
      </p>
    </>
  );
}

export function Toast({ toast }: { toast: ToastData }) {
  return (
    <div className="toast pointer-events-none absolute left-1/2 top-3 z-30 max-w-[92vw] rounded-sm border-l-4 border-pubg bg-black/85 px-4 py-2 text-center">
      <div className="font-display text-xl leading-none">{toast.title}</div>
      {toast.sub && <div className="text-xs font-bold text-white/75">{toast.sub}</div>}
    </div>
  );
}

/** Incoming room invite from a friend — Join leaves any current room/match. */
export function InvitePrompt({ game, hud }: { game: Game; hud: HudState }) {
  const inv = hud.friendInvite;
  if (!inv) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex justify-center px-3 short:bottom-6">
      <div className="pointer-events-auto w-full max-w-md border-l-4 border-pubg bg-black/90 px-4 py-3 shadow-2xl">
        <div className="text-[10px] font-bold tracking-[0.3em] text-pubg">FRIEND INVITE</div>
        <div className="font-display text-2xl leading-tight">
          {inv.fromName} <span className="text-base text-white/60">· Room {inv.room}</span>
        </div>
        <div className="text-xs font-semibold text-white/60">
          {inv.mode === "ffa" ? "Solo — no teams" : "Team vs bots"} · {inv.bots} HARD bots
        </div>
        <div className="mt-2 flex gap-2">
          <Button primary onClick={() => game.respondFriendInvite(true)} className="flex-1 !text-xl">
            JOIN ROOM
          </Button>
          <Button onClick={() => game.respondFriendInvite(false)} className="flex-1 !text-xl">
            DECLINE
          </Button>
        </div>
      </div>
    </div>
  );
}

const field =
  "pointer-events-auto w-full rounded-sm border border-white/30 bg-black/55 px-3 py-2 text-base font-bold outline-none placeholder:text-white/35 focus:border-pubg short:py-1";

function Title({ compact }: { compact?: boolean }) {
  return (
    <header>
      <div className="inline-block whitespace-nowrap bg-pubg px-2 text-[10px] font-bold tracking-[0.18em] text-neutral-900 sm:text-sm sm:tracking-[0.35em]">
        3D BATTLE ROYALE SHOOTER
      </div>
      <h1 className={cn("title font-display font-bold leading-[0.85] short:text-5xl", compact ? "text-6xl sm:text-7xl" : "text-7xl sm:text-9xl")}>
        MYTHIC {compact ? null : <br />}
        <span className="text-pubg">PLAY</span>
      </h1>
    </header>
  );
}

export function AuthScreen({ game, hud }: { game: Game; hud: HudState }) {
  const [tab, setTab] = useState<"login" | "register" | "import">("login");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (tab === "import") {
        setName(game.accounts.importCode(code));
        setTab("login");
        setError("Account added. Now log in with its password.");
      } else if (tab === "login") await game.login(name, password);
      else await game.register(name, password);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  return (
    <div className="pointer-events-auto absolute inset-0 overflow-y-auto bg-gradient-to-r from-black/80 via-black/40 to-transparent portrait:bg-black/55">
      <div className="flex min-h-full flex-col justify-center gap-4 p-5 sm:p-10 short:flex-row short:items-center short:justify-start short:gap-8 short:p-4">
        <Title />
        <form onSubmit={submit} className="w-full max-w-xs space-y-2 short:space-y-1.5">
          <div className="flex overflow-hidden rounded-sm border border-white/25 text-sm font-bold">
            {(["login", "register", "import"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTab(t);
                  setError("");
                }}
                className={cn("flex-1 py-1.5", tab === t ? "bg-pubg text-neutral-900" : "bg-black/50 text-white/70")}
              >
                {t === "login" ? "LOG IN" : t === "register" ? "NEW ACCOUNT" : "SAVE CODE"}
              </button>
            ))}
          </div>
          {tab === "import" ? (
            <textarea value={code} onChange={(e) => setCode(e.target.value)} rows={3} placeholder="Paste your save code (LZ1.…)" className={cn(field, "text-xs")} />
          ) : (
            <>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Player name" autoComplete="username" maxLength={14} className={field} />
              <input
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                type="password"
                placeholder="Password"
                autoComplete={tab === "login" ? "current-password" : "new-password"}
                className={field}
              />
            </>
          )}
          {error && <p className="text-sm font-bold text-[#ff9a7a]">{error}</p>}
          <button type="submit" disabled={busy} className="w-full rounded-sm bg-pubg py-1.5 font-display text-2xl tracking-wider text-neutral-900 disabled:opacity-50">
            {busy ? "…" : tab === "login" ? "LOG IN" : tab === "register" ? "CREATE ACCOUNT" : "ADD ACCOUNT"}
          </button>
          <button type="button" onClick={() => game.playAsGuest()} className="w-full rounded-sm border border-white/30 bg-black/55 py-1 font-display text-xl tracking-wider">
            PLAY AS GUEST
          </button>
          <p className="text-[11px] font-semibold leading-tight text-white/55">
            {hud.persistent
              ? "Accounts and progress are saved in this browser. Use your save code to move them to another device."
              : "This window blocks storage, so progress will only last until you close it."}
          </p>
        </form>
      </div>
    </div>
  );
}

function ProfileCard({ profile, onOpen }: { profile: Profile; onOpen: () => void }) {
  const rank = rankOf(profile.xp);
  return (
    <button type="button" onClick={onOpen} className="pointer-events-auto w-44 border-r-4 border-pubg bg-black/65 px-3 py-2 text-right hover:bg-black/80">
      <div className="truncate font-display text-2xl leading-none">{profile.name}</div>
      <div className="text-[11px] font-bold tracking-widest text-pubg">{rank.name.toUpperCase()}</div>
      <div className="my-1 h-1.5 bg-white/15">
        <div className="h-full bg-pubg" style={{ width: `${Math.min(100, rank.progress * 100)}%` }} />
      </div>
      <div className="text-[11px] font-bold text-white/65">
        {profile.wins} wins · {profile.kills} kills
      </div>
    </button>
  );
}

const FRIEND_STATUS: Record<FriendView["status"], { dot: string; label: string }> = {
  unknown: { dot: "bg-white/40", label: "Not checked yet" },
  offline: { dot: "bg-neutral-500", label: "Offline" },
  menu: { dot: "bg-green-400", label: "Online · in menu" },
  lobby: { dot: "bg-[#7ab8ff]", label: "In a lobby" },
  playing: { dot: "bg-pubg", label: "In a match" },
};

function friendStatusLabel(f: FriendView) {
  return f.status === "lobby" && f.room ? `In a lobby · Room ${f.room}` : FRIEND_STATUS[f.status].label;
}

const smallBtn =
  "pointer-events-auto shrink-0 rounded-sm border border-white/30 bg-black/55 px-2.5 py-1 text-xs font-bold tracking-wider text-white transition hover:bg-white/15 active:scale-95";

function FriendsPanel({ game, hud }: { game: Game; hud: HudState }) {
  const profile = hud.profile;
  const [tag, setTag] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  if (!profile) return null;
  const myTag = friendTag(profile.name, profile.friendCode);

  const copyTag = async () => {
    try {
      await navigator.clipboard.writeText(myTag);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(`Copy it manually: ${myTag}`);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = game.addFriend(tag);
    if (r.ok) {
      setTag("");
      setError("");
    } else setError(r.error ?? "Couldn't add that friend");
  };

  return (
    <div className="space-y-3">
      <div className="bg-black/45 px-3 py-2 text-center">
        <div className="text-[11px] font-bold tracking-widest text-white/60">YOUR PLAYER TAG — SHARE IT SO FRIENDS CAN ADD YOU</div>
        <div className="mt-0.5 break-all font-display text-2xl tracking-wide text-pubg">{myTag}</div>
        <button type="button" onClick={() => void copyTag()} className={cn(smallBtn, "mt-1.5")}>
          {copied ? "TAG COPIED ✓" : "COPY TAG"}
        </button>
      </div>

      <form onSubmit={submit} className="flex gap-1.5">
        <input
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          placeholder="Friend tag · Name#ABCD"
          aria-label="Friend tag"
          spellCheck={false}
          className={cn(field, "min-w-0 flex-1")}
        />
        <button type="submit" className={cn(smallBtn, "!px-4 !text-sm")}>
          ADD
        </button>
      </form>
      {error && <p className="-mt-1 text-sm font-bold text-[#ff9a7a]">{error}</p>}

      <div className="flex items-center justify-between">
        <span className="text-xs font-bold tracking-widest text-white/60">FRIENDS ({hud.friends.length})</span>
        <button type="button" disabled={hud.friendsBusy} onClick={() => void game.refreshFriends(true)} className={cn(smallBtn, hud.friendsBusy && "opacity-40")}>
          {hud.friendsBusy ? "CHECKING…" : "REFRESH"}
        </button>
      </div>

      {hud.friends.length ? (
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {hud.friends.map((f) => (
            <li key={`${f.name}#${f.code}`} className="flex items-center gap-2 bg-black/45 px-2.5 py-1.5">
              <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", FRIEND_STATUS[f.status].dot)} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-display text-lg leading-none">{f.name}</div>
                <div className="truncate text-[11px] font-semibold text-white/55">
                  {friendTag(f.name, f.code)} · {friendStatusLabel(f)}
                </div>
              </div>
              {f.status === "lobby" && f.room && (
                <button type="button" onClick={() => game.joinFriendRoom(f.room!)} className={cn(smallBtn, "!border-pubg !text-pubg")}>
                  JOIN
                </button>
              )}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => game.removeFriend(f)} className={cn(smallBtn, "!px-2 text-white/70")}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-white/60">
          No friends yet. Ask a friend for their player tag and add it above. You both need to add each other to see when you're online and to
          invite each other.
        </p>
      )}
      <p className="text-xs text-white/50">
        Status is checked through the matchmaking server while you're in the menu or a lobby. To invite someone, create a room and press
        Invite next to their name in the lobby — or send them the room's invite link.
      </p>
    </div>
  );
}

/** Compact friends-with-invite list shown inside an online lobby. */
function LobbyFriends({ game, hud }: { game: Game; hud: HudState }) {
  if (!hud.friends.length) {
    return <p className="text-xs font-semibold text-white/50">No friends yet — add friend tags from the main menu (Friends button).</p>;
  }
  const inRoom = (f: FriendView) => hud.lobby.some((p) => p.name.toLowerCase() === f.name.toLowerCase());
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold tracking-widest text-white/60">FRIENDS</span>
        <button type="button" disabled={hud.friendsBusy} onClick={() => void game.refreshFriends(true)} className={cn(smallBtn, "py-0.5", hud.friendsBusy && "opacity-40")}>
          {hud.friendsBusy ? "…" : "REFRESH"}
        </button>
      </div>
      <ul className="max-h-36 space-y-1 overflow-y-auto">
        {hud.friends.map((f) => (
          <li key={`${f.name}#${f.code}`} className="flex items-center gap-2 bg-black/45 px-2.5 py-1">
            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", FRIEND_STATUS[f.status].dot)} />
            <div className="min-w-0 flex-1">
              <span className="truncate font-display text-base leading-none">{f.name}</span>
              <span className="block truncate text-[11px] font-semibold text-white/55">{friendStatusLabel(f)}</span>
            </div>
            {inRoom(f) ? (
              <span className="shrink-0 text-[11px] font-bold tracking-wider text-[#8fe06a]">IN ROOM</span>
            ) : f.status === "playing" ? (
              <span className="shrink-0 text-[11px] font-bold tracking-wider text-white/40">IN MATCH</span>
            ) : f.status === "lobby" && f.room ? (
              <button type="button" onClick={() => game.joinFriendRoom(f.room!)} className={cn(smallBtn, "!border-pubg py-0.5 !text-pubg")}>
                JOIN
              </button>
            ) : (
              <button type="button" onClick={() => void game.inviteFriend(f)} className={cn(smallBtn, "py-0.5 !text-[#7ab8ff]")}>
                INVITE
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Full-height shop screen (outfits or gun skins) with live preview on the menu soldier. */
function CosmeticScreen({ game, hud, kind, onClose }: { game: Game; hud: HudState; kind: "outfit" | "gun"; onClose: () => void }) {
  const profile = hud.profile;
  const [selected, setSelected] = useState(kind === "outfit" ? (profile?.outfit ?? "recruit") : (profile?.gunSkin ?? "standard"));

  // leaving the shop restores the worn item on the preview soldier
  useEffect(
    () => () => {
      if (kind === "outfit") game.previewOutfit(null);
      else game.previewGunSkin(null);
    },
    [game, kind],
  );

  if (!profile) return null;
  const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
  interface Item {
    id: string;
    name: string;
    blurb: string;
    swatch: number[];
    owned: boolean;
    worn: boolean;
    sub: string;
    action: string;
    disabled: boolean;
  }
  const make = (def: (typeof OUTFITS)[number] | (typeof GUN_SKINS)[number], owned: boolean, worn: boolean, swatch: number[]): Item => {
    const price = def.unlock.kind === "coins" ? def.unlock.price : null;
    const affordable = price === null || profile.coins >= price;
    return {
      id: def.id,
      name: def.name,
      blurb: def.blurb,
      swatch,
      owned,
      worn,
      sub: worn ? "Wearing" : owned ? "Owned" : unlockLabel(def.unlock),
      action: worn ? "WEARING" : owned ? "EQUIP" : price !== null ? (affordable ? `BUY · ${price}` : `NEED ${price}`) : unlockLabel(def.unlock).toUpperCase(),
      disabled: worn || (!owned && !affordable) || (!owned && price === null),
    };
  };
  const items: Item[] =
    kind === "outfit"
      ? OUTFITS.map((d) => make(d, isOutfitOwned(d, profile), profile.outfit === d.id, [d.palette.jacket, d.palette.pants, d.palette.vest, d.palette.helmet, d.palette.accent]))
      : GUN_SKINS.map((d) => make(d, isGunSkinOwned(d, profile), profile.gunSkin === d.id, [d.map.dark, d.map.metal, d.map.wood, d.map.grip]));
  const sel = items.find((i) => i.id === selected) ?? items[0];

  const select = (id: string) => {
    setSelected(id);
    if (kind === "outfit") game.previewOutfit(id);
    else game.previewGunSkin(id);
  };
  const confirm = () => {
    if (sel.worn || sel.disabled) return;
    if (kind === "outfit") {
      if (sel.owned) game.equipOutfit(sel.id);
      else game.buyOutfit(sel.id);
    } else {
      if (sel.owned) game.equipGunSkin(sel.id);
      else game.buyGunSkin(sel.id);
    }
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex">
      <aside className="pointer-events-auto flex h-full w-[min(400px,94vw)] flex-col border-r-4 border-pubg bg-[#14171b]/95 shadow-2xl">
        <div className="flex items-center justify-between px-4 pt-4">
          <h2 className="font-display text-3xl tracking-wide">{kind === "outfit" ? "OUTFITS" : "GUN SKINS"}</h2>
          <span className="flex items-center gap-1.5 rounded-sm bg-black/55 px-2 py-1 text-sm font-bold text-pubg">
            <span className="flex h-4 w-4 items-center justify-center rounded-full border-2 border-pubg bg-yellow-500/40 text-[9px] text-pubg">C</span>
            {profile.coins}
          </span>
        </div>
        <div className="grid flex-1 grid-cols-2 content-start gap-2 overflow-y-auto p-3">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => select(it.id)}
              className={cn(
                "pointer-events-auto border bg-black/50 p-2 text-left transition active:scale-[0.98]",
                it.id === sel.id ? "border-pubg" : "border-white/15 hover:border-white/40",
              )}
            >
              <span className="flex h-3.5 overflow-hidden rounded-sm">
                {it.swatch.map((c, i) => (
                  <span key={i} className="flex-1" style={{ backgroundColor: hex(c) }} />
                ))}
              </span>
              <span className="mt-1.5 block font-display text-lg leading-none">{it.name}</span>
              <span className={cn("block text-[11px] font-bold", it.worn ? "text-pubg" : "text-white/55")}>{it.sub}</span>
            </button>
          ))}
        </div>
        <p className="px-4 text-xs font-semibold text-white/60">{sel.blurb}</p>
        <div className="flex gap-2 p-3">
          <Button primary onClick={confirm} className={cn("flex-[1.6] !text-xl", sel.disabled && "pointer-events-none opacity-40")}>
            {sel.action}
          </Button>
          <Button onClick={onClose} className="!text-xl">
            BACK
          </Button>
        </div>
      </aside>
    </div>
  );
}

function ProfilePanel({ game, profile }: { game: Game; profile: Profile }) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const stats: [string, string | number][] = [
    ["Matches", profile.matches],
    ["Wins", profile.wins],
    ["Kills", profile.kills],
    ["K/D", (profile.kills / Math.max(1, profile.deaths)).toFixed(2)],
    ["Headshots", profile.headshots],
    ["Best score", profile.best.toLocaleString()],
    ["Level unlocked", profile.unlocked],
    ["XP", profile.xp.toLocaleString()],
    ["Coins", profile.coins.toLocaleString()],
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-1">
        {stats.map(([label, value]) => (
          <div key={label} className="bg-black/45 py-1.5 text-center">
            <div className="font-display text-2xl leading-none">{value}</div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-white/55">{label}</div>
          </div>
        ))}
      </div>
      <p className="text-sm text-white/70">
        Your player tag: <b className="text-pubg">{friendTag(profile.name, profile.friendCode)}</b> — share it so friends can add you (Friends button on the
        main menu).
      </p>
      {profile.guest ? (
        <p className="text-sm text-white/70">You are playing as a guest. Log out and create an account to get a password and a save code.</p>
      ) : (
        <div>
          <Button
            onClick={() => {
              const value = game.accounts.exportCode();
              setCode(value);
              navigator.clipboard?.writeText(value).then(() => setCopied(true), () => undefined);
            }}
            className="!text-lg"
          >
            {copied ? "SAVE CODE COPIED ✓" : "GET SAVE CODE"}
          </Button>
          {code && <textarea readOnly value={code} rows={3} onFocus={(e) => e.target.select()} className={cn(field, "mt-2 text-[10px]")} />}
          <p className="mt-1 text-xs text-white/55">Paste this code under “Save code” on another device, then log in with your password.</p>
        </div>
      )}
      <Button onClick={() => game.logout()} className="!text-lg">
        LOG OUT
      </Button>
    </div>
  );
}

/* -------------------------------------------------------- gunsmith lite */

const OPTIC_UI: { id: WeaponAttachments["optic"]; label: string; desc: string }[] = OPTIC_ORDER.map((id) => {
  const o = OPTICS[id];
  const ads = o.adsDelta === 0 ? "base ADS" : o.adsDelta < 0 ? `${o.adsDelta}ms ADS` : `+${o.adsDelta}ms ADS`;
  return { id, label: o.name, desc: `${o.zoomLabel} · ${ads} · GLINT ${o.glint.toUpperCase()}` };
});
const RETICLE_UI: { style: number; label: string }[] = [
  { style: 0, label: "CLASSIC DOT" },
  { style: 1, label: "PRECISION CROSS" },
  { style: 2, label: "TACTICAL CHEVRON" },
  { style: 3, label: "BLUE DOT" },
];
const DOT_COLOR_UI: { id: "red" | "cyan" | "green"; label: string }[] = [
  { id: "red", label: "RED" },
  { id: "cyan", label: "CYAN" },
  { id: "green", label: "GREEN" },
];
const MUZZLE_UI: { id: WeaponAttachments["muzzle"]; label: string }[] = [
  { id: "standard", label: "STANDARD" },
  { id: "suppressor", label: "SUPPRESSOR" },
  { id: "compensator", label: "COMPENSATOR" },
];
const MAG_UI: { id: WeaponAttachments["mag"]; label: string }[] = [
  { id: "standard", label: "STANDARD" },
  { id: "extended_mag", label: "EXTENDED MAG" },
  { id: "fast_hands", label: "FAST HANDS" },
];

/** Time-to-kill (ms) vs 250 EHP at a given range, first shot to killing shot. */
function ttkMs(def: WeaponDef, dist: number): number {
  const perShot = damageAt(def, dist) * (def.pellets > 1 ? def.pellets : 1);
  if (perShot <= 0) return 0;
  const shots = Math.ceil(250 / perShot);
  const intervalMs = 60000 / Math.max(1, def.rpm);
  if (def.fireMode === "burst3") {
    const between = Math.max(0, Math.ceil(shots / 3) - 1) * def.burstDelaySec * 1000;
    return Math.round(shots * intervalMs + between);
  }
  return Math.round((shots - 1) * intervalMs);
}

function StatBar({ label, pct, value }: { label: string; pct: number; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-[72px] font-cond text-[11px] font-semibold tracking-wider text-white/55">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-pubg transition-all" style={{ width: `${Math.max(3, Math.min(100, Math.round(pct)))}%` }} />
      </div>
      <span className="w-14 text-right font-alt text-[10px] font-bold text-white/80">{value}</span>
    </div>
  );
}

function LoadoutPanel({ game, hud }: { game: Game; hud: HudState }) {
  const l = hud.loadout;
  const set = (partial: Partial<Loadout>) => game.setLoadout(syncLoadout({ ...l, ...partial }));
  const setAttachment = (weapon: WeaponId, partial: Partial<WeaponAttachments>) =>
    set({ attachments: { ...l.attachments, [weapon]: { ...l.attachments[weapon], ...partial } } });

  const weaponRow = (slot: "primary" | "secondary") => (
    <div className="grid grid-cols-4 gap-1">
      {WEAPON_ORDER.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => set({ [slot]: id, ...(slot === "primary" && l.secondary === id ? { secondary: l.primary } : {}), ...(slot === "secondary" && l.primary === id ? { primary: l.secondary } : {}) } as Partial<Loadout>)}
          className={cn(
            "rounded-sm border px-1 py-1.5 text-center",
            l[slot] === id ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75",
          )}
        >
          <WeaponIcon id={id} className="mx-auto h-5 w-12" />
          <span className="font-cond text-[12px] font-semibold">{WEAPONS[id].name}</span>
          <span className="block text-[8px] font-bold leading-tight text-white/45">{WEAPONS[id].roleTag}</span>
        </button>
      ))}
    </div>
  );

  const attRow = (slot: "primary" | "secondary") => {
    const wid = l[slot];
    const att = l.attachments[wid];
    const eff = effectiveDef(WEAPONS[wid], att);
    const btn = (selected: boolean, label: string, desc: string | undefined, onClick: () => void) => (
      <button
        key={label}
        type="button"
        onClick={onClick}
        className={cn(
          "rounded-sm border px-1.5 py-1 text-left",
          selected ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75",
        )}
      >
        <div className="font-cond text-[12px] font-semibold leading-tight">{label}</div>
        {desc && <div className={cn("text-[8px] font-bold leading-tight", selected ? "text-neutral-800" : "text-white/40")}>{desc}</div>}
      </button>
    );
    const pellets = eff.pellets > 1 ? eff.pellets : 1;
    return (
      <div className="mt-1.5 space-y-1.5 rounded-sm border border-white/10 bg-black/35 p-2">
        <div>
          <div className="mb-0.5 font-cond text-[11px] font-semibold tracking-widest text-white/50">OPTIC</div>
          <div className="flex flex-wrap gap-1">
            {OPTIC_UI.filter((o) => opticLegal(WEAPONS[wid], o.id)).map((o) =>
              btn(att.optic === o.id, o.label, o.desc, () => setAttachment(wid, { optic: o.id })),
            )}
          </div>
          <div className="mb-0.5 mt-2 font-cond text-[11px] font-semibold tracking-widest text-white/50">RETICLE STYLE</div>
          <div className="flex flex-wrap gap-1">
            {RETICLE_UI.map((r) => btn(hud.settings.reticleStyle === r.style, r.label, undefined, () => game.updateSettings({ reticleStyle: r.style })))}
          </div>
          <div className="mb-0.5 mt-2 font-cond text-[11px] font-semibold tracking-widest text-white/50">DOT COLOR (MICRO REFLEX)</div>
          <div className="flex flex-wrap gap-1">
            {DOT_COLOR_UI.map((c) => btn(hud.settings.dotColor === c.id, c.label, undefined, () => game.updateSettings({ dotColor: c.id })))}
          </div>
        </div>
        <div>
          <div className="mb-0.5 font-cond text-[11px] font-semibold tracking-widest text-white/50">MUZZLE</div>
          <div className="flex flex-wrap gap-1">
            {MUZZLE_UI.map((o) => btn(att.muzzle === o.id, o.label, undefined, () => setAttachment(wid, { muzzle: o.id })))}
          </div>
        </div>
        <div>
          <div className="mb-0.5 font-cond text-[11px] font-semibold tracking-widest text-white/50">MAG / HANDLING</div>
          <div className="flex flex-wrap gap-1">
            {MAG_UI.map((o) => btn(att.mag === o.id, o.label, undefined, () => setAttachment(wid, { mag: o.id })))}
          </div>
        </div>
        <div className="space-y-1 pt-1">
          <StatBar label="DAMAGE" pct={(eff.dmgClose * pellets) / 1.2} value={String(Math.round(eff.dmgClose * pellets))} />
          <StatBar label="FIRE RATE" pct={eff.rpm / 9} value={`${eff.rpm}`} />
          <StatBar label="RANGE" pct={eff.rangeMidM * 0.8} value={`${Math.round(eff.rangeMidM)}m`} />
          <StatBar label="CONTROL" pct={100 - eff.recoil * 1400} value={`${Math.max(0, Math.round(100 - eff.recoil * 1400))}`} />
          <StatBar label="MOBILITY" pct={((eff.moveSpeedMult - 0.85) / 0.25) * 100} value={`${Math.round(eff.moveSpeedMult * 100)}%`} />
        </div>
        <div className="flex items-center justify-between pt-0.5 font-alt text-[11px] font-bold text-white/85">
          <span>CLOSE TTK <span className="text-pubg">{ttkMs(eff, eff.rangeCloseM)} MS</span></span>
          <span>MID TTK <span className="text-pubg">{ttkMs(eff, eff.rangeMidM)} MS</span></span>
          <span className="text-white/50">MAG {eff.mag}</span>
        </div>
      </div>
    );
  };

  const nadeRow = (slot: "lethal" | "tactical", options: { kind: LethalId | TacticalId; label: string }[]) => (
    <div className="flex flex-wrap gap-1">
      {options.map(({ kind: n, label }) => (
        <button
          key={n}
          type="button"
          onClick={() => set({ [slot]: n } as Partial<Loadout>)}
          className={cn("flex-1 basis-[31%] whitespace-nowrap rounded-sm border px-0.5 py-1 text-[13px] font-bold", l[slot] === n ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">META LOADOUTS</div>
        <div className="flex flex-wrap gap-1">
          {META_PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              onClick={() => game.setLoadout(applyPreset(l, preset))}
              className="rounded-sm border border-white/25 bg-black/45 px-1.5 py-1 font-cond text-[12px] font-semibold tracking-wide text-white/80 hover:border-pubg hover:text-pubg"
            >
              {preset.name}
            </button>
          ))}
        </div>
        <div className="mt-1 flex gap-1">
          {[0, 1, 2].map((i) => {
            const saved = l.customSlots[i];
            return (
              <span key={i} className="flex flex-1 gap-1">
                <button
                  type="button"
                  disabled={!saved}
                  onClick={() => saved && game.setLoadout(applyCustomSlot(l, saved))}
                  className="flex-1 truncate rounded-sm border border-white/25 bg-black/45 px-1 py-1 font-cond text-[12px] font-semibold tracking-wide text-white/80 disabled:opacity-45 hover:border-pubg hover:text-pubg"
                >
                  {saved ? saved.name : `CUSTOM ${i + 1} · EMPTY`}
                </button>
                <button
                  type="button"
                  title="Save current loadout to this slot"
                  onClick={() => game.setLoadout(saveCustomSlot(l, i))}
                  className="rounded-sm border border-white/25 bg-black/45 px-1.5 py-1 text-[10px] font-bold text-white/70 hover:border-pubg hover:text-pubg"
                >
                  SAVE
                </button>
              </span>
            );
          })}
        </div>
      </div>

      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">PRIMARY WEAPON · SLOT 1 (KEY 1)</div>
        {weaponRow("primary")}
        {attRow("primary")}
      </div>
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">SECONDARY WEAPON · SLOT 2 (KEY 2)</div>
        {weaponRow("secondary")}
        {attRow("secondary")}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">LETHAL (G)</div>
          {nadeRow("lethal", [
            { kind: "frag", label: "FRAG" }, { kind: "sticky", label: "STICKY" }, { kind: "thermite", label: "THERMITE" },
            { kind: "drill", label: "BREACH DRILL" }, { kind: "c4", label: "REMOTE C4" }, { kind: "mine", label: "SPRING MINE" },
            { kind: "molotov", label: "MOLOTOV" }, { kind: "knife", label: "KNIFE" },
          ])}
        </div>
        <div>
          <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">TACTICAL (Q)</div>
          {nadeRow("tactical", [
            { kind: "smoke", label: "SMOKE" }, { kind: "stim", label: "COMBAT STIM" }, { kind: "stun", label: "STUN" },
            { kind: "flash", label: "FLASHBANG" }, { kind: "pulse", label: "PULSE SCAN" }, { kind: "gas", label: "TEAR GAS" },
            { kind: "scanner", label: "BIO-SCANNER" },
          ])}
        </div>
      </div>
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">FIELD UPGRADE (X)</div>
        <div className="grid grid-cols-3 gap-1">
          {FIELD_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => set({ field: k })}
              className={cn("rounded-sm border px-1 py-1.5 text-left", l.field === k ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
            >
              <div className="font-cond text-[13px] font-semibold leading-tight">{FIELD_INFO[k].name}</div>
              <div className="text-[10px] leading-tight opacity-75">{FIELD_INFO[k].desc}</div>
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">PERKS · SLOT 1 — MOBILITY</div>
        <div className="grid grid-cols-3 gap-1">
          {PERK_SLOT1.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => set({ perks: [p.id as Perk1, l.perks[1], l.perks[2]] })}
              className={cn("rounded-sm border px-1 py-1.5 text-left", l.perks[0] === p.id ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
            >
              <div className="font-cond text-[13px] font-semibold leading-tight">{p.name}</div>
              <div className="text-[10px] leading-tight opacity-75">{p.desc}</div>
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">PERKS · SLOT 2 — ARMOR &amp; SUSTAIN</div>
        <div className="grid grid-cols-3 gap-1">
          {PERK_SLOT2.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => set({ perks: [l.perks[0], p.id as Perk2, l.perks[2]] })}
              className={cn("rounded-sm border px-1 py-1.5 text-left", l.perks[1] === p.id ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
            >
              <div className="font-cond text-[13px] font-semibold leading-tight">{p.name}</div>
              <div className="text-[10px] leading-tight opacity-75">{p.desc}</div>
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1 font-cond text-[13px] font-semibold tracking-widest text-white/60">PERKS · SLOT 3 — INTEL &amp; HANDLING</div>
        <div className="grid grid-cols-3 gap-1">
          {PERK_SLOT3.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => set({ perks: [l.perks[0], l.perks[1], p.id as Perk3] })}
              className={cn("rounded-sm border px-1 py-1.5 text-left", l.perks[2] === p.id ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/75")}
            >
              <div className="font-cond text-[13px] font-semibold leading-tight">{p.name}</div>
              <div className="text-[10px] leading-tight opacity-75">{p.desc}</div>
            </button>
          ))}
        </div>
      </div>
      <div className="rounded-sm border border-white/10 bg-black/35 p-2">
        <button
          type="button"
          onClick={() => game.setSandboxGuns(!hud.sandboxGuns)}
          className={cn(
            "flex w-full items-center justify-between rounded-sm border px-2 py-1.5 text-left",
            hud.sandboxGuns ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/80",
          )}
        >
          <span className="font-cond text-[13px] font-semibold tracking-wide">ALL GUNS SANDBOX</span>
          <span className="font-alt text-[11px] font-bold">{hud.sandboxGuns ? "ON" : "OFF"}</span>
        </button>
        <p className="mt-1 text-[11px] leading-snug text-white/55">
          Testing mode: quick-cycle through all 15 weapons with the wheel. Off (default) is authentic 2-gun play — keys 1 / 2 or the wheel swap your primary and secondary, even mid-slide.
        </p>
      </div>
      <p className="text-xs text-white/55">Your loadout applies to solo levels and online rooms. Attachments update live stats and the 3D gun model. Suppressed weapons stay off enemy minimaps.</p>
    </div>
  );
}

export function MainMenu({ game, hud }: { game: Game; hud: HudState }) {
  const [tab, setTab] = useState<"play" | "loadout" | "settings" | "controls">("play");
  const [panel, setPanel] = useState<"help" | "profile" | "friends" | "outfits" | "guns" | null>(null);
  const [code, setCode] = useState(hud.joinCode);
  const profile = hud.profile;
  const unlocked = profile?.unlocked ?? 1;
  const [level, setLevel] = useState(unlocked);
  const cfg = getLevel(level);

  useEffect(() => {
    if (hud.joinCode) setCode(hud.joinCode);
  }, [hud.joinCode]);

  useEffect(() => {
    if (panel || tab !== "play") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement) return;
      if (e.code === "Enter" || e.code === "NumpadEnter") game.startCampaign(level);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [game, panel, level, tab]);

  const join = () => void game.joinRoom(code);
  const arrow = "pointer-events-auto w-10 rounded-sm border border-white/30 bg-black/55 font-display text-2xl disabled:opacity-30";

  return (
    <div className="pointer-events-none absolute inset-0">
      <div className="absolute inset-0 bg-gradient-to-r from-black/75 via-black/25 to-transparent portrait:bg-gradient-to-t portrait:from-black/85 portrait:via-transparent portrait:to-black/55" />
      <div className="relative flex h-full flex-col gap-2 p-5 sm:p-10 short:p-3">
        <div className="flex items-start justify-between gap-3">
          <Title />
          <div className="flex flex-col items-end gap-2">
            {profile && <ProfileCard profile={profile} onOpen={() => setPanel("profile")} />}
            {document.fullscreenEnabled && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="pointer-events-auto flex items-center gap-1.5 rounded-sm border border-white/30 bg-black/50 px-3 py-1 text-xs font-bold tracking-widest hover:bg-white/10"
              >
                <Icon name="fullscreen" className="h-3 w-3" /> FULLSCREEN
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1">
          {([["play", "PLAY"], ["loadout", "LOADOUT"], ["settings", "SETTINGS"], ["controls", "CONTROLS"]] as const).map(([id, name]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "pointer-events-auto rounded-sm border px-4 py-1 font-display text-lg tracking-wider transition active:scale-95",
                tab === id ? "border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white/75 hover:bg-white/10",
              )}
            >
              {name}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-display text-sm tracking-widest text-white/60">MAP</span>
          {([["sector04", "SECTOR 04"], ["krasnov_valley", "KRASNOV VALLEY"]] as const).map(([id, name]) => (
            <button
              key={id}
              type="button"
              onClick={() => game.updateSettings({ mapId: id })}
              className={cn(
                "pointer-events-auto rounded-sm border px-3 py-1 font-display text-base tracking-wider transition active:scale-95",
                (hud.settings.mapId ?? hud.mapId) === id ? "border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white/75 hover:bg-white/10",
              )}
            >
              {name}
            </button>
          ))}
          <span className="text-[11px] font-bold text-white/45">solo BR + new rooms · the lobby host can still override</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "play" && (
            <div className="flex min-h-full flex-col justify-end">
        <div className="flex w-full max-w-sm flex-col gap-2 portrait:mx-auto short:max-w-[300px] short:gap-1.5">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => game.updateSettings({ variant: "br" })}
              className={cn(
                "pointer-events-auto flex-1 rounded-full border py-1 font-display text-base tracking-wider transition active:scale-95",
                hud.settings.variant !== "surge" ? "border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white/70",
              )}
            >
              BATTLE ROYALE
            </button>
            <button
              type="button"
              onClick={() => game.updateSettings({ variant: "surge" })}
              className={cn(
                "pointer-events-auto flex-1 rounded-full border py-1 font-display text-base tracking-wider transition active:scale-95",
                hud.settings.variant === "surge" ? "border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white/70",
              )}
            >
              SURGE REDEPLOY
            </button>
          </div>
          <p className="text-shadow text-center text-[11px] font-bold text-white/60">
            {hud.settings.variant === "surge"
              ? "Fast action — 8s redeploy drops until Circle 4"
              : "Standard battle royale"}
          </p>
          <div className="flex gap-1.5">
            <button type="button" aria-label="Previous level" disabled={level <= 1} onClick={() => setLevel(level - 1)} className={arrow}>
              ‹
            </button>
            <Button primary onClick={() => game.startCampaign(level)} className="flex-1 !px-2 !text-3xl short:!text-2xl">
              SOLO · LEVEL {level}
            </Button>
            <button type="button" aria-label="Next level" disabled={level >= unlocked} onClick={() => setLevel(level + 1)} className={arrow}>
              ›
            </button>
          </div>
          <p className="text-shadow text-center text-xs font-bold text-white/70">
            {cfg.roster.length} bots · {cfg.theme.name} · no teams
          </p>
          <div className="flex gap-1.5">
            <Button onClick={() => game.createRoom()} className="flex-1 !px-2 !text-xl !text-[#7ab8ff]">
              {hud.busy ? "…" : "CREATE ROOM"}
            </Button>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4))}
              onKeyDown={(e) => e.key === "Enter" && join()}
              placeholder="CODE"
              aria-label="Room code"
              spellCheck={false}
              className={cn(field, "!w-24 !px-1 text-center font-display !text-xl tracking-[0.2em]")}
            />
            <Button onClick={join} className="!px-3 !text-xl">
              JOIN
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button onClick={() => setPanel("friends")} className="!px-2 !text-lg !text-[#7ab8ff]">
              FRIENDS{hud.friends.length ? ` (${hud.friends.length})` : ""}
            </Button>
            <Button onClick={() => setPanel("help")} className="!px-2 !text-lg">
              HOW TO PLAY
            </Button>
            <Button onClick={() => setPanel("outfits")} className="!px-2 !text-lg !text-pubg">
              OUTFITS
            </Button>
            <Button onClick={() => setPanel("guns")} className="!px-2 !text-lg !text-[#7ab8ff]">
              GUN SKINS
            </Button>
          </div>
        </div>
            </div>
          )}
          {tab === "loadout" && (
            <div className="pointer-events-auto mx-auto w-full max-w-2xl border-t-4 border-pubg bg-[#171b1f]/90 p-4">
              <LoadoutPanel game={game} hud={hud} />
            </div>
          )}
          {tab === "settings" && (
            <div className="pointer-events-auto mx-auto w-full max-w-md border-t-4 border-pubg bg-[#171b1f]/90 p-4">
              <SettingsPanel game={game} hud={hud} />
            </div>
          )}
          {tab === "controls" && (
            <div className="pointer-events-auto mx-auto w-full max-w-md border-t-4 border-pubg bg-[#171b1f]/90 p-4">
              <KeybindPanel />
            </div>
          )}
        </div>
      </div>

      {panel === "help" && (
        <Modal title="HOW TO PLAY" onClose={() => setPanel(null)}>
          <HowToPlay />
        </Modal>
      )}
      {panel === "friends" && (
        <Modal title="FRIENDS" onClose={() => setPanel(null)}>
          <FriendsPanel game={game} hud={hud} />
        </Modal>
      )}
      {panel === "profile" && profile && (
        <Modal title={profile.name.toUpperCase()} onClose={() => setPanel(null)}>
          <ProfilePanel game={game} profile={profile} />
        </Modal>
      )}
      {panel === "outfits" && profile && <CosmeticScreen game={game} hud={hud} kind="outfit" onClose={() => setPanel(null)} />}
      {panel === "guns" && profile && <CosmeticScreen game={game} hud={hud} kind="gun" onClose={() => setPanel(null)} />}
    </div>
  );
}

export function LobbyScreen({ game, hud }: { game: Game; hud: HudState }) {
  const host = hud.online === "host";
  const [linkCopied, setLinkCopied] = useState(false);
  const canStart = hud.lobby.length + hud.botCount >= 2;
  const copyInviteLink = async () => {
    const link = roomInviteLink(hud.roomCode);
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      window.prompt("Copy your invite link:", link);
    }
  };
  const chip = (active: boolean) =>
    cn("pointer-events-auto flex-1 rounded-sm border py-1 text-sm font-bold", active ? "border-pubg bg-pubg text-neutral-900" : "border-white/25 bg-black/45 text-white/70", !host && "pointer-events-none");

  return (
    <div className="pointer-events-auto absolute inset-0 overflow-y-auto bg-black/55">
      <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4 short:flex-row short:gap-6">
        <div className="text-center">
          <div className="inline-block bg-[#7ab8ff] px-2 text-xs font-bold tracking-[0.35em] text-neutral-900">ONLINE ROOM</div>
          <h2 className="font-display text-7xl leading-none tracking-widest text-pubg short:text-6xl">{hud.roomCode}</h2>
          <p className="max-w-xs text-sm font-semibold text-white/80">
            {host ? "Friends enter this code on their main menu." : "You're in. The host starts the match."}
          </p>
          <button
            type="button"
            onClick={() => void copyInviteLink()}
            className="pointer-events-auto mt-2 rounded-sm border border-[#7ab8ff]/60 bg-black/55 px-3 py-1 text-xs font-bold tracking-wider text-[#7ab8ff] transition hover:bg-white/10 active:scale-95"
          >
            {linkCopied ? "INVITE LINK COPIED ✓" : "COPY INVITE LINK"}
          </button>
        </div>

        <div className="w-full max-w-sm space-y-2">
          <ul className="max-h-40 overflow-y-auto border-t-4 border-pubg bg-[#171b1f]/90 px-3 py-1 short:max-h-32">
            {hud.lobby.map((p) => {
              const vp = hud.voicePeers.find((v) => v.slot === p.id);
              return (
                <li key={p.id} className="flex items-center gap-2 border-b border-white/10 py-1 last:border-0">
                  <span className="w-12 text-[10px] font-bold tracking-widest text-white/50">{p.id === 0 ? "HOST" : "PLAYER"}</span>
                  <span className="flex-1 font-display text-xl leading-none" style={vp?.speaking ? { color: "#7dffb0" } : undefined}>
                    {p.name}
                  </span>
                  {p.id !== hud.myId && vp && (
                    <button
                      type="button"
                      className="shrink-0"
                      title={vp.muted ? "Unmute" : "Mute"}
                      onClick={() => game.setVoiceMuted(p.id, !vp.muted)}
                    >
                      <Icon name={vp.muted ? "speakerOff" : "speaker"} className={`h-4 w-4 ${vp.muted ? "text-red-400" : "text-white/60"}`} />
                    </button>
                  )}
                  {p.id === hud.myId && <span className="text-xs font-bold text-pubg">YOU</span>}
                </li>
              );
            })}
            {hud.lobby.length < 2 && <li className="animate-pulse py-1 text-sm text-white/50">Waiting for friends…</li>}
          </ul>
          <div className="rounded-sm border border-white/15 bg-[#171b1f]/90 px-3 py-2">
            <div className="flex items-center gap-2">
              <Icon name="mic" className="h-4 w-4 text-white/70" />
              {hud.voiceOn ? (
                <>
                  <span className="flex-1 text-sm font-bold tracking-wider">
                    VOICE · {hud.voiceChannel === "all" ? "EVERYONE" : "TEAM"}
                    {hud.voiceTalking && <span className="ml-2 text-[#7dffb0]">● LIVE</span>}
                  </span>
                  <button type="button" onClick={() => game.toggleVoiceChannel()} className={chip(false)}>
                    SWITCH ({bindLabel("voiceChannel")})
                  </button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-sm text-white/70">Voice chat is off</span>
                  <button type="button" onClick={() => game.enableMic()} className={chip(true)}>
                    ENABLE MIC
                  </button>
                </>
              )}
            </div>
            {hud.voiceError && <div className="mt-1 text-xs font-bold text-red-300">{hud.voiceError}</div>}
            <div className="mt-1 text-[11px] text-white/45">
              Hold <b className="text-white/70">{bindLabel("ptt")}</b> to talk{hud.settings.openMic ? " (open mic on)" : " (push-to-talk)"} · <b className="text-white/70">{bindLabel("voiceChannel")}</b> switches EVERYONE ⇄ TEAM
            </div>
          </div>
          <div className="flex gap-1.5">
            <button type="button" onClick={() => game.updateSettings({ variant: "br" })} className={chip(hud.settings.variant !== "surge")}>
              BATTLE ROYALE
            </button>
            <button type="button" onClick={() => game.updateSettings({ variant: "surge" })} className={chip(hud.settings.variant === "surge")}>
              SURGE REDEPLOY
            </button>
          </div>
          <div className="flex gap-1.5">
            <button type="button" onClick={() => game.setLobby({ mode: "ffa" })} className={chip(hud.lobbyMode === "ffa")}>
              SOLO — NO TEAMS
            </button>
            <button type="button" onClick={() => game.setLobby({ mode: "team" })} className={chip(hud.lobbyMode === "team")}>
              TEAM VS BOTS
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-12 text-xs font-bold text-white/60">MAP</span>
            <button type="button" onClick={() => host && game.setLobby({ map: "sector04" })} className={chip(hud.mapId === "sector04")}>
              SECTOR 04
            </button>
            <button type="button" onClick={() => host && game.setLobby({ map: "krasnov_valley" })} className={chip(hud.mapId === "krasnov_valley")}>
              KRASNOV VALLEY
            </button>
            {!host && <span className="text-[11px] text-white/45">HOST PICKS</span>}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-12 text-xs font-bold text-white/60">BOTS</span>
            {[0, 5, 10, 18, 36].map((n) => (
              <button key={n} type="button" onClick={() => game.setLobby({ bots: n })} className={chip(hud.botCount === n)}>
                {n}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-12 text-xs font-bold text-white/60">BOT AI</span>
            {(["casual", "tactical", "veteran"] as const).map((d) => (
              <button key={d} type="button" onClick={() => game.updateSettings({ botDifficulty: d })} className={chip(hud.settings.botDifficulty === d)}>
                {d.toUpperCase()}
              </button>
            ))}
          </div>
          <LobbyFriends game={game} hud={hud} />
          <div className="flex gap-2">
            {host ? (
              <Button primary onClick={() => canStart && game.hostStart()} className={cn("flex-[1.6]", !canStart && "opacity-40")}>
                START MATCH
              </Button>
            ) : (
              <div className="flex flex-[1.6] items-center justify-center rounded-sm border border-white/25 bg-black/45 font-display text-xl tracking-wider text-white/70">
                <span className="animate-pulse">WAITING FOR HOST…</span>
              </div>
            )}
            <Button onClick={() => game.toMenu()} className="flex-1 !text-xl">
              LEAVE
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PauseMenu({ game, hud }: { game: Game; hud: HudState }) {
  const [help, setHelp] = useState(false);
  const [tab, setTab] = useState<"game" | "controls">("game");
  const online = hud.online !== "off";

  useEffect(() => {
    // while online the game itself handles the pause key / Esc
    if (help || online) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.repeat && (e.code === getBinding("pause") || e.code === "Escape")) {
        e.preventDefault();
        game.resume();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [game, help, online]);

  return (
    <div className="pointer-events-auto absolute inset-0 z-10 flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm">
      <div className="max-h-full w-full max-w-sm overflow-y-auto border-t-4 border-pubg bg-[#171b1f]/95 p-5 shadow-2xl short:max-w-xl short:p-3">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="font-display text-4xl tracking-wide short:text-3xl">{online ? "MENU" : "PAUSED"}</h2>
          <span className="text-sm font-bold text-white/60">{online ? "The match keeps running" : `LEVEL ${hud.level} · ${hud.themeName}`}</span>
        </div>
        <div className="mb-3 flex gap-1">
          {([["game", "GAME"], ["controls", "CONTROLS"]] as const).map(([t, name]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                "flex-1 rounded-sm border px-3 py-1 font-display text-lg tracking-wider transition active:scale-95",
                tab === t ? "border-pubg bg-pubg text-neutral-900" : "border-white/30 bg-black/55 text-white/75 hover:bg-white/10",
              )}
            >
              {name}
            </button>
          ))}
        </div>
        {tab === "game" && (
        <div className="flex flex-col gap-4 short:flex-row short:items-center">
          <div className="flex flex-1 flex-col gap-2">
            <Button primary onClick={() => game.resume()}>
              RESUME
            </Button>
            {!online && <Button onClick={() => game.retry()}>RESTART LEVEL</Button>}
            {hud.online === "host" && <Button onClick={() => game.backToRoom()}>END MATCH</Button>}
            <Button onClick={() => setTab("controls")}>CONTROLS</Button>
            <Button onClick={() => game.toMenu()}>{online ? "LEAVE ROOM" : "QUIT TO MENU"}</Button>
          </div>
          <div className="flex-1 border-t border-white/10 pt-3 short:border-l short:border-t-0 short:pl-4 short:pt-0">
            <SettingsPanel game={game} hud={hud} />
          </div>
        </div>
        )}
        {tab === "controls" && (
          <div className="space-y-3">
            <KeybindPanel />
            <Button onClick={() => setHelp(true)} className="w-full">
              HOW TO PLAY GUIDE
            </Button>
          </div>
        )}
      </div>
      {help && (
        <Modal title="CONTROLS" onClose={() => setHelp(false)}>
          <HowToPlay />
        </Modal>
      )}
    </div>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function ResultsScreen({ game, hud, results }: { game: Game; hud: HudState; results: Results }) {
  const { won, mode } = results;
  const campaign = mode === "campaign";
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // short delay so a held fire button can't skip the screen
    const timer = window.setTimeout(() => setReady(true), 900);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ready || !campaign) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === "Enter" || e.code === "NumpadEnter") {
        e.preventDefault();
        if (won) game.nextLevel();
        else game.retry();
      } else if (e.code === "Escape") game.toMenu();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, campaign, won, game]);

  const act = (fn: () => void) => () => ready && fn();
  const next = getLevel(results.level + 1);

  return (
    <div className={cn("results pointer-events-auto absolute inset-0 z-10 overflow-y-auto", won ? "bg-black/65" : "bg-gradient-to-b from-black/85 via-[#2a0d0a]/65 to-black/85")}>
      <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4 short:gap-1.5 short:p-2">
        <div className="text-center">
          <h2 className={cn("title font-display text-5xl font-bold leading-none sm:text-7xl short:text-4xl", won ? "text-pubg" : "text-white")}>
            {won ? "WINNER WINNER CHICKEN DINNER!" : "BETTER LUCK NEXT TIME!"}
          </h2>
          <div className="mt-1 text-sm font-bold tracking-[0.2em] text-white/80">
            {campaign ? `LEVEL ${results.level}` : mode === "ffa" ? "SOLO SHOWDOWN" : "TEAM MATCH"} · RANK{" "}
            <span className="font-display text-2xl text-pubg">#{results.rank}</span> / {results.field}
          </div>
          {!campaign && (
            <>
              <div className="text-sm font-bold text-[#8fc4ff]">{results.winner ? `Winner: ${results.winner}` : "Match still in progress…"}</div>
              {results.won && <div className="font-cond text-sm font-semibold tracking-wider text-white/70">WINNING LOADOUT: {results.loadoutName}</div>}
            </>
          )}
        </div>

        <div className="flex w-full max-w-md flex-col gap-3 short:max-w-2xl short:flex-row short:items-stretch short:gap-2">
          <div className="grid flex-1 grid-cols-4 gap-1 short:grid-cols-2">
            {[
              ["KILLS", results.kills],
              ["HEADSHOTS", results.headshots],
              ["ACCURACY", `${Math.round(results.accuracy * 100)}%`],
              ["SURVIVED", clock(results.time)],
              ["DAMAGE", results.damage.toLocaleString()],
              ["ARMOR BREAKS", results.breaks],
              ["PLATES USED", results.platesUsed],
            ].map(([label, value]) => (
              <div key={label} className="flex flex-col justify-center border-b-2 border-pubg bg-black/55 py-2 text-center short:py-1">
                <div className="font-display text-3xl leading-none short:text-2xl">{value}</div>
                <div className="text-[10px] font-bold tracking-widest text-white/60">{label}</div>
              </div>
            ))}
          </div>
          <div className="flex-1 bg-black/55 px-4 py-2 text-sm font-semibold">
            {results.lines.map(([label, value]) => (
              <div key={label} className="flex justify-between">
                <span className="text-white/70">{label}</span>
                <span className="tabular-nums">+{value.toLocaleString()}</span>
              </div>
            ))}
            <div className="mt-1 flex items-baseline justify-between border-t border-white/20 pt-1">
              <span className="font-bold tracking-widest">SCORE</span>
              <span className="font-display text-3xl text-pubg short:text-2xl">{results.total.toLocaleString()}</span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-3 text-xs text-white/60">
              <span>+{results.xp} XP saved</span>
              <span className="text-pubg">+{results.coins} coins</span>
              {results.newBest && <b className="text-[#8fe06a]">★ NEW PERSONAL BEST</b>}
            </div>
          </div>
        </div>

        {campaign && won && (
          <p className="text-shadow max-w-2xl text-center text-xs font-bold text-white/85">
            Next: {next.roster.length} bots · {next.theme.name} · <span className="text-[#ff9a7a]">{next.briefing}</span>
          </p>
        )}

        <div className={cn("flex w-full max-w-md flex-wrap justify-center gap-2 transition-opacity", !ready && "opacity-40")}>
          {campaign && (
            <Button primary onClick={act(() => (won ? game.nextLevel() : game.retry()))} className="min-w-full short:min-w-48">
              {won ? `NEXT LEVEL ${results.level + 1} ▶` : "RETRY LEVEL ↻"}
            </Button>
          )}
          {hud.online === "host" && (
            <Button primary onClick={act(() => game.backToRoom())} className="min-w-full short:min-w-48">
              {results.winner ? "BACK TO ROOM" : "END MATCH FOR ALL"}
            </Button>
          )}
          {hud.online === "guest" && (
            <div className="flex min-w-full items-center justify-center py-1 font-display text-xl tracking-wider text-white/70 short:min-w-48">
              <span className="animate-pulse">WAITING FOR HOST…</span>
            </div>
          )}
          <Button onClick={act(() => game.toMenu())} className="flex-1 !text-xl">
            {campaign ? "MENU" : "LEAVE ROOM"}
          </Button>
        </div>
      </div>
    </div>
  );
}
