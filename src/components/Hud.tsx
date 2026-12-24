import { useCallback, useEffect, useState } from "react";
import { BUY_MENU, BUY_PRICES, OPTICS, WEAPONS, type BuyItemId } from "../game/config";
import { STREAK_INFO } from "../game/killstreaks";
import type { Game } from "../game/engine";
import type { HudState } from "../game/store";
import { cn } from "../utils/cn";
import { Icon, WeaponIcon } from "./Icons";

const TOAST_TONES = {
  info: "text-white",
  warn: "text-[#ff7a5c]",
  good: "text-[#8fe06a]",
  gold: "text-pubg",
};

function Counter({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-sm font-display text-xl leading-none shadow-lg sm:text-2xl short:text-lg">
      <span className="min-w-8 bg-black/65 px-2 py-1 text-center text-white">{value}</span>
      <span className="bg-white/85 px-2 py-1 text-neutral-900">{label}</span>
    </div>
  );
}

function ProgressRing({ value, label }: { value: number; label: string }) {
  const C = 2 * Math.PI * 22;
  return (
    <div className="absolute left-1/2 top-[61%] flex -translate-x-1/2 flex-col items-center gap-1">
      <svg width="54" height="54" viewBox="0 0 54 54" className="-rotate-90">
        <circle cx="27" cy="27" r="22" fill="rgba(0,0,0,0.45)" stroke="rgba(255,255,255,0.2)" strokeWidth="5" />
        <circle cx="27" cy="27" r="22" fill="none" stroke="#fff" strokeWidth="5" strokeDasharray={C} strokeDashoffset={C * (1 - value)} />
      </svg>
      <span className="text-shadow text-xs font-bold tracking-[0.25em]">{label}</span>
    </div>
  );
}

const POP_COLORS: Record<string, string> = {
  armor: "#38bdf8",
  elim: "#f5b027",
  head: "#f5b027",
  long: "#f5b027",
  multi: "#f5b027",
  info: "#9be7ff",
  silent: "#f5b027",
  melee: "#f5b027",
  cash: "#7dff6a",
  downed: "#f5b027",
};

export default function Hud({ game, hud }: { game: Game; hud: HudState }) {
  // Opening mission stamp: typewriter reveal during the infil, fades out after ~4.5 s
  const STAMP = "DEPLOYMENT // OPERATION MYTHIC|ISLAND SECTOR 04 — COMBAT DROP|ELIMINATE ALL HOSTILES // SURVIVE THE GAS";
  const [stampChars, setStampChars] = useState(0);
  const [stampGone, setStampGone] = useState(false);
  const stampOn = hud.infilStage === 1 || hud.infilStage === 2;
  useEffect(() => {
    if (!stampOn) {
      setStampChars(0);
      setStampGone(false);
      return;
    }
    const iv = setInterval(() => setStampChars((c) => (c >= STAMP.length ? c : c + 1)), 13);
    const to = setTimeout(() => setStampGone(true), 4500);
    return () => {
      clearInterval(iv);
      clearTimeout(to);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stampOn]);
  const stampLines = STAMP.slice(0, stampChars).split("|");
  const { touch, weapon, phase } = hud;
  const def = WEAPONS[weapon];
  const ammo = hud.arsenal.find((a) => a.id === weapon) ?? { mag: 0, reserve: 0 };
  const playing = phase === "playing" && !hud.dying;
  const onFoot = playing && hud.air === 0 && hud.vehicle !== "driving";
  const low = Math.max(0, (45 - hud.health) / 45);

  const compassRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.compass = el; }, [game]);
  const minimapRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.minimap = el; }, [game]);
  const bigmapRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.bigmap = el; }, [game]);
  const crosshairRef = useCallback((el: HTMLDivElement | null) => { game.overlay.crosshair = el; }, [game]);
  const tagsRef = useCallback((el: HTMLDivElement | null) => { game.overlay.tags = el; }, [game]);
  const dmgRef = useCallback((el: HTMLDivElement | null) => { game.overlay.dmgnums = el; }, [game]);
  const damageRef = useCallback((el: HTMLDivElement | null) => { game.overlay.damage = el; }, [game]);
  const pingsRef = useCallback((el: HTMLDivElement | null) => { game.overlay.pings = el; }, [game]);
  const gasmaskRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.gasmask = el; }, [game]);
  const gasHazeRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.gasHaze = el; }, [game]);
  const vehRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.veh = el; }, [game]);
  const perfRef = useCallback((el: HTMLDivElement | null) => { game.overlay.perf = el; }, [game]);
  const thermalRef = useCallback((el: HTMLCanvasElement | null) => { game.overlay.thermal = el; }, [game]);

  const buyState = (id: BuyItemId): string | null => {
    if (hud.cash < BUY_PRICES[id]) return "INSUFFICIENT CASH";
    switch (id) {
      case "plate": return hud.plates >= 8 ? "PLATES FULL" : null;
      case "gasmask": return hud.gasMask >= 11 ? "FITTED" : null;
      case "selfrevive": return hud.hasSelfRevive ? "CARRIED" : null;
      case "uav": return hud.uavCharges >= 3 ? "MAX STACK" : null;
      case "airstrike": return hud.streak === "jet" ? "EQUIPPED - PRESS 5" : hud.streak ? "SLOT FULL" : null;
      case "counterdrone": return hud.droneActive ? "DRONE ONLINE" : hud.streak ? "SLOT FULL" : null;
      case "mortar": return hud.streak ? "SLOT FULL" : null;
      case "loadout": return hud.streak ? "SLOT FULL" : null;
      default: return null;
    }
  };

  const minimap = (
    <button
      type="button"
      aria-label="Open map"
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => game.toggleMap()}
      className="pointer-events-auto relative block overflow-hidden border-2 border-white/45 bg-black/40 shadow-xl"
    >
      <canvas
        ref={minimapRef}
        className={cn("block", touch ? "h-28 w-28 sm:h-36 sm:w-36 short:h-[104px] short:w-[104px]" : "h-48 w-48 short:h-36 short:w-36")}
      />
    </button>
  );

  // Stacked full-width rows: in a side-by-side row the second (tactical/smoke)
  // button's content is wider than its slot and spilled off the right edge.
  const NADE_NAMES: Record<string, string> = {
    frag: "FRAG", sticky: "STICKY CHARGE", thermite: "THERMITE ROD", drill: "BREACH DRILL", c4: "REMOTE C4",
    mine: "SPRING MINE", molotov: "MOLOTOV", knife: "KNIFE", smoke: "SMOKE", stun: "STUN GRENADE",
    flash: "FLASHBANG", pulse: "PULSE SCAN", gas: "TEAR GAS", stim: "COMBAT STIM", scanner: "BIO-SCANNER",
  };
  const nadeLabel = (kind: string, isLethal: boolean) =>
    kind === "knife" ? `KNIFE ${hud.knives}/2`
    : kind === "scanner" ? `BIO-SCANNER ${Math.round(hud.scannerBat * 100)}%`
    : kind === "stim" ? `STIM ${hud.stims}`
    : `${NADE_NAMES[kind] ?? kind.toUpperCase()} ${isLethal ? hud.lethalN : hud.tacticalN}`;
  const nadeAria = (kind: string, isLethal: boolean) =>
    kind === "knife" ? `Throw knife, ${hud.knives} left`
    : kind === "scanner" ? `Bio-Scanner`
    : kind === "stim" ? `Combat stim, ${hud.stims} left`
    : `Throw ${NADE_NAMES[kind] ?? kind}, ${isLethal ? hud.lethalN : hud.tacticalN} left`;
  const nadeCard = (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <button
        type="button"
        tabIndex={-1}
        aria-label={nadeAria(hud.lethal, true)}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => game.input.press("lethal")}
        className="pointer-events-auto flex w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-white/20 bg-black/55 px-1.5 py-0.5 text-xs font-bold"
      >
        <Icon name={hud.lethal === "knife" ? "knife" : "grenade"} className={`h-4 w-4 shrink-0 ${hud.lethal === "knife" && hud.knives === 0 ? "text-[#ffb020]" : "text-[#ffb45a]"}`} />
        <span className={`min-w-0 truncate ${hud.lethal === "knife" && hud.knives === 0 ? "text-[#ffb020]" : ""}`}>{nadeLabel(hud.lethal, true)}</span>
        {!touch && <kbd className="shrink-0 rounded bg-white/15 px-1 text-[10px]">G</kbd>}
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={nadeAria(hud.tactical, false)}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => game.input.press("tactical")}
        className="pointer-events-auto flex w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-white/20 bg-black/55 px-1.5 py-0.5 text-xs font-bold"
      >
        <Icon name="grenade" className="h-4 w-4 shrink-0 text-[#c9ced3]" />
        <span className="min-w-0 truncate">{nadeLabel(hud.tactical, false)}</span>
        {!touch && <kbd className="shrink-0 rounded bg-white/15 px-1 text-[10px]">Q</kbd>}
      </button>
    </div>
  );

  const PERK_BADGES: Record<string, string> = {
    marathon: "MAR", scavenger: "SCV", flak: "FLK",
    tempered: "TMP", rapidmend: "MED", restock: "RST",
    phantom: "PHA", sixthsense: "SIX", amped: "FST",
  };
  const FIELD_ABBR: Record<string, string> = { silent: "SILENT", pod: "POD", crate: "CRATE" };
  const fieldCard = (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`Field upgrade ${FIELD_ABBR[hud.fieldKind] ?? ""}, ${Math.round(hud.fieldFrac * 100)} percent charged`}
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => game.input.press("field")}
      title={`Field Upgrade (X) — ${hud.fieldKind === "silent" ? "Silent Step" : hud.fieldKind === "pod" ? "Interceptor Pod" : "Munitions Crate"}`}
      className={cn(
        "pointer-events-auto relative flex w-full min-w-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-xs font-bold",
        hud.fieldFrac >= 1 ? "border-[#35d8f2]/80 bg-[#0a2e38]/70 text-[#9beaff]" : "border-white/20 bg-black/55 text-white/70",
      )}
    >
      <span className="min-w-0 truncate">{FIELD_ABBR[hud.fieldKind] ?? "FIELD"}{hud.silentT > 0 ? ` ${hud.silentT.toFixed(0)}s` : ""}</span>
      {!touch && <kbd className="shrink-0 rounded bg-white/15 px-1 text-[10px]">X</kbd>}
      <span className="absolute bottom-0 left-0 h-0.5 bg-[#35d8f2]/80" style={{ width: `${Math.max(0, Math.min(1, hud.fieldFrac)) * 100}%` }} />
    </button>
  );
  const weaponCards = hud.arsenal.map((a, i) => (
    <button
      key={a.id}
      type="button"
      tabIndex={-1}
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => game.selectWeapon(a.id)}
      className={cn(
        "pointer-events-auto relative flex min-w-[52px] flex-1 flex-col items-center rounded-sm border px-1 pb-0.5 pt-1 transition-colors",
        a.id === weapon ? "border-pubg bg-black/70 text-white" : "border-white/15 bg-black/40 text-white/55",
      )}
    >
      {!touch && <span className="absolute left-1 top-0 text-[10px] font-bold text-white/50">{i + 1}</span>}
      <WeaponIcon id={a.id} className="h-4 w-10 sm:h-5 sm:w-14 short:h-4" />
      <span className="text-[10px] font-bold leading-tight">
        {WEAPONS[a.id].name} · {a.mag + a.reserve}
      </span>
      <span className="text-[9px] font-bold leading-none text-white/45">{OPTICS[a.optic].name}</span>
    </button>
  ));

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {/* damage / zone screen effects */}
      {low > 0 && (
        <div
          className={cn("absolute inset-0", hud.health < 25 && "animate-pulse")}
          style={{ boxShadow: `inset 0 0 ${80 + low * 120}px rgba(170,0,0,${0.25 + low * 0.65})` }}
        />
      )}
      {hud.outside && <div className="absolute inset-0 bg-blue-600/20 shadow-[inset_0_0_140px_rgba(30,100,255,0.85)]" />}

      <div ref={tagsRef} className="absolute inset-0" />
      <div ref={pingsRef} className="absolute inset-0 overflow-hidden" />
      <canvas ref={gasHazeRef} className="absolute inset-0 h-full w-full" />
      <canvas ref={gasmaskRef} className="absolute inset-0 h-full w-full" />
      <canvas ref={vehRef} className="absolute inset-0 h-full w-full" />
      <div ref={dmgRef} className="absolute inset-0">
        {Array.from({ length: 14 }, (_, i) => (
          <span key={i} className="dmgnum" />
        ))}
      </div>

      {hud.flash > 0.01 && (
        <div className="pointer-events-none absolute inset-0 bg-white" style={{ opacity: Math.min(0.97, hud.flash) }} />
      )}

      {/* infil: dive wind streaks at the screen edges */}
      {hud.infilStage === 3 && hud.airDive > 0.04 && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            opacity: hud.airDive * 0.8,
            background: "repeating-conic-gradient(from 0deg at 50% 50%, transparent 0deg 7deg, rgba(255,255,255,0.05) 7deg 8deg)",
            WebkitMaskImage: "radial-gradient(circle at 50% 50%, transparent 34%, black 78%)",
            maskImage: "radial-gradient(circle at 50% 50%, transparent 34%, black 78%)",
          }}
        />
      )}

      <canvas ref={thermalRef} className="absolute inset-0 h-full w-full" />


      {hud.scopeK > 0.02 &&
        (() => {
          const def = OPTICS[hud.optic];
          const lens = hud.opticAlt && def.lensAlt ? def.lensAlt : def.lens;
          const hiPower = def.zoomFactor >= 6;
          const surround = hiPower ? "rgba(0, 0, 0, 0.97)" : "rgba(8, 10, 14, 0.58)"
          const style = hud.settings.reticleStyle;
          const sway = `translate(calc(-50% + ${hud.scopeSwayX.toFixed(1)}px), calc(-50% + ${hud.scopeSwayY.toFixed(1)}px))`;
          const isThermalScope = hud.thermalOn && def.mode === "thermal";
          return (
            <div
              className="scope absolute inset-0"
              style={{
                opacity: hud.scopeK,
                background: `radial-gradient(circle at 50% 50%, transparent 0, transparent ${lens / 2 - 0.5}vh, ${surround} ${lens / 2 + 1}vh, ${hiPower ? "#000" : surround} ${lens / 2 + 3.5}vh)`,
              }}
            >
              <div
                className="scope-lens absolute left-1/2 top-1/2 overflow-hidden rounded-full"
                style={{
                  width: `${lens}vh`,
                  height: `${lens}vh`,
                  transform: sway,
                  boxShadow: `inset ${hud.scopeShadowX.toFixed(1)}px ${hud.scopeShadowY.toFixed(1)}px 34px rgba(0,0,0,0.55), inset 0 0 46px rgba(0,0,0,0.35)`,
                }}
              >
                {isThermalScope && (
                  <>
                    {/* FLIR sensor scanlines over the real depth-tested pass */}
                    <div
                      className="absolute inset-0 rounded-full"
                      style={{
                        backgroundImage: "repeating-linear-gradient(0deg, rgba(0,0,0,0.14) 0 1px, transparent 1px 3px)",
                        opacity: 0.55,
                      }}
                    />
                    <div className="absolute bottom-[6%] left-[8%] font-mono text-[10px] leading-tight text-emerald-100/85" style={{ textShadow: "0 0 5px rgba(0,0,0,0.95)" }}>
                      <div>FLIR 6.0X · {hud.thermalPal === 1 ? "W-HOT" : "IRON"}</div>
                      <div>{hud.rangeDist > 0 ? `${Math.round(hud.rangeDist)}m` : "---m"}</div>
                      <div className="opacity-70">[SHIFT] STEADY · [T] POLARITY</div>
                    </div>
                  </>
                )}
              </div>
              <svg className="absolute left-1/2 top-1/2" style={{ transform: sway }} width={`${lens}vh`} height={`${lens}vh`} viewBox="0 0 100 100">
                {style === 3 ? (
                  <g>
                    <circle cx="50" cy="50" r="1.1" fill="#4da3ff" />
                    <circle cx="50" cy="50" r="2.4" fill="none" stroke="rgba(77,163,255,0.5)" strokeWidth="0.25" />
                  </g>
                ) : def.retKind === "chevron" && style === 0 ? (
                  <g>
                    <path d="M34 30 L50 47 L66 30" fill="none" stroke="#e8402f" strokeWidth="1.7" />
                    <line x1="50" y1="47" x2="50" y2="54" stroke="#e8402f" strokeWidth="1.2" />
                    <circle cx="50" cy="57" r="1.1" fill="#e8402f" />
                    <g stroke="rgba(0,0,0,0.85)" strokeWidth="0.35">
                      <line x1="50" y1="66" x2="50" y2="100" />
                      <line x1="50" y1="0" x2="50" y2="14" />
                      <line x1="0" y1="57" x2="30" y2="57" />
                      <line x1="70" y1="57" x2="100" y2="57" />
                    </g>
                  </g>
                ) : def.retKind === "holo" && style === 0 ? (
                  <g fill="none" stroke="#e8402f">
                    <circle cx="50" cy="50" r="15" strokeWidth="1.1" />
                    <circle cx="50" cy="50" r="1.3" fill="#e8402f" stroke="none" />
                    <g strokeWidth="0.8">
                      <line x1="50" y1="29" x2="50" y2="35" />
                      <line x1="50" y1="65" x2="50" y2="71" />
                      <line x1="29" y1="50" x2="35" y2="50" />
                      <line x1="65" y1="50" x2="71" y2="50" />
                    </g>
                  </g>
                ) : def.retKind === "tpost" && style === 0 ? (
                  <g>
                    <g stroke="rgba(0,0,0,0.9)" strokeWidth="2.4">
                      <line x1="2" y1="50" x2="40" y2="50" />
                      <line x1="60" y1="50" x2="98" y2="50" />
                      <line x1="50" y1="2" x2="50" y2="38" />
                    </g>
                    <g stroke="#e8402f" strokeWidth="0.5">
                      <line x1="50" y1="58" x2="50" y2="92" />
                      <line x1="44" y1="50" x2="56" y2="50" />
                    </g>
                    <g fill="#e8402f">
                      {[66, 76, 86].map((y) => (
                        <circle key={y} cx="50" cy={y} r="0.8" />
                      ))}
                      <circle cx="50" cy="50" r="1" />
                    </g>
                  </g>
                ) : (
                  <g>
                    {isThermalScope && (
                      <g stroke="rgba(222,255,238,0.8)" strokeWidth={style === 1 ? 0.55 : 0.75}>
                        <line x1="0" y1="50" x2="42" y2="50" />
                        <line x1="58" y1="50" x2="100" y2="50" />
                        <line x1="50" y1="0" x2="50" y2="42" />
                        <line x1="50" y1="58" x2="50" y2="100" />
                      </g>
                    )}
                    <g stroke="rgba(0,0,0,0.85)" strokeWidth={style === 1 ? 0.18 : 0.3}>
                      <line x1="0" y1="50" x2="42" y2="50" />
                      <line x1="58" y1="50" x2="100" y2="50" />
                      <line x1="50" y1="0" x2="50" y2="42" />
                      <line x1="50" y1="58" x2="50" y2="100" />
                    </g>
                    {style === 2 ? (
                      <path d="M38 30 L50 43 L62 30" fill="none" stroke="#e8402f" strokeWidth="1.4" />
                    ) : (
                      <g fill="rgba(0,0,0,0.85)">
                        {[35, 40, 60, 65].map((x) => (
                          <circle key={`h${x}`} cx={x} cy="50" r="0.55" />
                        ))}
                        {[35, 40, 60, 65].map((y) => (
                          <circle key={`v${y}`} cx="50" cy={y} r="0.55" />
                        ))}
                      </g>
                    )}
                    <circle cx="50" cy="50" r="0.8" fill="#e8402f" />
                  </g>
                )}
                {/* BALLISTIC SMART: red drop-compensation dot on the vertical wire */}
                {hud.optic === "ballistic" && hud.rangeLock > 0 && (
                  <circle cx="50" cy={50 + hud.dropK * 46} r="1.15" fill="#ff2d1e" stroke="rgba(255,255,255,0.75)" strokeWidth="0.3" />
                )}
              </svg>
              {/* BALLISTIC SMART: live rangefinder readout */}
              {hud.optic === "ballistic" && (
                <div className="absolute left-[63%] top-[31%] font-mono text-[13px] leading-tight text-amber-300" style={{ textShadow: "0 0 6px rgba(0,0,0,0.9)" }}>
                  <div className="text-[11px] tracking-widest text-amber-200/70">{hud.rangeLock > 0 ? "ZERO" : "RANGE"}</div>
                  <div>{hud.rangeLock > 0 ? `${Math.round(hud.rangeLock)} m` : hud.rangeDist > 0 ? `${Math.round(hud.rangeDist)} m` : "— m"}</div>
                  {hud.rangeLock <= 0 && <div className="text-[10px] text-amber-200/60">[T] LOCK</div>}
                </div>
              )}
              {hud.opticAlt && def.mode !== "thermal" && (
                <div className="absolute bottom-[16%] left-1/2 -translate-x-1/2 font-cond text-[11px] font-semibold tracking-[0.3em] text-white/50">
                  {def.mode === "varzoom" ? "11.0x" : def.mode === "flip" ? "MAGNIFIED 4.5x" : def.mode === "canted" ? "CANTED 1x" : ""}
                </div>
              )}
            </div>
          );
        })()}

      {/* breath-hold steady-aim hint for >=6x glass */}
      {hud.scoped && OPTICS[hud.optic].zoomFactor >= 6 && (
        <div className="absolute bottom-[9%] left-1/2 w-44 -translate-x-1/2 text-center">
          {hud.breathState === 1 ? (
            <>
              <div className="mb-1 font-cond text-[11px] font-semibold tracking-[0.25em] text-cyan-200/90">HOLDING BREATH</div>
              <div className="h-1 overflow-hidden rounded bg-white/15">
                <div className="h-full bg-cyan-300/80" style={{ width: `${Math.min(100, (hud.breathLeft / 4.5) * 100).toFixed(1)}%` }} />
              </div>
            </>
          ) : hud.breathState === 2 ? (
            <div className="font-cond text-[11px] font-semibold tracking-[0.25em] text-amber-200/80">EXHALING…</div>
          ) : (
            <div className="font-cond text-[11px] font-semibold tracking-[0.25em] text-white/45">[SHIFT] HOLD BREATH</div>
          )}
        </div>
      )}

      <div
        ref={crosshairRef}
        data-target="0"
        className={cn("crosshair", weapon === "shotgun" && "crosshair-ring")}
        style={{
          opacity:
            hud.scoped || !onFoot || hud.downed >= 0
              ? 0
              : Math.min(1, Math.max(0, 1 - (hud.aimK - 0.35) / 0.35)),
        }}
      >
        <i /><i /><i /><i /><b />
      </div>

      {/* Frag cook: 4-tick pulsing timer reticle — ticks light per second and
          the whole ring flashes faster as the 4.0 s fuse burns down */}
      {hud.cookK > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 h-0 w-0">
          {[0, 1, 2, 3].map((i) => {
            const a = (i / 4) * Math.PI * 2 - Math.PI / 2;
            const lit = hud.cookK * 4 > i;
            const pulse = 0.45 + 0.55 * Math.abs(Math.sin((hud.cookK * 4 + i * 0.25) * Math.PI * 2));
            return (
              <span
                key={i}
                className="absolute block h-[3px] w-[14px] rounded-full"
                style={{
                  transform: `translate(${Math.cos(a) * 30 - 7}px, ${Math.sin(a) * 30 - 1.5}px) rotate(${(a * 180) / Math.PI}deg)`,
                  background: lit ? "#ff3524" : "rgba(255,255,255,0.55)",
                  opacity: lit ? pulse : 0.55,
                  boxShadow: lit ? "0 0 8px #ff3524" : "none",
                }}
              />
            );
          })}
          <span className="absolute left-1/2 top-[38px] -translate-x-1/2 whitespace-nowrap font-cond text-[10px] font-bold tracking-[0.3em] text-red-400" style={{ opacity: 0.5 + hud.cookK * 0.5 }}>
            {(4 - hud.cookK * 4).toFixed(1)}s
          </span>
        </div>
      )}

      {/* Directional grenade threats orbiting the centre: white = inside splash
          range, pulsing red = inside lethal range */}
      {hud.threats.length > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 h-0 w-0">
          {hud.threats.map((t, i) => {
            const r = 118;
            const x = -Math.sin(t.ang) * r;
            const y = -Math.cos(t.ang) * r;
            return (
              <div
                key={i}
                className="absolute flex items-center justify-center"
                style={{ transform: `translate(${x - 13}px, ${y - 13}px) rotate(${-t.ang}rad)`, color: t.lethal ? "#ff3524" : "#ffffff" }}
              >
                <svg width="26" height="26" viewBox="0 0 26 26" className={t.lethal ? "animate-pulse" : ""}>
                  <path d="M4 20 A11 11 0 0 1 15 4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity="0.9" />
                  <path d="M11 1 L16 5 L10 7 Z" fill="currentColor" />
                </svg>
                <span className="absolute inset-0 flex items-center justify-center">
                  <Icon name="grenade" className="h-3.5 w-3.5" />
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Throw-back: a live enemy frag is inside 2.4 m reach */}
      {hud.throwBack && (
        <div className="pointer-events-none absolute bottom-[30%] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded border border-amber-300/70 bg-black/60 px-3 py-1 font-cond text-sm font-bold tracking-[0.2em] text-amber-200">
          [F] THROW BACK
        </div>
      )}

      {/* Combat-stim blue-white edge flash (first half-second after the jab) */}
      {hud.stimFlash > 0.02 && (
        <div
          className="pointer-events-none absolute inset-0 z-10"
          style={{ opacity: hud.stimFlash, boxShadow: "inset 0 0 140px 40px rgba(160,220,255,0.55)" }}
        />
      )}

      {/* Tear-gas vision: swaying yellow-green haze while exposed without a mask */}
      {hud.gasVision > 0.02 && (
        <div
          className="pointer-events-none absolute inset-0 z-10"
          style={{
            opacity: hud.gasVision * 0.8,
            background: "radial-gradient(circle at 50% 50%, rgba(190,210,60,0.10) 30%, rgba(170,190,40,0.38) 100%)",
            backdropFilter: `blur(${(hud.gasVision * 2.2).toFixed(1)}px)`,
          }}
        />
      )}

      {/* 2x: clean look-through the hollow 3D tube — only a whisper of edge vignette */}
      {onFoot && hud.aiming && !hud.scoped && hud.downed < 0 && hud.optic === "eagle" && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            opacity: hud.aimK * 0.6,
            background: "radial-gradient(circle at 50% 50%, transparent 58%, rgba(0,0,0,0.34) 100%)",
          }}
        />
      )}

      {hud.marker && (
        <div key={hud.marker.id} className={cn("hitmarker", hud.marker.kind)}>
          <i /><i /><i /><i />
          {(hud.marker.kind === "armor" || hud.marker.kind === "break") && (
            <span className={cn("hitmarker-plate", hud.marker.kind === "break" && "break")}>
              <Icon name="vest" className="h-full w-full" />
            </span>
          )}
          {hud.marker.kind === "veh" && (
            <span className="hitmarker-plate veh">
              <Icon name="car" className="h-full w-full" />
            </span>
          )}
        </div>
      )}
      {hud.armorBreakAt > 0 && (
        <div key={hud.armorBreakAt} className="armor-break">
          <Icon name="vest" className="h-9 w-9 text-[#6fc3ff]" />
        </div>
      )}
      {hud.inGas && <div className="gas-vignette" />}
      {hud.lowHp > 0 && <div className="lowhp-vignette" style={{ opacity: hud.lowHp }} />}
      {/* designator binoculars: rangefinder reticle with lock states */}
      {hud.binoc && hud.phase === "playing" && (() => {
        const sky = hud.binocState === "sky";
        const locked = hud.binocState === "locked";
        const ringCls = sky
          ? "border-red-400/90 shadow-[inset_0_0_36px_rgba(255,60,40,0.28)]"
          : locked
            ? "border-emerald-300/90 shadow-[inset_0_0_36px_rgba(52,255,140,0.22)]"
            : "border-amber-300/80 shadow-[inset_0_0_36px_rgba(255,200,80,0.18)]";
        const tickCls = sky ? "bg-red-300/90" : locked ? "bg-emerald-300/90" : "bg-amber-300/90";
        const textCls = sky ? "text-red-300" : locked ? "text-emerald-300" : "text-amber-300";
        const label =
          hud.strikeCd > 0
            ? `AIRSPACE COOLDOWN ${hud.strikeCd}S`
            : sky
              ? "OUT OF RANGE - AIM AT A SURFACE"
              : hud.streak === "mortar"
                ? `CLUSTER MORTAR - CLICK TO MARK - ${hud.binocDist}M`
                : locked
                  ? `TARGET LOCKED - ${hud.binocDist}M - CLICK TO FIRE`
                  : `PRECISION JET STRIKE - ${hud.binocDist}M - CLICK TO LOCK`;
        return (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className={`relative h-44 w-44 rounded-full border-2 ${ringCls}`}>
              <div className={`absolute left-1/2 top-1 h-3 w-0.5 -translate-x-1/2 ${tickCls}`} />
              <div className={`absolute left-1/2 top-1 h-3 w-0.5 -translate-x-1/2 ${tickCls}`} />
              <div className={`absolute bottom-1 left-1/2 h-3 w-0.5 -translate-x-1/2 ${tickCls}`} />
              <div className={`absolute left-1 top-1/2 h-0.5 w-3 -translate-y-1/2 ${tickCls}`} />
              <div className={`absolute right-1 top-1/2 h-0.5 w-3 -translate-y-1/2 ${tickCls}`} />
              <div className={`absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${tickCls}`} />
            </div>
            <div className={`text-shadow absolute left-1/2 top-[calc(50%+104px)] -translate-x-1/2 whitespace-nowrap font-display text-lg tracking-widest ${textCls}`}>
              {label}
            </div>
          </div>
        );
      })()}

      {/* strike radio banner (squelch-prefaced confirmation) */}
      {hud.banner && hud.phase === "playing" && (
        <div className="pointer-events-none absolute left-1/2 top-[15%] -translate-x-1/2 whitespace-nowrap rounded-sm border border-emerald-300/70 bg-black/70 px-3 py-1 shadow-[0_0_18px_rgba(60,255,150,0.25)]">
          <span className="font-display text-sm tracking-widest text-emerald-200">{hud.banner.text}</span>
        </div>
      )}

      {/* enemy counter-radar jam: friendlies stay, hostiles go dark */}
      {hud.radarJammed && hud.phase === "playing" && (
        <div className="pointer-events-none absolute left-1/2 top-[7.5%] -translate-x-1/2 animate-pulse whitespace-nowrap rounded-sm border border-red-400/80 bg-black/70 px-3 py-1">
          <span className="font-display text-sm tracking-widest text-red-300">RADAR JAMMED</span>
        </div>
      )}

      {/* slot-5 streak chip, bottom-right */}
      {hud.phase === "playing" && !hud.binoc && hud.streak && (
        <div className={`text-shadow absolute bottom-[21%] right-[7%] flex items-center gap-2 whitespace-nowrap rounded-sm border bg-black/60 px-2.5 py-1 text-xs font-bold tracking-widest ${
          hud.streak === "jet"
            ? "border-amber-300/70 text-amber-200"
            : hud.streak === "mortar"
              ? "border-orange-400/70 text-orange-200"
              : hud.streak === "loadout"
                ? "border-teal-300/70 text-teal-200"
                : "border-cyan-300/70 text-cyan-200"
        }`}>
          <span className="rounded bg-white/15 px-1.5 py-0.5">5</span>
          <span>{STREAK_INFO[hud.streak].name}</span>
          {(hud.streak === "jet" || hud.streak === "mortar") && hud.strikeCd > 0 ? (
            <span className="text-orange-300">CD {hud.strikeCd}S</span>
          ) : (
            <span className="text-emerald-300">READY</span>
          )}
        </div>
      )}
      {hud.phase === "playing" && hud.nearCrate && !hud.buyOpen && (
        <div className="text-shadow absolute bottom-[29%] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-sm border border-[#35d8f2]/60 bg-black/55 px-2 py-0.5 text-xs font-bold tracking-widest text-[#9beaff]">
          [F] MUNITIONS CRATE — REFILL
        </div>
      )}
      {hud.phase === "playing" && hud.nearLoadoutCrate && !hud.loadoutPicker && (
        <div className="text-shadow absolute bottom-[25%] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-sm border border-teal-300/60 bg-black/55 px-2 py-0.5 text-xs font-bold tracking-widest text-teal-200">
          [F] LOADOUT DROP - CHOOSE KIT
        </div>
      )}
      {hud.phase === "playing" && hud.buyNear >= 0 && !hud.buyOpen && (
        <div className="text-shadow absolute bottom-[25%] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-sm border border-emerald-300/50 bg-black/55 px-2 py-0.5 text-xs font-bold tracking-widest text-emerald-200">
          [F] OPEN BUY STATION
        </div>
      )}

      {/* tactical contract status (left HUD) */}
      {hud.contractKind && hud.phase === "playing" && (
        <div className="absolute left-3 top-[30%] w-44 rounded-sm border border-amber-300/40 bg-black/60 px-2.5 py-2 text-amber-100">
          <div className="flex items-baseline justify-between">
            <span className="font-display text-sm tracking-wider text-[#ffd23a]">
              {hud.contractKind === "bounty" ? "BOUNTY" : "INTEL RECON"}
            </span>
            <span className="text-xs font-bold tabular-nums text-amber-200/90">
              {Math.floor(hud.contractT / 60)}:{String(Math.floor(hud.contractT % 60)).padStart(2, "0")}
            </span>
          </div>
          {hud.contractKind === "bounty" ? (
            <div className="mt-1.5">
              <div className="text-[10px] font-bold tracking-widest text-amber-200/70">THREAT PROXIMITY</div>
              <div className="mt-1 flex gap-1">
                {[1, 2, 3].map((i) => (
                  <div key={i} className={`h-2.5 flex-1 ${i <= hud.contractBars ? "bg-[#ffd23a]" : "bg-white/15"}`} />
                ))}
              </div>
              <div className="mt-1 text-[11px] font-semibold text-amber-100/80">Reward $3,000 + 2 plates</div>
            </div>
          ) : (
            <div className="mt-1.5">
              <div className="text-[10px] font-bold tracking-widest text-amber-200/70">
                UPLINK {hud.contractProg >= 0 ? `${Math.round(hud.contractProg * 100)}%` : ""}
              </div>
              <div className="mt-1 h-2 w-full bg-white/15">
                <div className="h-full bg-[#ffd23a] transition-[width] duration-150" style={{ width: `${Math.round(hud.contractProg * 100)}%` }} />
              </div>
              <div className="mt-1 text-[11px] font-semibold text-amber-100/80">Reward $2,000 + next zone intel</div>
            </div>
          )}
        </div>
      )}

      {/* stacked score popups, +110px right of the crosshair */}
      <div className="absolute left-[calc(50%+110px)] top-[44%] flex flex-col items-start gap-0.5 portrait:left-auto portrait:right-[6%] portrait:top-[30%] portrait:items-end">
        {hud.pop.slice(-4).map((pp) => {
          const m = pp.text.match(/^(\+\$?[\d,]+)\s+(.*)$/);
          return (
            <div
              key={pp.id}
              className="pop whitespace-nowrap font-cond text-[22px] font-semibold tracking-wide tabular-nums short:text-lg"
            >
              {m ? (
                <>
                  <span style={{ color: POP_COLORS[pp.kind] ?? "#f5b027" }}>{m[1]}</span>{" "}
                  <span className="text-white">{m[2]}</span>
                </>
              ) : (
                <span style={{ color: POP_COLORS[pp.kind] ?? "#f5b027" }}>{pp.text}</span>
              )}
            </div>
          );
        })}
      </div>

      <div ref={damageRef} className="absolute inset-0">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="damage-arc" />
        ))}
      </div>

      {/* compass */}
      <div className="absolute left-1/2 top-2 flex -translate-x-1/2 flex-col items-center">
        <canvas ref={compassRef} className={cn("h-8", touch ? "w-[min(300px,34vw)] portrait:w-[50vw]" : "w-[min(440px,42vw)]")} />
        <span className="text-shadow text-[11px] font-bold tracking-[0.3em] text-white/85">{hud.location}</span>
      </div>

      {/* score, level, zone */}
      <div className={cn("absolute left-2 top-2 flex items-start gap-2 sm:left-4 sm:top-3 portrait:top-16", !touch && "flex-col")}>
        {!touch && minimap}
        {touch && (
          <>
            <button
              type="button"
              aria-label="Pause"
              onClick={() => game.pause()}
              className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-sm border border-white/30 bg-black/55"
            >
              <Icon name="pause" className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="Inspect weapon"
              onClick={() => game.input.press("inspect")}
              className="pointer-events-auto flex h-10 items-center rounded-sm border border-white/30 bg-black/55 px-2 text-xs font-bold tracking-wider"
            >
              INSP
            </button>
          </>
        )}
        <div className="text-shadow leading-none">
          <div className="text-[11px] font-bold tracking-[0.2em] text-white/80">{hud.mode === "campaign" ? `LEVEL ${hud.level}` : hud.mode === "ffa" ? "SOLO" : "TEAM"}</div>
          <div className="font-display text-3xl text-pubg sm:text-4xl short:text-2xl">{hud.score.toLocaleString()}</div>
          {hud.zoneLabel && (
            <div className={cn("mt-1 inline-flex items-center gap-1.5 rounded-sm bg-black/50 px-2 py-1 text-[11px] font-bold tracking-wider", hud.zoneWarn && "text-[#6fb0ff]")}>
              <span className="h-2 w-2 rounded-full border-2 border-[#4b93ff]" />
              {hud.zoneLabel}
            </div>
          )}
        </div>
        {!touch && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Pause"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => game.pause()}
            className="pointer-events-auto ml-1 flex h-9 w-9 items-center justify-center rounded-sm border border-white/25 bg-black/50 hover:bg-black/80"
          >
            <Icon name="pause" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* alive / kills / feed (+ minimap on touch) */}
      <div className="absolute right-2 top-2 flex items-start gap-2 sm:right-4 sm:top-3 portrait:top-16">
        <div className="flex flex-col items-end gap-1">
          <div className={cn("flex gap-2", touch && "flex-col items-end gap-1 sm:flex-row")}>
            <Counter value={hud.alive} label="ALIVE" />
            <Counter value={hud.teamsAlive} label="TEAMS" />
            <Counter value={hud.kills} label="KILLS" />
          </div>
          {hud.team.length > 0 && (
            <ul className="mt-1 w-44 border border-white/20 bg-black/55 px-2 py-1 text-[11px] font-bold leading-4">
              {hud.team.map((m) => {
                const vp = hud.voicePeers.find((v) => v.name === m.name);
                return (
                  <li key={m.name} className="flex items-center gap-1.5">
                    <span className={cn("w-20 truncate", vp?.speaking && "text-[#7dffb0]")}>{m.name}</span>
                    <span className="h-1.5 flex-1 bg-white/15">
                      <span className="block h-full bg-[#4db2ff]" style={{ width: `${m.alive ? Math.min(100, m.hp) : 0}%` }} />
                    </span>
                    {vp && (
                      <button
                        type="button"
                        className="pointer-events-auto shrink-0"
                        title={vp.muted ? "Unmute teammate" : "Mute teammate"}
                        onClick={() => game.setVoiceMuted(vp.slot, !vp.muted)}
                      >
                        <Icon name={vp.muted ? "speakerOff" : "speaker"} className={cn("h-3.5 w-3.5", vp.muted ? "text-red-400" : "text-white/60")} />
                      </button>
                    )}
                    <span className="w-8 text-right text-white/70">{m.alive ? `${m.kills} K` : "DOWN"}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {hud.uavActive && <div className="mt-1 rounded-sm bg-[#0d3b22]/80 px-2 py-0.5 text-xs font-bold tracking-widest text-[#7dffb0]">{hud.advancedUav ? "ADVANCED UAV" : "UAV ONLINE"}</div>}
          {hud.droneActive && <div className="mt-1 rounded-sm bg-[#3b1d0d]/80 px-2 py-0.5 text-xs font-bold tracking-widest text-[#ffb45a]">COUNTER-RADAR ACTIVE</div>}
          {hud.stimActive && <div className="rounded-sm bg-[#07303b]/80 px-2 py-0.5 text-xs font-bold tracking-widest text-[#4df3ff]">STIM SURGE</div>}
          {hud.spectating && <div className="mt-1 rounded-sm bg-black/55 px-2 py-0.5 text-xs font-bold tracking-widest text-[#2ee6ff]">SPECTATING {hud.spectating}</div>}
        </div>
        {touch && minimap}
      </div>

      {!touch && (
        <div className="absolute bottom-4 right-4 flex w-60 flex-col items-end gap-2">
          <div className="flex w-full gap-2">
            <div className="min-w-0 flex-1">{nadeCard}</div>
            <div className="w-[104px] shrink-0 self-end">{fieldCard}</div>
          </div>
          <div className="text-shadow flex items-baseline gap-2 leading-none">
            <span className="text-sm font-bold tracking-[0.2em] text-white/70">{def.name} · {def.mode}</span>
            <span className={cn("ammo-num text-6xl short:text-4xl", ammo.mag <= def.mag * 0.25 && "text-[#ff6a55]")}>{ammo.mag}</span>
            <span className="ammo-num text-2xl text-white/65">{ammo.reserve}</span>
          </div>
          <div className="flex w-full gap-1">{weaponCards}</div>
        </div>
      )}

      {/* announcements */}
      {hud.toast && (
        <div key={hud.toast.id} className="toast text-shadow absolute left-1/2 top-[17%] w-[92vw] max-w-2xl text-center short:top-[19%] portrait:top-[23%]">
          <div className={cn("font-display text-3xl leading-none tracking-wide sm:text-5xl short:text-3xl", TOAST_TONES[hud.toast.tone])}>
            {hud.toast.title}
          </div>
          {hud.toast.sub && <div className="mt-1 text-sm font-bold tracking-wider text-white/90 sm:text-base">{hud.toast.sub}</div>}
        </div>
      )}

      {hud.reload >= 0 && playing && <ProgressRing value={hud.reload} label="RELOADING" />}
      {hud.heal >= 0 && playing && <ProgressRing value={hud.heal} label="HEALING" />}
      {hud.plating >= 0 && playing && <ProgressRing value={hud.plating} label="ARMOR PLATE" />}

      {/* vitals + weapons */}
      <div className={cn("absolute bottom-2 flex flex-col gap-1.5 sm:bottom-4", touch ? "left-1/2 w-[min(270px,36vw)] -translate-x-1/2 items-center portrait:w-[70vw]" : "left-4 w-[min(400px,36vw)] items-start")}>
        {touch && <div className="flex w-full justify-start gap-1 overflow-x-auto pb-1">{weaponCards}</div>}

        {touch && <div className="text-shadow flex items-baseline gap-2 leading-none">
          <span className={cn("ammo-num text-4xl sm:text-5xl short:text-3xl", ammo.mag <= def.mag * 0.25 && "text-[#ff6a55]")}>{ammo.mag}</span>
          <span className="ammo-num text-xl text-white/65">/ {ammo.reserve}</span>
          <span className="text-[11px] font-bold tracking-[0.2em] text-white/60">{def.mode}</span>
          {touch && <span className="ml-1 min-w-0 self-center [width:92px]">{nadeCard}</span>}
          {touch && <span className="ml-1 min-w-0 self-center [width:92px]">{fieldCard}</span>}
        </div>}

        {/* kill feed: bottom-left, just above the armor panel */}
        {hud.feed.length > 0 && (
          <ul className="mb-1 flex flex-col items-start gap-1">
            {hud.feed.map((f) => (
              <li key={f.id} className="feed flex items-center gap-1.5 whitespace-nowrap rounded-sm bg-black/55 px-2 py-0.5 text-xs font-semibold sm:text-sm" style={{ borderLeft: "3px solid #f2a900" }}>
                <span className={f.killer === "You" ? "text-pubg" : "text-[#ffb4a8]"}>{f.killer}</span>
                <span className="text-white/60">[{f.weapon}] eliminated</span>
                {f.headshot && <span className="text-[#ff6a55]">◉</span>}
                <span>{f.victim}</span>
                <span className="text-white/45">{f.distance}m</span>
              </li>
            ))}
          </ul>
        )}
        <div className={cn("flex w-full items-end gap-2", !touch && "flex-wrap")}>
          <div className="flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold">
            <Icon name="medkit" className="h-4 w-4 text-[#ff6a6a]" />
            {hud.medkits}
            {!touch && <kbd className="ml-0.5 rounded bg-white/15 px-1 text-[10px]">H</kbd>}
          </div>
          <div className="flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold">
            <Icon name="vest" className="h-4 w-4 text-[#6fb7ff]" />
            {hud.plates}
            {!touch && <kbd className="ml-0.5 rounded bg-white/15 px-1 text-[10px]">4</kbd>}
          </div>
          <div className="flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold tabular-nums text-[#7dff6a]">
            ${hud.cash.toLocaleString()}
          </div>
          {hud.trophies > 0 && (
            <button
              type="button"
              onClick={() => game.input.press("trophy")}
              className="pointer-events-auto flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold text-[#53d8ff]"
            >
              TROPHY ×{hud.trophies}
              {!touch && <kbd className="ml-0.5 rounded bg-white/15 px-1 text-[10px]">N</kbd>}
            </button>
          )}
          {hud.stims > 0 && (
            <div className="flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold text-[#4df3ff]">
              STIM ×{hud.stims}
              {!touch && <kbd className="ml-0.5 rounded bg-white/15 px-1 text-[10px]">B</kbd>}
            </div>
          )}
          {hud.uavCharges > 0 && !hud.uavActive && (
            <div className="flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold text-[#7dffb0]">
              UAV ×{hud.uavCharges}
              {!touch && <kbd className="ml-0.5 rounded bg-white/15 px-1 text-[10px]">U</kbd>}
            </div>
          )}
          {hud.online !== "off" &&
            (hud.voiceOn ? (
              <button
                type="button"
                onClick={() => game.toggleVoiceChannel()}
                title="Voice channel — Y to switch ALL / TEAM"
                className={cn(
                  "pointer-events-auto flex items-center gap-1 rounded-sm px-1.5 py-1 text-sm font-bold",
                  hud.voiceTalking ? "bg-[#1d6b34] text-white" : "bg-black/55 text-white/85",
                )}
              >
                <Icon name="mic" className="h-4 w-4" />
                {hud.voiceChannel === "all" ? "ALL" : "TEAM"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => game.enableMic()}
                title="Enable microphone for voice chat"
                className="pointer-events-auto flex items-center gap-1 rounded-sm bg-black/55 px-1.5 py-1 text-sm font-bold text-white/70"
              >
                <Icon name="mic" className="h-4 w-4 text-white/50" /> MIC OFF
              </button>
            ))}
          <div className={cn("flex-1", !touch && "order-last basis-full")}>
            <div className="mb-0.5 flex h-1.5 items-center gap-1" title="Armor plates">
              {(hud.perk2 === "tempered" ? [0, 1] : [0, 1, 2]).map((i) => {
                const segMax = hud.perk2 === "tempered" ? 75 : 50;
                const fill = Math.max(0, Math.min(1, (hud.armorAbs - i * segMax) / segMax));
                return (
                  <div key={i} className={cn("h-full flex-1 bg-black/45", hud.perk2 === "tempered" && "shadow-[0_0_6px_rgba(53,242,255,0.35)]")}>
                    <div
                      className={cn("h-full transition-[width] duration-150", hud.perk2 === "tempered" ? "bg-[#35f2ff]" : "bg-[#4ea8ff]")}
                      style={{
                        width: `${fill * 100}%`,
                        ...(hud.plateFlash > 0.03 && fill >= 0.97
                          ? { background: `rgba(255,255,255,${Math.max(hud.plateFlash * 0.9, 0.45)})` }
                          : {}),
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mb-0.5 flex items-center gap-1">
              {[hud.perk1, hud.perk2, hud.perk3].filter(Boolean).map((pk, i) => (
                <span
                  key={`${pk}-${i}`}
                  title={pk.toUpperCase()}
                  className="rounded-sm border border-white/25 bg-black/55 px-1 py-px text-[8px] font-bold leading-tight tracking-wider text-white/75"
                >
                  {PERK_BADGES[pk] ?? pk.slice(0, 3).toUpperCase()}
                </span>
              ))}
              {hud.scannerUp && <span className="rounded-sm border border-emerald-300/50 bg-emerald-950/60 px-1 py-px text-[8px] font-bold leading-tight tracking-wider text-emerald-200">SCANNING</span>}
            </div>
            <div className={cn("relative border border-white/40 bg-black/55", touch ? "h-4" : "h-5")}>
              <div
                className={cn("h-full transition-[width] duration-150", hud.health > 50 ? "bg-white/90" : hud.health > 25 ? "bg-[#f2b33d]" : "bg-[#e8402f]")}
                style={{ width: `${Math.max(0, hud.health)}%` }}
              />
              <span className="absolute inset-0 flex items-center justify-center text-[11px] font-bold text-white mix-blend-difference">
                {Math.max(0, hud.health)}
              </span>
            </div>
            <div className="mt-0.5 flex h-1 items-center gap-1" title="Tactical sprint stamina">
              <div className="h-full flex-1 bg-black/40">
                <div
                  className={cn("h-full transition-[width] duration-100", hud.stamina > 0.25 ? "bg-[#ffd21f]/80" : "bg-[#ff6a3d]/90")}
                  style={{ width: `${Math.max(0, Math.min(1, hud.stamina)) * 100}%` }}
                />
              </div>
            </div>
          </div>
          <div className="w-16 text-right text-[10px] font-bold leading-tight tracking-wider text-white/70">
            {touch && <div className="text-pubg">{hud.stateName}</div>}
            {hud.sprintLock && <div className="text-pubg">SPRINT LOCK</div>}
            {hud.lean !== 0 && <div>PEEK {hud.lean < 0 ? "‹" : "›"}</div>}
            {hud.helmet && <div className="text-[#8fe06a]">HELMET</div>}
          </div>
        </div>
      </div>

      {(hud.infilStage === 1 || hud.infilStage === 2) && (
        <div
          className={`pointer-events-none absolute bottom-[24%] left-4 font-cond transition-opacity duration-700 sm:left-6 ${stampGone ? "opacity-0" : "opacity-100"}`}
        >
          <div className="text-sm font-bold tracking-[0.25em] text-[#ffb84d]">{stampLines[0] ?? ""}</div>
          <div className="text-base font-semibold tracking-[0.18em] text-white">{stampLines[1] ?? ""}</div>
          <div className="text-xs tracking-[0.14em] text-white/55">{stampLines[2] ?? ""}</div>
        </div>
      )}

      {playing && (hud.air !== 0) && (
        <div className="absolute bottom-[23%] left-1/2 flex -translate-x-1/2 flex-col items-center gap-2 portrait:bottom-[42%]">
          {hud.air !== 1 && <span className="text-shadow font-display text-3xl">{hud.altitude} m</span>}
          <span className="text-shadow whitespace-nowrap text-sm font-bold tracking-widest">
            {hud.air === 1
              ? hud.canJump ? (touch ? "CHOOSE YOUR DROP" : "PRESS SPACE TO JUMP") : "APPROACHING THE ISLAND…"
              : hud.air === 2
                ? touch ? "PUSH STICK TO GLIDE · LOOK DOWN TO DIVE" : "WASD TO GLIDE · LOOK DOWN TO DIVE · SPACE OPENS CHUTE"
                : touch ? "STEER TO LAND · CUT CHUTE TO DIVE FAST" : "STEER TO LAND · C CUTS CHUTE — SPACE REOPENS"}
          </span>
          {hud.air === 1 && (
            <div className="flex items-center gap-2">
              {hud.canJump && (
                <span className="rounded-full bg-[#3fae4a] px-3 py-0.5 font-cond text-sm font-bold tracking-widest text-white shadow-[0_0_14px_rgba(63,174,74,0.7)]">
                  JUMP READY
                </span>
              )}
              <span className="rounded-sm bg-black/55 px-2 py-0.5 font-cond text-xs font-semibold tracking-wider text-white/80">
                IN PLANE: <span className="tabular-nums text-[#ffb84d]">{hud.inPlane}</span>
              </span>
              {!touch && <span className="rounded-sm bg-black/55 px-2 py-0.5 font-cond text-xs font-semibold tracking-wider text-white/80">[M] TACTICAL MAP</span>}
              {!touch && <span className="rounded-sm bg-black/55 px-2 py-0.5 font-cond text-xs font-semibold tracking-wider text-white/80">[ALT] PING DROP</span>}
            </div>
          )}
          {touch && ((hud.air === 1 && hud.canJump) || hud.air === 2 || hud.air === 3) && (
            <button type="button" onClick={() => game.input.press("jump")} className="pointer-events-auto rounded-sm bg-pubg px-6 py-1.5 font-display text-2xl text-black">
              {hud.air === 1 ? "JUMP" : hud.air === 2 ? "OPEN CHUTE" : "CUT CHUTE"}
            </button>
          )}
        </div>
      )}

      {(hud.infilStage === 3 || hud.infilStage === 4) && (
        <div className="pointer-events-none absolute right-[6%] top-1/2 flex -translate-y-1/2 flex-col items-center gap-1.5">
          <div className="font-cond text-base font-bold tabular-nums text-white">
            {hud.altitude}
            <span className="text-xs text-white/60"> m</span>
          </div>
          <div className="relative h-56 w-1.5 rounded-full bg-white/15">
            <div
              className="absolute bottom-0 w-full rounded-full bg-gradient-to-t from-[#ffb84d] to-white"
              style={{ height: `${Math.min(100, (hud.altitude / 170) * 100)}%` }}
            />
            <div className="absolute -left-[5px] h-[2px] w-4 bg-[#ff7a2a]" style={{ bottom: `${(18 / 170) * 100}%` }} />
          </div>
          <div className="font-cond text-base font-bold tabular-nums text-[#ffb84d]">
            {hud.fallSpeed}
            <span className="text-xs text-white/60"> m/s</span>
          </div>
          {hud.infilStage === 3 ? (
            <div className="mt-1 whitespace-nowrap rounded-sm bg-black/55 px-2 py-1 font-cond text-xs font-semibold tracking-wider text-white/85">
              [SPACE] DEPLOY PARACHUTE
            </div>
          ) : (
            <div className="mt-1 whitespace-nowrap rounded-sm bg-black/55 px-2 py-1 font-cond text-xs font-semibold tracking-wider text-white/85">
              [C] CUT PARACHUTE
            </div>
          )}
        </div>
      )}

      {playing && hud.chuteReady && (
        <div className="absolute bottom-[30%] left-1/2 -translate-x-1/2">
          <button type="button" onClick={() => game.input.press("jump")} className="pointer-events-auto whitespace-nowrap rounded-sm bg-pubg px-5 py-1.5 font-display text-2xl text-black">
            {touch ? "OPEN CHUTE" : "[SPACE] OPEN PARACHUTE"}
          </button>
        </div>
      )}

      {playing && hud.doorPrompt && !touch && (
        <div className="absolute left-1/2 top-[63%] -translate-x-1/2 whitespace-nowrap rounded-sm bg-black/70 px-3 py-1 text-sm font-bold">
          {hud.doorPrompt}
        </div>
      )}
      {playing && hud.cratePrompt && !touch && (
        <div className="absolute left-1/2 top-[66%] -translate-x-1/2 whitespace-nowrap rounded-sm border border-cyan-200/40 bg-black/70 px-3 py-1 text-sm font-bold text-[#e8fbff]">
          {hud.cratePrompt}
        </div>
      )}
      {playing && hud.trainPrompt && !touch && (
        <div className="absolute left-1/2 top-[69%] -translate-x-1/2 whitespace-nowrap rounded-sm border border-amber-200/50 bg-black/70 px-3 py-1 text-sm font-bold text-[#ffe9c4]">
          {hud.trainPrompt}
        </div>
      )}
      {playing && hud.zipPrompt && !touch && (
        <div className="absolute left-1/2 top-[60%] -translate-x-1/2 whitespace-nowrap rounded-sm border border-orange-300/50 bg-black/70 px-3 py-1 text-sm font-bold text-[#ffe9d6]">
          {hud.zipPrompt}
        </div>
      )}
      {playing && hud.groundWep && (
        <div className={`absolute bottom-[21%] left-1/2 -translate-x-1/2 rounded border px-4 py-2 text-center backdrop-blur-sm ${hud.groundWep.gold ? "border-amber-300 bg-amber-950/60 shadow-[0_0_18px_rgba(255,194,51,0.45)]" : "border-sky-300/70 bg-black/65"}`}>
          <div className="flex items-center justify-center gap-2">
            <span className="font-display text-lg font-bold tracking-wider text-white">{hud.groundWep.name}</span>
            <span className="rounded-sm bg-white/15 px-1.5 py-0.5 text-[10px] font-bold tracking-widest text-white/85">{hud.groundWep.cls}</span>
            {hud.groundWep.gold && <span className="rounded-sm bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold tracking-widest text-black">BLUEPRINT</span>}
          </div>
          {hud.groundWep.atts.length > 0 && (
            <div className="mt-1 flex items-center justify-center gap-1">
              {hud.groundWep.atts.map((a) => (
                <span key={a} className="rounded-sm bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-white/75">{a}</span>
              ))}
            </div>
          )}
          <div className="mt-1 text-xs font-bold text-white/90">[F] EQUIP / SWAP</div>
        </div>
      )}
      {playing && hud.chutePrompt && (
        <div className="absolute left-1/2 top-[58%] -translate-x-1/2 whitespace-nowrap rounded-sm bg-black/70 px-3 py-1 text-sm font-bold text-white">
          [SPACE] DEPLOY PARACHUTE
        </div>
      )}
      {playing && hud.sliding && (
        <div className="text-shadow absolute left-1/2 top-[60%] -translate-x-1/2 font-display text-2xl tracking-widest text-pubg">SLIDE</div>
      )}
      {playing && hud.vehicle === "enter" && !touch && hud.vehiclePrompt && (
        <div className="absolute left-1/2 top-[63%] flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-sm bg-black/70 px-3 py-1 text-sm font-bold">
          {hud.vehiclePrompt.split("|").map((tok) => {
            const [key, label] = tok.split(":");
            return (
              <span key={tok} className="flex items-center gap-1.5">
                <kbd className="key">{key}</kbd> {label}
              </span>
            );
          })}
        </div>
      )}
      {playing && hud.vehicle === "driving" && (
        <div className="text-shadow absolute left-1/2 top-[62%] -translate-x-1/2 text-center">
          <span className="font-display text-4xl">{hud.speed}</span> <span className="text-xs font-bold">KM/H</span>
          {!touch && <div className="text-xs font-bold text-white/70">E to get out · Shift to boost · Tab switch seat</div>}
          {touch && (
            <button type="button" onClick={() => game.input.press("inventory")} className="pointer-events-auto mt-1 whitespace-nowrap rounded-sm bg-pubg px-4 py-1 font-display text-lg text-black">
              SWITCH SEAT
            </button>
          )}
        </div>
      )}

      {hud.needsClick && !hud.mapOpen && (
        <div className="absolute left-1/2 top-[68%] -translate-x-1/2 whitespace-nowrap rounded bg-black/70 px-4 py-1.5 text-center text-sm font-bold tracking-wide">
          Click to aim with the mouse <span className="text-white/60">· or use ← → ↑ ↓ + J</span>
        </div>
      )}

      {hud.respawnIn >= 0 && (
        <div className="absolute inset-x-0 top-[28%] text-center">
          <div className="text-shadow font-display text-5xl tracking-wide text-[#7dff6a]">
            {hud.settings.variant === "surge" ? "SURGE REDEPLOY" : "RESURGENCE"}
          </div>
          <div className="text-shadow mt-1 text-lg font-bold text-white/90">Redeploying in {hud.respawnIn}s</div>
        </div>
      )}

      {hud.arenaText && (
        <div className="pointer-events-none absolute inset-x-0 top-[24%] text-center">
          <div className="text-shadow font-display text-8xl tracking-widest text-amber-400">{hud.arenaText}</div>
          {hud.arenaText === "FIGHT!" && <div className="mt-1 text-sm font-bold tracking-[0.3em] text-amber-200/90">DETENTION ARENA</div>}
        </div>
      )}

      {hud.fadeK > 0.01 && (
        <div className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: hud.fadeK }} />
      )}

      <div ref={perfRef} className="pointer-events-none absolute left-2 top-2 z-30 whitespace-pre-line rounded-sm bg-black/60 px-2 py-1 font-mono text-[10px] leading-tight text-emerald-200 empty:hidden" />
      {hud.silentT > 0 && <div className="silent-vignette" />}
      {hud.sense.left > 0.01 && <div className="sense-edge sense-l" style={{ opacity: hud.sense.left * 0.35 }} />}
      {hud.sense.right > 0.01 && <div className="sense-edge sense-r" style={{ opacity: hud.sense.right * 0.35 }} />}
      {hud.sense.bottom > 0.01 && <div className="sense-edge sense-b" style={{ opacity: hud.sense.bottom * 0.35 }} />}

      {hud.downed >= 0 && (
        <div
          className="absolute inset-0 flex animate-pulse flex-col items-center justify-center"
          style={{ background: "radial-gradient(ellipse at center, rgba(120,8,8,0.12) 35%, rgba(150,10,10,0.55) 100%)" }}
        >
          <div className="font-display text-6xl text-[#ff6a55]">DOWNED</div>
          <div className="text-lg font-bold text-white/95">{hud.downed}s until you bleed out</div>
          {/* 100 HP bleed-out bar */}
          <div className="mt-1 h-2 w-64 overflow-hidden rounded bg-black/60 outline outline-1 outline-red-500/50">
            <div className="h-full bg-gradient-to-r from-red-700 to-red-400" style={{ width: `${Math.round(hud.bleedFrac * 100)}%` }} />
          </div>
          <div className="mt-1 text-sm font-bold tracking-widest text-white">
            {hud.selfRevive >= 0 ? `HOLD [F] SELF-REVIVE — ${Math.round(hud.selfRevive * 100)}%` : hud.reviving ? "A team-mate is reviving you…" : "WAIT FOR TEAMMATE"}
          </div>
          {hud.selfRevive >= 0 && (
            <div
              className="mt-3 flex h-20 w-20 items-center justify-center rounded-full"
              style={{ background: `conic-gradient(#8fe06a ${hud.selfRevive * 360}deg, rgba(255,255,255,0.15) 0deg)` }}
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-black/75 text-sm font-bold text-white">
                {Math.round(hud.selfRevive * 100)}%
              </div>
            </div>
          )}
        </div>
      )}

      {hud.invOpen && (
        <div className="pointer-events-auto absolute left-2 top-1/2 w-56 -translate-y-1/2 border-l-4 border-pubg bg-black/80 p-3 text-sm short:left-4">
          <div className="mb-1 font-display text-xl tracking-wider">INVENTORY</div>
          {hud.team.length > 0 && (
            <div className="mb-2 border-b border-white/15 pb-1">
              {hud.team.map((m) => (
                <div key={m.name} className="flex justify-between font-bold">
                  <span>{m.name}</span>
                  <span className={m.alive ? "text-[#8fe06a]" : "text-[#ff6a55]"}>{m.alive ? `${m.hp} HP` : "DOWN"}</span>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-0.5 font-semibold text-white/85">
            {hud.arsenal.map((a) => (
              <div key={a.id} className="flex justify-between">
                <span>{a.id.toUpperCase()}</span>
                <span>{a.mag} / {a.reserve}</span>
              </div>
            ))}
            <div className="flex justify-between"><span>Armor plates</span><span>{hud.plates}</span></div>
            <div className="flex justify-between"><span>Medkits</span><span>{hud.medkits}</span></div>
            <div className="flex justify-between"><span>Lethal — {NADE_NAMES[hud.lethal] ?? hud.lethal}</span><span>{hud.lethal === "knife" ? `${hud.knives}/2` : hud.lethalN}</span></div>
            <div className="flex justify-between"><span>Tactical — {NADE_NAMES[hud.tactical] ?? hud.tactical}</span><span>{hud.tactical === "scanner" ? `${Math.round(hud.scannerBat * 100)}%` : hud.tactical === "stim" ? hud.stims : hud.tacticalN}</span></div>
          </div>
          <div className="mt-1 text-[11px] text-white/50">Tab to close</div>
        </div>
      )}

      {hud.buyOpen && hud.phase === "playing" && (
        <div className="pointer-events-auto absolute left-1/2 top-1/2 w-[min(350px,92vw)] -translate-x-1/2 -translate-y-1/2 border border-emerald-300/50 bg-black/85 p-3 shadow-2xl">
          <div className="flex items-baseline justify-between">
            <span className="font-display text-xl tracking-wider text-[#7dff6a]">BUY STATION</span>
            <span className="text-[11px] font-bold tracking-widest text-white/60">{hud.buyStation}</span>
          </div>
          <div className="mt-0.5 text-sm font-bold text-[#7dff6a]">${hud.cash.toLocaleString()}</div>
          <div className="mt-2 space-y-1">
            {BUY_MENU.map((item, i) => {
              const why = buyState(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!!why}
                  onClick={() => game.buyItem(item.id)}
                  className="flex w-full items-center justify-between gap-2 border border-white/15 bg-white/5 px-2 py-1.5 text-left transition-colors hover:border-emerald-300/60 disabled:opacity-40"
                >
                  <span>
                    <span className="block text-sm font-bold text-white">
                      {i < 9 && <span className="mr-1.5 inline-block rounded bg-emerald-300/20 px-1 text-[10px] font-bold text-emerald-200">[{i + 1}]</span>}
                      {item.label}
                    </span>
                    <span className="block text-[11px] font-semibold text-white/55">{item.desc}{why ? ` · ${why}` : ""}</span>
                  </span>
                  <span className="font-bold text-emerald-300">${BUY_PRICES[item.id].toLocaleString()}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-2 text-[11px] font-bold tracking-widest text-white/45">1-9 QUICK BUY - F / ESC TO CLOSE</div>
        </div>
      )}

      {hud.loadoutPicker && hud.phase === "playing" && (
        <div className="pointer-events-auto absolute left-1/2 top-1/2 w-[min(380px,92vw)] -translate-x-1/2 -translate-y-1/2 border border-teal-300/60 bg-black/90 p-3 shadow-2xl">
          <div className="flex items-baseline justify-between">
            <span className="font-display text-xl tracking-wider text-[#35e8c8]">LOADOUT DROP</span>
            <span className="text-[11px] font-bold tracking-widest text-white/60">CHOOSE A SAVED KIT</span>
          </div>
          <div className="mt-2 space-y-1">
            {[0, 1, 2].map((i) => {
              const slot = hud.loadout?.customSlots?.[i];
              return (
                <button
                  key={i}
                  type="button"
                  disabled={!slot}
                  onClick={() => game.applyLoadoutSlot(i)}
                  className="flex w-full items-center justify-between gap-2 border border-white/15 bg-white/5 px-2 py-1.5 text-left transition-colors hover:border-teal-300/70 disabled:opacity-40"
                >
                  <span>
                    <span className="block text-sm font-bold text-white">{slot ? slot.name : `SLOT ${i + 1} - EMPTY`}</span>
                    <span className="block text-[11px] font-semibold text-white/55">
                      {slot ? `${WEAPONS[slot.primary].name} + ${WEAPONS[slot.secondary].name} - full ammo` : "Save kits in the lobby Gunsmith"}
                    </span>
                  </span>
                  <span className="font-bold text-teal-300">{slot ? "EQUIP" : "-"}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-2 text-[11px] font-bold tracking-widest text-white/45">CLICK TO EQUIP - F / ESC TO CLOSE</div>
        </div>
      )}

      {hud.mapOpen && (
        <div className="pointer-events-auto absolute inset-0 flex items-center justify-center bg-black/55" onClick={() => game.toggleMap()}>
          <div className="border-2 border-white/60 shadow-2xl">
            <canvas ref={bigmapRef} className="block h-[min(84vh,92vw)] w-[min(84vh,92vw)]" />
          </div>
          <span className="absolute bottom-2 text-xs font-bold tracking-widest text-white/80">
            {touch ? "TAP TO CLOSE" : "PRESS M OR CLICK TO CLOSE"}
          </span>
        </div>
      )}
    </div>
  );
}
