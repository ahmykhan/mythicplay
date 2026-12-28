import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Accounts, type Profile } from "./accounts";
import { Actor, CHUTE, FALL, GROUND, PLANE } from "./actor";
import { AudioEngine } from "./audio";
import { pickBotWeapon } from "./bot";
import { ATTACHMENT_OPTIC, BUY_MENU, BUY_PRICES, BUY_STATIONS, MAX_ARMOR, OPTICS, TROPHY_RADIUS, WEAPONS, getLevel, getOnlineConfig, WEAPON_ORDER, type BuyItemId, type EnemyKind, type LevelConfig, type MagSlot, type MuzzleSlot, type OpticSlot, type WeaponId } from "./config";
import { gunSkinById, isGunSkinOwned, isOutfitOwned, outfitById } from "./cosmetics";
import { Effects } from "./effects";
import { ThermalPass } from "./thermal";
import { flightYaw, jumpWindow, makeFlight, planeAt } from "./flight";
import { InfilDirector } from "./infil";
import { friendKey, friendTag, PresenceService, roomInviteLink, type FriendEntry } from "./friends";
import { drawCompass, drawGasHaze, drawGasMask, drawMinimap, drawThermal, drawVehicleHud, type MapData, type ThermalTarget } from "./hudDraw";
import { bindLabel } from "./keybinds";
import { Input, type Action } from "./input";
import { applyCustomSlot, loadLoadout, saveLoadout, type Loadout } from "./loadout";
import { LocalPlayer, type LocalFrame } from "./local";
import { Match, flashDuration } from "./match";
import { createContractRadio, createMunitionsCrate, createPlane, createPod, createUplinkTerminal, LOOT_COLORS, type MunitionsCrate, type PodDevice } from "./models";
import { attachModelSwap, modelSwapEnabled, registerModelSwapApply, removeDiscBlades, setModelSwapEnabled, setSoldierModelAllowed } from "./modelAssets";
import { FIELD_INFO, FIELD_RECHARGE, POD_CHARGES, POD_LIFE, POD_RADIUS, cleanField } from "./fieldUpgrades";
import { PERK_SLOT1, PERK_SLOT2, PERK_SLOT3 } from "./loadout";
import {
  BOUNTY_POACH, BOUNTY_REWARD, BOUNTY_TIME, INTEL_REWARD, INTEL_TIME, INTEL_UPLOAD_TIME,
  contractRadioSpots, pickBountyTarget, pickUplinkPos, threatBars,
  type ContractState,
} from "./contracts";
import { ClientSession, HostSession } from "./net";
import { VoiceChat, type VoiceRosterPeer, type VoiceSnap } from "./voice";
import type { Peer } from "peerjs";
import { Pickups } from "./pickups";
import { BUY_LOCAL, FLATBED_CRATE_LOCAL, TRAIN_SPEED, TrainRig, fromCarLocal, trainNearCrossing, type RailFrame } from "./train";
import { Grenades, Knives } from "./props";
import { DISABLED_FRAC, VEHICLE_SPOTS, spawnVehicle, type Vehicle } from "./vehicles";
import { mapDef, isMapId, type MapId } from "./mapDef";
import { Soldier } from "./soldier";
import { createStore, type FeedEntry, type FriendStatus, type HudState, type Phase, type PopItem, type PopKind, type Results, type Settings, type Store, type Toast } from "./store";
import type { ActorSeed, Ev, FriendPresenceState, LobbyPlayer, MatchMode, Nade, MatchSetup, NetMsg, Req, Snapshot, TacticalId } from "./types";
import { damp, clamp, lerp, mulberry32, wrapAngle } from "./utils";
import { FALLS_POOL, SHOWCASE, World } from "./world";
import { isSharedGeometry } from "./geometryCache";
import { logLivePerfAudit } from "./worldBatcher";
import { balloonCentre } from "./ziplines";
import { Zone } from "./zone";

/** DOM nodes the game draws into directly every frame (cheaper than React state). */
export interface Overlay {
  compass: HTMLCanvasElement | null;
  minimap: HTMLCanvasElement | null;
  bigmap: HTMLCanvasElement | null;
  crosshair: HTMLDivElement | null;
  damage: HTMLDivElement | null;
  tags: HTMLDivElement | null;
  dmgnums: HTMLDivElement | null;
  pings: HTMLDivElement | null;
  gasmask: HTMLCanvasElement | null;
  gasHaze: HTMLCanvasElement | null;
  veh: HTMLCanvasElement | null;
  perf: HTMLDivElement | null;
  thermal: HTMLCanvasElement | null;
}

declare global {
  interface Window {
    __perfAudit?: () => void;
  }
}

interface Snap {
  pt: number;
  pd: number[];
  ct: number;
  cd: number[];
}

const SETTINGS_KEY = "lastzone.settings.v1";
const STREAKS = ["", "", "DOUBLE KILL", "TRIPLE KILL", "QUAD KILL", "RAMPAGE"];
const NAMES = [
  "Viper_07", "xShadowx", "PanMaster", "BushCamper", "Sharky", "NoScopeNina", "RedZoneRex", "Loot_Goblin",
  "Frostbite", "SgtSalt", "DuckHunter", "Kraken", "ZeroChill", "MadMax77", "Ghillie_Gal", "IronPan",
  "Wolfpack", "Sn1per_Sam", "Crate_Kate", "TacoTuesday", "Boomer", "Silent_Jin", "Vortex", "CircleRunner",
];

function loadSettings(fallback: Settings): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Settings> & { quality?: string };
    // migrate the legacy binary quality switch onto the 3-tier graphicsQuality
    if (!parsed.graphicsQuality && parsed.quality) {
      parsed.graphicsQuality = parsed.quality === "high" ? "high" : parsed.quality === "medium" ? "medium" : "low";
    }
    delete parsed.quality;
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}

/** New sessions default to medium: full-quality pixels are capped at 1.5x on high. */
function defaultGraphicsQuality(): "high" | "medium" | "low" {
  return "medium";
}

const freshStats = () => ({ kills: 0, headshots: 0, shots: 0, hits: 0, time: 0, streak: 0, lastKill: -10, damage: 0, breaks: 0, platesUsed: 0 });

/** Room code carried by an invite link (`?room=ABCD`), if the page was opened from one. */
function roomCodeFromUrl() {
  try {
    const v = (new URLSearchParams(location.search).get("room") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
    return v.length === 4 ? v : "";
  } catch {
    return "";
  }
}

export class Game {
  readonly store: Store<HudState>;
  readonly input = new Input();
  readonly overlay: Overlay = { compass: null, minimap: null, bigmap: null, crosshair: null, damage: null, tags: null, dmgnums: null, pings: null, gasmask: null, gasHaze: null, veh: null, perf: null, thermal: null };
  readonly accounts = new Accounts();

  private readonly audio = new AudioEngine();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2200);
  private world: World;
  private readonly effects: Effects;
  private readonly thermal: ThermalPass;
  private readonly composer: EffectComposer;
  private readonly zone: Zone;
  private readonly pickups: Pickups;
  private readonly grenades: Grenades;
  private readonly knives: Knives;
  private vehicles: Vehicle[];
  private vehicleSpots: typeof VEHICLE_SPOTS = VEHICLE_SPOTS;
  private trainRig: TrainRig | null = null;
  /** world the current train rig was built for (null until its rail step lands) */
  private trainRigWorld: World | null = null;
  /** world whose systems (pickups/vehicles/zone) finishWorldAttach has wired */
  private worldAttachedWorld: World | null = null;
  /** phase restored when the current async map load finishes */
  private loadingReturnPhase: Phase = "menu";
  private mapLoadPromise: Promise<void> | null = null;
  private pendingMapResolve: (() => void) | null = null;
  private launching = false;
  private readonly trainFrameTmp: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private tmpV: THREE.Vector3 | null = null;
  private readonly trainBuyPt = { x: 0, y: 0, z: 0 };
  private readonly scratchV = new THREE.Vector3();
  private readonly hero = new Soldier("player", "rifle");
  private readonly plane = createPlane();
  private readonly planeMesh = this.plane.group;
  private planeGlbWrap: THREE.Group | null = null;
  private glbProps: THREE.Group[] = [];
  private readonly planeSpin = this.plane.spin;
  private readonly infil = new InfilDirector();
  private bayAttached = false;
  private readonly planePos = new THREE.Vector3();
  private readonly container: HTMLElement;
  private readonly resizer: ResizeObserver;
  private worker: Worker | null = null;

  private raf = 0;
  private last = performance.now();
  private wall = 0;
  private hudTimer = 0;
  /** balloon ids currently venting destroy smoke (match-time deadlines) */
  private readonly balloonSmoke = new Map<number, number>();
  private readonly zipTmp = new THREE.Vector3();
  /** smoothed inside-gas proximity 0..1 (fog/HUD haze/hiss driver) */
  private gasK = 0;
  private uid = 1;
  private pixelRatio = 1;
  private frameTime = 0;
  private frameCount = 0;
  /** F3 perf readout smoothing (zero-allocation; written to a DOM node 4x/s) */
  private perfFps = 0;
  private perfMs = 0;
  private perfT = 0;
  private readonly perfAuditCommand = () => logLivePerfAudit(this.scene, this.camera, this.renderer);

  /* current match */
  private setup: MatchSetup | null = null;
  private cfg: LevelConfig = getLevel(1);
  private actors: Actor[] = [];
  private match: Match | null = null;
  private local: LocalPlayer | null = null;
  private mt = 0;
  /** mt when we last predicted a door change locally (stale-snapshot guard) */
  private readonly doorPredictAt = new Map<number, number>();
  private stats = freshStats();
  private score = 0;
  private runScore = 0;
  private level = 1;
  private feed: (FeedEntry & { at: number })[] = [];
  private pops: PopItem[] = [];
  private damageFrom: { x: number; z: number; t: number }[] = [];
  private shotBlips: { x: number; z: number; y: number; t: number }[] = [];
  private resultsIn = -1;
  private flashEnd = -1;
  private flashDur = 0;
  private flashShown = 0;
  private resultsDone = false;
  private placement = 1;
  private won = false;
  private winner: string | null = null;
  private mapOpen = false;
  private buyOpen = false;
  private loadoutPickerOpen = false;
  private banner: { text: string; until: number } | null = null;
  private buyStationIdx = -1;
  private buyNearIdx = -1;
  private readonly radios: { x: number; z: number; beacon: THREE.Mesh; phase: number }[] = [];
  private uplink!: ReturnType<typeof createUplinkTerminal>;
  private contract: ContractState | null = null;
  private contractCount = 0;
  /** next safe circle revealed by a completed INTEL RECON (gold dashed) */
  private nextReveal = false;
  /** predicted Resurgence redeploy time (match time) for the local player */
  private respawnDeadline = -1;
  /** Sixth Sense + scope-glint scan state (scratch vectors reused, no per-frame allocation) */
  private senseScanT = 0;
  private readonly senseLevel = { left: 0, right: 0, bottom: 0 };
  private readonly senseLastSound = new Map<number, number>();
  /** Interceptor Pods + Munitions Crates (visual mirrors; host owns the rules) */
  private readonly pods = new Map<number, { owner: number; veh: number; dx: number; dz: number; charges: number; born: number; dev: PodDevice }>();
  private readonly munCrates = new Map<number, { owner: number; x: number; y: number; z: number; dev: MunitionsCrate }>();
  private readonly scanEye = new THREE.Vector3();
  private readonly scanFwd = new THREE.Vector3();
  private readonly scanRight = new THREE.Vector3();
  private themeExposure = 1.2;
  private lastCanvasFilter = "";
  private fadeK = 0;
  private surgeBannerDone = false;
  private outside = false;
  private readonly stepDist = new Map<number, number>();
  private readonly tagEls = new Map<number, HTMLSpanElement>();

  /* networking */
  private host: HostSession | null = null;
  private voice: VoiceChat | null = null;
  private farPrevVeh: Vehicle | null = null;
  private farPrev01 = 0;
  private farLoad = 0;
  private client: ClientSession | null = null;
  private lobby: LobbyPlayer[] = [];
  private myId = 0;
  private sendAcc = 0;
  private pingAcc = 0;
  private pingAt = 0;
  private snaps: (Snap | null)[] = [];
  private heardHostAt = 0;
  private dmgNums: { pos: THREE.Vector3; text: string; head: boolean; t: number }[] = [];
  private loadout: Loadout = loadLoadout();
  private sandboxGuns: boolean = (() => {
    try {
      return localStorage.getItem("lastzone.sandboxGuns.v1") === "1";
    } catch {
      return false;
    }
  })();
  private invOpen = false;

  /* friends / presence */
  private presence: PresenceService | null = null;
  private readonly friendStatus = new Map<string, { status: FriendStatus; room: string | null }>();
  private friendsBusy = false;
  private friendRefreshAt = 0;
  private presenceRetryAt = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const settings = loadSettings({ sensitivity: 1, sound: true, autoFire: false, sprintLock: true, autoTac: true, openMic: false, voiceChannel: "all", graphicsQuality: defaultGraphicsQuality(), perfHud: false, brMode: "solos", resurgence: false, variant: "br", sixthSense: true, visual: "gritty", volMaster: 1, volSfx: 1, volVeh: 1, audioPreset: "boost_high", muted: false, quickDrop: false, reticleStyle: 0, dotColor: "red", botDifficulty: "tactical", models: true });
    const profile = this.accounts.restore();
    this.store = createStore<HudState>({
      phase: profile ? "menu" : "auth", touch, settings, profile, persistent: this.accounts.persistent,
      online: "off", busy: false, loadingLabel: "", loadingFrac: 0, roomCode: "", lobby: [], myId: 0, lobbyMode: "ffa", botCount: 10, mapId: "sector04", ping: 0,
      voiceOn: false, voiceError: null, voiceChannel: "all", voiceTalking: false, voicePeers: [],
      friends: [], friendsBusy: false, friendInvite: null, joinCode: roomCodeFromUrl(),
      mode: "campaign", level: 1, themeName: "", score: 0, kills: 0, alive: 0, teamsAlive: 0, health: 100, armor: 0, armorAbs: 0, plateFlash: 0, uavActive: false, stimActive: false, stims: 0, uavCharges: 0, cash: 0, gasMask: 0, hasSelfRevive: false, counterActive: false, strikeHeld: 0, streak: null, binocState: "none", banner: null, radarJammed: false, droneActive: false, loadoutPicker: false, nearLoadoutCrate: false, strikeCd: 0, binoc: false, binocDist: 0, contractKind: "", contractT: 0, contractBars: 0, contractProg: -1, buyNear: -1, advancedUav: false, uavStack: 0, trophies: 1, perk1: "", perk2: "", perk3: "", fieldKind: "silent", fieldFrac: 1, silentT: 0, scannerBat: 1, nearCrate: false, scannerUp: false, buyOpen: false, buyStation: "", duos: false, redeployReady: false, respawnIn: -1, stamina: 1, armorBreakAt: 0, inGas: false, helmet: false,
      medkits: 0, knives: 0, knifeInv: 0, flash: 0, infilStage: 0, inPlane: 0, fallSpeed: 0, airDive: 0, lethal: "frag", tactical: "smoke", weapon: "rifle", arsenal: [], reload: -1, heal: -1, scoped: false, optic: "micro", scopeK: 0, scopeSwayX: 0, scopeSwayY: 0, scopeShadowX: 0, scopeShadowY: 0, opticAlt: false, thermalOn: false, thermalPal: 0, breathState: 0, breathLeft: 0, rangeDist: -1, rangeLock: -1, dropK: 0, cookK: 0, throwBack: false, threats: [], stimFlash: 0, gasVision: 0, lethalN: 0, tacticalN: 0, aimK: 0,
      aiming: false, stance: 0, lean: 0, air: GROUND, altitude: 0, canJump: false, chuteReady: false, vehicle: null, vehiclePrompt: null, speed: 0,
      sliding: false, sprintLock: false, buyPrompt: false,
      doorPrompt: null, cratePrompt: null, trainPrompt: null, zipPrompt: null, groundWep: null, loadout: this.loadout, stateName: "idle",
      plates: 0, plating: -1, downed: -1, bleedFrac: 0, lowHp: 0, chutePrompt: false, fadeK: 0, selfRevive: -1, reviving: false, invOpen: false, team: [],
      zoneLabel: "", zoneWarn: false, outside: false, location: "", mapOpen: false, needsClick: false, dying: false, spectating: null,
      feed: [], toast: null, marker: null, sense: { left: 0, right: 0, bottom: 0 }, pop: [], results: null, menuOpen: false, sandboxGuns: this.sandboxGuns,
    });

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene.background = new THREE.Color(0xa7a093);
    this.renderer.setClearColor(0xa7a093);
    // HDR pipeline: the scene renders into a HalfFloat target and the
    // OutputPass applies the renderer's ACES tone mapping + sRGB conversion
    // at the end, so emissives can exceed 1.0 without clipping. The thermal
    // pass bypasses this entirely (it renders to screen itself).
    this.composer = new EffectComposer(
      this.renderer,
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
    );
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new OutputPass());
    this.renderer.domElement.className = "block h-full w-full touch-none outline-none";
    container.appendChild(this.renderer.domElement);

    // Deferred: the constructor only sets metadata; the rAF pump time-slices
    // the real build (stepBuild) so the boot click/paint never freezes.
    this.world = new World(this.scene, "sector04", { deferred: true });
    this.camera.far = 380;
    this.camera.updateProjectionMatrix();
    this.effects = new Effects(this.scene, (x, z) => this.world.getHeight(x, z));
    this.thermal = new ThermalPass(this.renderer, this.scene, this.camera, this.effects);
    this.zone = new Zone(this.scene);
    this.zone.setPois(this.world.pois);
    this.pickups = new Pickups(this.scene, this.world, this.effects);
    // TrainRig + train crate attach later, once the rail step lands
    // (attachTrainRig / finishWorldAttach in the build pump).
    this.grenades = new Grenades(this.scene, this.world, this.effects, (kind, pos, owner) => this.onBoom(kind, pos, owner), (pos) => {
      const d = pos.distanceTo(this.camera.position);
      this.audio.glass(clamp(1 - d / 70, 0.08, 1), this.panTo(pos.x, pos.z));
      this.effects.burst(pos, 0xbfe3f2, 10, 2.4, 0.06);
    });
    this.grenades.setTrophyHook((kind, pos, owner) => this.tryTrophyIntercept(kind, pos, owner));
    this.grenades.setPodHook((_kind, pos, owner) => this.tryPodIntercept(pos, owner, "nade"));
    this.grenades.setHooks({
      onBounce: (pos, hard) => {
        const d = pos.distanceTo(this.camera.position);
        const vol = clamp(1 - d / 42, 0, 1) * (hard ? 0.9 : 0.5);
        if (vol > 0.03) this.audio.bounceClink(vol, this.panTo(pos.x, pos.z));
      },
      onBeep: (pos, _owner, urgent) => {
        const d = pos.distanceTo(this.camera.position);
        this.audio.stickyBeep(clamp(1 - d / 55, 0.05, 1) * (0.5 + urgent * 0.5), this.panTo(pos.x, pos.z));
      },
      onStick: (kind, pos, _owner) => {
        if (kind === "drill") {
          const d = pos.distanceTo(this.camera.position);
          this.audio.drillBurrow(clamp(1 - d / 60, 0.08, 1), this.panTo(pos.x, pos.z));
        }
      },
      onBonk: (victim, pos, owner) => {
        if (!this.client) this.match?.bonk(victim, owner, pos);
        else if (this.local && victim === this.local.me.id) this.local.shake = Math.max(this.local.shake, 0.3);
      },
      onTrigger: (pos, _owner) => {
        const d = pos.distanceTo(this.camera.position);
        this.audio.mineTrigger(clamp(1 - d / 50, 0.1, 1), this.panTo(pos.x, pos.z));
      },
      onC4Warn: (pos, _owner) => {
        const d = pos.distanceTo(this.camera.position);
        this.audio.c4Beep(clamp(1 - d / 70, 0.1, 1), this.panTo(pos.x, pos.z));
      },
    });
    this.grenades.bindProviders(() => this.actors, () => this.vehicles);
    this.knives = new Knives(this.scene, this.world, this.effects, this.actors, () => this.local?.me.id ?? -1, {
      onGlass: (pos) => {
        const d = pos.distanceTo(this.camera.position);
        this.audio.glass(clamp(1 - d / 70, 0.08, 1), this.panTo(pos.x, pos.z));
      },
      onHard: (pos) => {
        const d = pos.distanceTo(this.camera.position);
        const vol = clamp(1 - d / 38, 0, 1);
        if (vol > 0.02) this.audio.knifeImpactHard(vol, this.panTo(pos.x, pos.z), d);
      },
      onFlesh: (pos) => {
        const d = pos.distanceTo(this.camera.position);
        const vol = clamp(1 - d / 30, 0, 1);
        if (vol > 0.02) this.audio.knifeImpactFlesh(vol, this.panTo(pos.x, pos.z), d);
      },
      sendHit: (victim, part, x, y, z) => this.request({ k: "knifeHit", victim, part, x, y, z }),
    });
    this.knives.setPodHook((pos, owner) => this.tryPodIntercept(pos, owner, "knife"));
    this.pickups.onStrikeBoom = (owner, x, z) => {
      const d = Math.hypot(x - this.camera.position.x, z - this.camera.position.z);
      const mine = this.local !== null && owner === this.local.me.id;
      const vol = mine ? 1 : clamp(1 - d / 260, 0.25, 1);
      this.audio.airstrikeBrrrt(vol, this.panTo(x, z), mine ? 0 : d);
      if (this.local) this.local.shake = Math.max(this.local.shake, clamp(1 - d / 65, 0, 0.9) * (mine ? 1 : 0.8));
    };
    this.pickups.onMortarWhistle = (owner, x, y, z) => {
      const d = Math.hypot(x - this.camera.position.x, y - this.camera.position.y, z - this.camera.position.z);
      const mine = this.local !== null && owner === this.local.me.id;
      this.audio.mortarWhistle(mine ? 0.95 : clamp(1 - d / 320, 0.22, 1), this.panTo(x, z), mine ? 0 : d);
    };
    this.pickups.onMortarImpact = (owner, x, y, z) => {
      const d = Math.hypot(x - this.camera.position.x, y - this.camera.position.y, z - this.camera.position.z);
      const mine = this.local !== null && owner === this.local.me.id;
      this.audio.mortarImpact(mine ? 1 : clamp(1 - d / 280, 0.3, 1), this.panTo(x, z), mine ? 0 : d);
      if (this.local) this.local.shake = Math.max(this.local.shake, clamp(1 - d / 42, 0, 0.7));
    };
    // Tactical Contracts: 8 amber radios across the POIs + the intel uplink terminal
    for (const spot of contractRadioSpots(this.world.pois, this.world.def.contractRadios ?? 8)) {
      const radio = createContractRadio();
      radio.group.position.set(spot.x, this.world.getHeight(spot.x, spot.z), spot.z);
      radio.group.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(radio.group);
      this.radios.push({ x: spot.x, z: spot.z, beacon: radio.beacon, phase: Math.random() * Math.PI * 2 });
    }
    this.uplink = createUplinkTerminal();
    this.uplink.group.visible = false;
    this.scene.add(this.uplink.group);
    this.vehicles = []; // spawned by finishWorldAttach once the boot build lands
    this.planeMesh.visible = false;
    this.scene.add(this.hero.root, this.planeMesh, this.camera);

    this.input.attach(this.renderer.domElement);
    this.input.setSprintLockEnabled(settings.sprintLock);
    this.input.setAutoTacEnabled(settings.autoTac);
    this.voice?.setChannel(settings.voiceChannel);
    this.input.onLockLost = () => this.pause();
    this.audio.applySettings(settings);
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(container);
    this.applyQuality();
    setModelSwapEnabled(settings.models);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pointerdown", this.onPointer, true);

    // browsers pause animation frames in hidden tabs; a worker keeps a hosted match alive
    try {
      const url = URL.createObjectURL(new Blob(["setInterval(()=>postMessage(0),50)"], { type: "text/javascript" }));
      this.worker = new Worker(url);
      this.worker.onmessage = () => {
        if (document.hidden && (this.host || this.client)) this.advance(performance.now());
      };
      URL.revokeObjectURL(url);
    } catch {
      /* workers blocked */
    }

    this.loadingReturnPhase = profile ? "menu" : "auth";
    this.store.set({ phase: "loading", loadingLabel: "SURVEYING SECTOR 04", loadingFrac: 0 });
    this.showcase();
    window.__perfAudit = this.perfAuditCommand;
    this.raf = requestAnimationFrame(this.frame);
    if (profile) {
      this.syncFriends();
      this.startPresence(profile);
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.worker?.terminate();
    this.input.detach();
    this.resizer.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pointerdown", this.onPointer, true);
    if (window.__perfAudit === this.perfAuditCommand) delete window.__perfAudit;
    this.audio.dispose();
    this.presence?.stop();
    this.local?.dispose();
    this.closeNet();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  private onVisibility = () => {
    if (document.hidden) this.pause();
  };

  private onPointer = (e: PointerEvent) => {
    if (e.pointerType === "touch" && !this.store.get().touch) this.store.set({ touch: true });
  };

  private resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private shadowEnabled: boolean | null = null;

  /** Re-fit the cargo bay inside the GLB fuselage (bay is wider than the
   *  Mint fuselage's rear section) while the plane swap is showing. */
  private applyBayFit() {
    this.infil.setBayFit(this.planeGlbWrap && modelSwapEnabled() ? 0.82 : 1);
  }

  /**
   * Spinning prop overlays at the GLB's measured hub positions (blade-face
   * clusters in plane.glb, fitted frame): the Mint props are merged into
   * the static mesh, so discs + crossed blades spin over them.
   */
  private addGlbProps(wrap: THREE.Group) {
    const bladeMat = new THREE.MeshBasicMaterial({ color: 0x191919 });
    const discMat = new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide });
    // Hubs measured from plane.glb blade-face clusters (raw inner
    // (±0.268, −0.115, 0.42), outer (±0.512, −0.128, 0.39)) → fitted
    // (±3.43, 0.58, 4.8) / (±6.57, 0.41, 4.35). Listed in WRAPPER space:
    // wrap-local = fitted − (0, yOffset 2.02, zOffset −0.8), since the
    // wrapper itself carries that position offset.
    const hubs: [number, number, number][] = [
      [-6.57, -1.61, 5.15], [-3.43, -1.44, 5.6], [3.43, -1.44, 5.6], [6.57, -1.61, 5.15],
    ];
    for (const [x, y, z] of hubs) {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      const bladeH = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.14, 0.05), bladeMat);
      const bladeV = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.6, 0.05), bladeMat);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.18, 0.5, 8), bladeMat);
      hub.rotation.x = Math.PI / 2;
      hub.position.z = 0.1;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(1.3, 24), discMat);
      disc.position.z = -0.04;
      g.add(bladeH, bladeV, hub, disc);
      wrap.add(g);
      this.glbProps.push(g);
    }
  }

  private applyQuality() {
    const gq = this.store.get().settings.graphicsQuality;
    const cap = gq === "high" ? 1.5 : 1;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, cap);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.world.setQuality(gq);
    // shadow pass exists on high only; toggling requires a material refresh
    const wantShadow = gq === "high";
    if (this.shadowEnabled !== wantShadow) {
      this.shadowEnabled = wantShadow;
      this.renderer.shadowMap.enabled = wantShadow;
      const mats = new Set<THREE.Material>();
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (m) for (const x of Array.isArray(m) ? m : [m]) mats.add(x);
      });
      mats.forEach((m) => (m.needsUpdate = true));
    }
    this.effects.density = gq === "high" ? 1 : gq === "medium" ? 0.65 : 0.4;
    // skinned soldier GLBs (~20k tris × ~46 actors) are too heavy for Low
    setSoldierModelAllowed(gq !== "low");
    this.resize();
  }

  updateSettings(partial: Partial<Settings>) {
    const settings = { ...this.store.get().settings, ...partial };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* storage unavailable */
    }
    this.store.set({ settings });
    this.input.setSprintLockEnabled(settings.sprintLock);
    this.input.setAutoTacEnabled(settings.autoTac);
    this.voice?.setChannel(settings.voiceChannel);
    this.audio.applySettings(settings);
    if (partial.graphicsQuality) this.applyQuality();
    if (partial.models !== undefined) setModelSwapEnabled(partial.models);
    if (partial.perfHud === false && this.overlay.perf) this.overlay.perf.textContent = "";
    if (partial.visual) this.applyVisualGrade();
  }

  /* ------------------------------------------------------------- accounts */

  private signedIn(profile: Profile) {
    this.store.set({ profile: { ...profile }, phase: "menu", toast: null });
    this.syncFriends();
    this.startPresence(profile);
  }

  async register(name: string, password: string) {
    this.signedIn(await this.accounts.register(name.trim(), password));
  }

  async login(name: string, password: string) {
    this.signedIn(await this.accounts.login(name.trim(), password));
  }

  playAsGuest() {
    this.signedIn(this.accounts.guest());
  }

  logout() {
    this.accounts.logout();
    this.presence?.stop();
    this.presence = null;
    this.friendStatus.clear();
    this.store.set({ profile: null, phase: "auth", toast: null, friends: [], friendsBusy: false, friendInvite: null });
  }

  /* ----------------------------------------------------------- cosmetics */

  /** Outfit/gun skin the player is actually wearing (falls back if somehow unowned). */
  private wornCosmetics() {
    const p = this.accounts.current;
    const outfit = p && isOutfitOwned(outfitById(p.outfit), p) ? outfitById(p.outfit) : outfitById("recruit");
    const gunSkin = p && isGunSkinOwned(gunSkinById(p.gunSkin), p) ? gunSkinById(p.gunSkin) : gunSkinById("standard");
    return { outfit, gunSkin };
  }

  /** Apply worn (or previewed) cosmetics to the menu showcase soldier. */
  private applyHeroCosmetics(preview?: { outfitId?: string | null; gunSkinId?: string | null }) {
    const worn = this.wornCosmetics();
    const outfit = preview?.outfitId ? outfitById(preview.outfitId) : worn.outfit;
    this.hero.setOutfit(outfit.palette, outfit.id, outfit.head, outfit.ghillie);
    this.hero.applyGunSkin(preview?.gunSkinId ? gunSkinById(preview.gunSkinId).id : worn.gunSkin.id);
  }

  /** Preview an item on the menu soldier without wearing/buying it (null restores worn). */
  previewOutfit(id: string | null) {
    this.applyHeroCosmetics({ outfitId: id });
  }

  previewGunSkin(id: string | null) {
    this.applyHeroCosmetics({ gunSkinId: id });
  }

  private saveCosmetics(p: Profile) {
    this.accounts.save(p);
    this.store.set({ profile: { ...p } });
    this.applyHeroCosmetics();
  }

  equipOutfit(id: string): boolean {
    const p = this.accounts.current;
    const def = outfitById(id);
    if (!p || !isOutfitOwned(def, p)) return false;
    this.saveCosmetics({ ...p, outfit: def.id });
    return true;
  }

  equipGunSkin(id: string): boolean {
    const p = this.accounts.current;
    const def = gunSkinById(id);
    if (!p || !isGunSkinOwned(def, p)) return false;
    this.saveCosmetics({ ...p, gunSkin: def.id });
    return true;
  }

  /** Buy (if needed) and wear an outfit. Returns false when not affordable/owned. */
  buyOutfit(id: string): boolean {
    const p = this.accounts.current;
    const def = outfitById(id);
    if (!p) return false;
    if (isOutfitOwned(def, p)) return this.equipOutfit(id);
    if (def.unlock.kind !== "coins" || p.coins < def.unlock.price) return false;
    this.saveCosmetics({ ...p, coins: p.coins - def.unlock.price, outfitsOwned: [...p.outfitsOwned, def.id], outfit: def.id });
    return true;
  }

  buyGunSkin(id: string): boolean {
    const p = this.accounts.current;
    const def = gunSkinById(id);
    if (!p) return false;
    if (isGunSkinOwned(def, p)) return this.equipGunSkin(id);
    if (def.unlock.kind !== "coins" || p.coins < def.unlock.price) return false;
    this.saveCosmetics({ ...p, coins: p.coins - def.unlock.price, gunSkinsOwned: [...p.gunSkinsOwned, def.id], gunSkin: def.id });
    return true;
  }

  /* -------------------------------------------------------------- friends */

  private syncFriends() {
    const p = this.accounts.current;
    const friends = (p?.friends ?? []).map((f) => {
      const st = this.friendStatus.get(friendKey(f));
      return { ...f, status: st?.status ?? ("unknown" as FriendStatus), room: st?.room ?? null };
    });
    this.store.set({ friends });
  }

  private myPresence(): { state: FriendPresenceState; room: string | null } {
    const s = this.store.get();
    if (this.setup || s.phase === "playing" || s.phase === "paused" || s.phase === "results") return { state: "playing", room: null };
    if (s.phase === "lobby" && s.roomCode) return { state: "lobby", room: s.roomCode };
    return { state: "menu", room: null };
  }

  private startPresence(profile: Profile) {
    this.presenceRetryAt = Date.now();
    this.presence?.stop();
    const svc = new PresenceService();
    this.presence = svc;
    void svc
      .start(friendTag(profile.name, profile.friendCode), profile.name, {
        getStatus: () => this.myPresence(),
        onInvite: (inv) => {
          // only one invite waits at a time; a newer one replaces the old
          this.store.set({ friendInvite: { ...inv, expiresAt: Date.now() + 120_000 } });
          this.audio.warning();
        },
        onInviteReply: (fromName, _tag, accepted) =>
          this.announce(accepted ? "INVITE ACCEPTED" : "INVITE DECLINED", accepted ? `${fromName} is joining your room` : fromName, accepted ? "good" : "warn"),
      })
      .catch(() => {
        /* presence is optional — rooms and invite links still work */
      });
  }

  addFriend(rawTag: string): { ok: boolean; error?: string } {
    try {
      const p = this.accounts.addFriend(rawTag);
      this.store.set({ profile: { ...p } });
      this.syncFriends();
      void this.refreshFriends(true);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  removeFriend(entry: FriendEntry) {
    try {
      const p = this.accounts.removeFriend(entry);
      this.friendStatus.delete(friendKey(entry));
      this.store.set({ profile: { ...p } });
      this.syncFriends();
    } catch {
      /* not signed in */
    }
  }

  /** Check every friend's presence peer (parallel, ~4s worst case). */
  async refreshFriends(force = false) {
    const p = this.accounts.current;
    const svc = this.presence;
    if (!p || !svc?.ready || this.friendsBusy) return;
    if (!force && Date.now() - this.friendRefreshAt < 10_000) return;
    if (!p.friends.length) {
      this.syncFriends();
      return;
    }
    this.friendsBusy = true;
    this.store.set({ friendsBusy: true });
    try {
      const results = await Promise.all(
        p.friends.map(async (f) => ({ key: friendKey(f), pres: await svc.ping(f) })),
      );
      if (this.accounts.current !== p) return;
      for (const { key, pres } of results) {
        this.friendStatus.set(key, pres ? { status: pres.state, room: pres.room } : { status: "offline", room: null });
      }
      this.friendRefreshAt = Date.now();
    } finally {
      this.friendsBusy = false;
      if (this.accounts.current === p) {
        this.store.set({ friendsBusy: false });
        this.syncFriends();
      }
    }
  }

  /** Invite a friend into the lobby room you're currently in. */
  async inviteFriend(entry: FriendEntry): Promise<boolean> {
    const s = this.store.get();
    const me = this.accounts.current;
    if (!me || s.phase !== "lobby" || !s.roomCode) {
      this.announce("CREATE A ROOM FIRST", "Invites send the room you're in", "warn");
      return false;
    }
    const sent = (await this.presence?.invite(entry, {
      fromName: me.name,
      fromTag: friendTag(me.name, me.friendCode),
      room: s.roomCode,
      mode: s.lobbyMode,
      bots: s.botCount,
    })) ?? false;
    this.announce(
      sent ? "INVITE SENT" : "FRIEND OFFLINE",
      sent ? `${entry.name} · Room ${s.roomCode}` : `${entry.name} isn't answering — copy the invite link instead`,
      sent ? "good" : "warn",
    );
    return sent;
  }

  /** Shareable link that opens the game with this room's code filled in. */
  roomInviteLink() {
    const code = this.store.get().roomCode;
    return code ? roomInviteLink(code) : "";
  }

  /** Join a room by code, leaving any current room/match first (explicit user action). */
  joinFriendRoom(code: string) {
    if (this.host || this.client || this.setup) {
      this.closeNet();
      this.leaveScreen("menu");
    }
    void this.joinRoom(code);
  }

  respondFriendInvite(accepted: boolean) {
    const inv = this.store.get().friendInvite;
    if (!inv) return;
    this.store.set({ friendInvite: null });
    this.presence?.respond(inv.id, accepted);
    if (accepted) this.joinFriendRoom(inv.room);
  }

  /* ----------------------------------------------------------- menu flow */

  private showcase() {
    this.applyHeroCosmetics();
    this.hero.root.visible = true;
    this.hero.root.position.set(SHOWCASE.x, this.world.getHeight(SHOWCASE.x, SHOWCASE.z), SHOWCASE.z);
    this.applyTheme(getLevel(1));
  }

  private applyTheme(cfg: LevelConfig) {
    // clear color tracks fog: anything clipped at camera.far blends into haze
    if (this.scene.background instanceof THREE.Color) this.scene.background.setHex(cfg.theme.fog);
    else this.scene.background = new THREE.Color(cfg.theme.fog);
    this.renderer.setClearColor(cfg.theme.fog);
    this.world.setTheme(cfg.theme);
    this.themeExposure = cfg.theme.exposure;
    this.applyVisualGrade();
  }

  /** Tactical-gritty vs classic-bright exposure trim (canvas filter applied per frame). */
  private applyVisualGrade() {
    const gritty = this.store.get().settings.visual !== "bright";
    this.renderer.toneMappingExposure = this.themeExposure * (gritty ? 0.96 : 1.06);
  }

  /** Remove a device group and free its per-spawn GPU buffers (pod/crate geometries are not shared). */
  private disposeGroup(g: THREE.Object3D) {
    g.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!isSharedGeometry(mesh.geometry)) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[];
      for (const m of Array.isArray(mat) ? mat : [mat]) {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
    });
    this.scene.remove(g);
  }

  private clearMatch() {
    this.actors.forEach((a) => this.scene.remove(a.soldier.root, a.chute));
    this.actors = [];
    this.match = null;
    // detach last match's gun/hands view-model from the camera (see LocalPlayer.dispose)
    this.local?.dispose();
    this.local = null;
    this.setup = null;
    this.pickups.reset();
    this.loadoutPickerOpen = false;
    this.banner = null;
    this.store.set({ loadoutPicker: false, banner: null });
    for (const p of this.pods.values()) this.disposeGroup(p.dev.group);
    this.pods.clear();
    for (const c of this.munCrates.values()) this.disposeGroup(c.dev.group);
    this.munCrates.clear();
    this.audio.resetBeds(); // no stuck gas/fire/crate/engine loops between matches
    this.world.resetDynamics(); // fresh glass + shut doors for the next match
    this.grenades.clear();
    this.knives.clear();
    this.contract = null;
    this.nextReveal = false;
    this.uplink.group.visible = false;
    this.effects.clear();
    this.zone.hide();
    this.vehicles.forEach((v, i) => v.reset(this.vehicleSpots[i].x, this.vehicleSpots[i].z, this.vehicleSpots[i].yaw));
    this.planeMesh.visible = false;
    this.tagEls.forEach((el) => el.remove());
    this.tagEls.clear();
    this.stepDist.clear();
    this.snaps = [];
    this.feed = [];
    this.damageFrom = [];
    this.shotBlips = [];
    this.mapOpen = false;
    this.buyOpen = false;
    this.buyStationIdx = -1;
    this.respawnDeadline = -1;
    this.fadeK = 0;
    this.surgeBannerDone = false;
    this.renderer.domElement.style.filter = "";
    this.lastCanvasFilter = "";
    this.senseLevel.left = this.senseLevel.right = this.senseLevel.bottom = 0;
    this.senseLastSound.clear();
    this.effects.clearGlints();
    this.outside = false;
    this.resultsIn = -1;
    this.input.active = false;
    this.input.reset();
    this.input.aimToggle = false;
    this.input.exitLock();
  }

  private leaveScreen(phase: Phase) {
    this.clearMatch();
    this.showcase();
    this.store.set({ phase, results: null, marker: null, pop: [], feed: [], mapOpen: false, buyOpen: false, menuOpen: false, needsClick: false, dying: false, scoped: false });
    if (phase === "menu" || phase === "lobby") void this.refreshFriends();
  }

  /** Back to the main menu, leaving any room. */
  toMenu() {
    this.closeNet();
    this.leaveScreen("menu");
    this.store.set({ toast: null });
  }

  startCampaign(level: number) {
    this.closeNet();
    this.runScore = 0;
    void this.launch(() => this.buildSetup("campaign", level, [{ id: 0, name: this.playerName(), perks: [...this.loadout.perks], field: this.loadout.field }], 0), "sector04");
  }

  nextLevel() {
    if (this.setup?.mode !== "campaign") return;
    this.runScore = this.score;
    void this.launch(() => this.buildSetup("campaign", this.level + 1, [{ id: 0, name: this.playerName(), perks: [...this.loadout.perks], field: this.loadout.field }], 0), "sector04");
  }

  retry() {
    if (this.setup?.mode !== "campaign") return;
    void this.launch(() => this.buildSetup("campaign", this.level, [{ id: 0, name: this.playerName(), perks: [...this.loadout.perks], field: this.loadout.field }], 0), "sector04");
  }

  private playerName() {
    return this.accounts.current?.name ?? "Player";
  }

  private buildSetup(mode: MatchMode, level: number, players: LobbyPlayer[], bots: number): MatchSetup {
    // solo BR runs on the main-menu map pick; online matches use the lobby pick
    const pref = this.store.get().settings.mapId;
    const mapId: MapId = mode === "campaign" ? (pref && isMapId(pref) ? pref : "sector04") : isMapId(this.store.get().mapId) ? this.store.get().mapId : "sector04";
    const mDef = mapDef(mapId);
    const seed = (Math.random() * 2 ** 31) | 0;
    const rng = mulberry32(seed);
    const cfg = mode === "campaign" ? getLevel(level) : getOnlineConfig();
    // online bots are HARD (see getOnlineConfig) — tougher stats and a roster with heavies mixed in
    const onlinePattern: EnemyKind[] = ["grunt", "rusher", "grunt", "rusher", "sniper", "grunt", "rusher", "heavy", "grunt", "sniper"];
    const roster: EnemyKind[] =
      mode === "campaign" ? cfg.roster : Array.from({ length: bots }, (_, i) => onlinePattern[i % onlinePattern.length]);
    const names = [...NAMES].sort(() => rng() - 0.5);
    // local BR format (campaign only; online modes keep their existing teams):
    // solos = every bot its own teamId 1..N; duos = bot pairs share 1..N + an AI buddy on team 0
    const brMode = mode === "campaign" ? (this.store.get().settings.brMode ?? "solos") : null;
    const okPerk = (v: string | undefined, slot: number) =>
      [PERK_SLOT1, PERK_SLOT2, PERK_SLOT3][slot].some((sp) => sp.id === v) ? (v as string) : "";
    const actors: ActorSeed[] = players.map((p, i) => ({
      id: i, name: p.name, team: mode === "team" || mode === "campaign" ? 0 : i, kind: "player", bot: false, peer: p.id,
      perks: [okPerk(p.perks?.[0], 0), okPerk(p.perks?.[1], 1), okPerk(p.perks?.[2], 2)],
      field: p.field ? cleanField(p.field) : "silent",
    }));
    roster.forEach((kind, i) => {
      const id = players.length + i;
      const team = mode === "campaign" ? (brMode === "duos" ? 1 + Math.floor(i / 2) : i + 1) : 100 + id;
      actors.push({ id, name: names[i % names.length], team, kind, bot: true, peer: -1 });
    });
    if (mode === "campaign" && brMode === "duos") {
      const id = players.length + roster.length;
      actors.push({ id, name: "Buddy", team: 0, kind: "grunt", bot: true, peer: -1 });
    }
    return {
      mapId, mode, level, seed, actors, path: makeFlight(rng, mDef.flight),
      resurgence: this.store.get().settings.resurgence ?? false,
      surge: this.store.get().settings.variant === "surge",
      duos: mode === "campaign" && brMode === "duos",
      botDifficulty: this.store.get().settings.botDifficulty ?? "tactical",
    };
  }

  /**
   * Load the requested map if it is not the active one. The old world, train
   * rig and vehicle meshes are disposed first, then the new map builds in
   * time-sliced steps driven by pumpWorldBuild() (loading overlay shown);
   * the returned promise resolves once every world-bound system (train,
   * pickups, grenades/knives world refs, zone phases/POIs, vehicles) has
   * been rebuilt on the new map. Awaited at the top of launch(), before
   * clearMatch(), so a match never touches a stale world.
   */
  private ensureMapAsync(mapId: MapId): Promise<void> {
    if (this.world.mapId === mapId) {
      if (this.world.isBuilt()) {
        this.finishWorldAttach();
        return Promise.resolve();
      }
      if (!this.mapLoadPromise) {
        if (this.store.get().phase !== "loading") this.loadingReturnPhase = this.store.get().phase;
        this.store.set({ phase: "loading", loadingLabel: "SURVEYING", loadingFrac: 0 });
        this.mapLoadPromise = new Promise<void>((res) => { this.pendingMapResolve = res; });
      }
      return this.mapLoadPromise;
    }
    for (const v of this.vehicles) {
      this.scene.remove(v.mesh);
      this.disposeGroup(v.mesh);
    }
    this.vehicles = [];
    if (this.trainRig) {
      for (const g of this.trainRig.groups) {
        this.scene.remove(g);
        this.disposeGroup(g);
      }
      this.trainRig = null;
      this.trainRigWorld = null;
    }
    this.world.dispose(this.scene);
    this.world = new World(this.scene, mapId, { deferred: true });
    this.worldAttachedWorld = null;
    this.zone.setPois(this.world.pois);
    if (this.store.get().phase !== "loading") this.loadingReturnPhase = this.store.get().phase;
    this.store.set({
      phase: "loading",
      loadingLabel: mapId === "krasnov_valley" ? "SURVEYING KRASNOV VALLEY" : "SURVEYING SECTOR 04",
      loadingFrac: 0,
    });
    this.mapLoadPromise = new Promise<void>((res) => { this.pendingMapResolve = res; });
    return this.mapLoadPromise;
  }

  /** Build the TrainRig the moment the active world's rail step has landed. */
  private attachTrainRig() {
    const w = this.world;
    if (!w.railReady || this.trainRigWorld === w) return;
    if (this.trainRig) {
      for (const g of this.trainRig.groups) {
        this.scene.remove(g);
        this.disposeGroup(g);
      }
    }
    this.trainRig = new TrainRig(w.railPath, this.scene);
    this.trainRigWorld = w;
    w.trainSimRef = this.trainRig.sim; // bullet/knife/grenade raycasts vs the moving consist
  }

  /** Wire every world-bound system onto the freshly built map (idempotent). */
  private finishWorldAttach() {
    const w = this.world;
    if (!w.isBuilt()) return;
    this.attachTrainRig();
    (this.grenades as unknown as { world: World }).world = w;
    (this.knives as unknown as { world: World }).world = w;
    if (this.worldAttachedWorld === w) return;
    this.worldAttachedWorld = w;
    const def = mapDef(w.mapId);
    this.pickups.rebuild(w, def.buyStations ?? BUY_STATIONS);
    this.pickups.addTrainCrate();
    this.zone.setPhases(def.zonePhases);
    this.zone.setPois(w.pois);
    this.vehicleSpots = (def.vehicleSpots ?? VEHICLE_SPOTS) as typeof VEHICLE_SPOTS;
    for (const v of this.vehicles) {
      this.scene.remove(v.mesh);
      this.disposeGroup(v.mesh);
    }
    this.vehicles = this.vehicleSpots.map((sp) => spawnVehicle(this.scene, w, sp.kind, sp.x, sp.z, sp.yaw));
    this.camera.far = w.mapId === "krasnov_valley" ? 440 : 380;
    this.camera.updateProjectionMatrix();
    this.store.set({ mapId: w.mapId });
  }

  /** Time-slice the active map build (~12 ms/frame) from the rAF loop. */
  private pumpWorldBuild() {
    const w = this.world;
    if (w.isBuilt()) return;
    let label = "";
    let frac = -1;
    const done = w.stepBuild(12, (l, f) => { label = l; frac = f; });
    this.attachTrainRig();
    if (frac >= 0 && this.store.get().phase === "loading") {
      this.store.set({ loadingLabel: label, loadingFrac: frac });
    }
    if (done) {
      this.finishWorldAttach();
      const res = this.pendingMapResolve;
      this.pendingMapResolve = null;
      this.mapLoadPromise = null;
      if (this.store.get().phase === "loading") {
        this.store.set({ phase: this.loadingReturnPhase, loadingLabel: "", loadingFrac: 0 });
      }
      this.showcase();
      res?.();
    }
  }

  private async launch(makeSetup: () => MatchSetup, mapId: MapId) {
    if (this.launching) return;
    this.launching = true;
    try {
    await this.ensureMapAsync(mapId);
    this.audio.unlock();
    // voice teams come from the setup; sync again once this.setup is assigned below
    this.clearMatch();
    const setup = makeSetup();
    this.setup = setup;
    this.syncVoiceRoster(); // now with real match teams
    this.level = setup.level;
    this.cfg = setup.mode === "campaign" ? getLevel(setup.level) : getOnlineConfig();
    this.applyTheme(this.cfg);
    this.mt = 0;
    this.stats = freshStats();
    this.score = setup.mode === "campaign" ? this.runScore : 0;
    this.resultsDone = false;
    this.winner = null;
    this.won = false;
    this.placement = 1;
    this.hero.root.visible = false;
    this.heardHostAt = performance.now();

    if (!this.bayAttached) {
      this.infil.attachTo(this.planeMesh);
      this.bayAttached = true;
      // detailed GLB plane exterior (cargo-bay interior stays on top).
      // yOffset lifts the GLB so its fuselage centerline (not bbox center,
      // skewed by the tall tail fin) sits on the bay axis — see README.
      attachModelSwap(this.planeMesh, "plane", { targetLength: 22.6, centerY: true, zOffset: -0.8, yOffset: 2.02, skinBias: true, castShadow: false, receiveShadow: false }, { hideAll: true })
        .then((wrap) => {
          if (!wrap) return;
          this.planeGlbWrap = wrap;
          // cut the static modelled blades so only the spinning overlays show
          removeDiscBlades(wrap, [
            { x: -0.512, y: -0.128, z: 0.394 }, { x: -0.268, y: -0.115, z: 0.448 },
            { x: 0.268, y: -0.115, z: 0.448 }, { x: 0.512, y: -0.128, z: 0.394 },
          ]);
          this.addGlbProps(wrap);
          this.applyBayFit();
        });
      registerModelSwapApply(() => this.applyBayFit());
    }
    this.infil.reset(this.store.get().settings.quickDrop ?? false);
    // BR drop rules (online matches, non-sandbox): everyone lands with the
    // starter pistol; loadouts are earned in-match. Campaign keeps its kit.
    const brDrop = setup.mode !== "campaign" && !this.sandboxGuns;
    this.actors = setup.actors.map((seed) => {
      const actor = new Actor(seed, brDrop ? "p9x" : seed.bot ? pickBotWeapon(seed.kind as EnemyKind) : "rifle");
      planeAt(setup.path, 0, actor.pos);
      this.scene.add(actor.soldier.root, actor.chute, actor.trail);
      actor.soldier.root.visible = false;
      return actor;
    });

    const me = this.actors.find((a) => !a.bot && setup.actors[a.id].peer === this.myId);
    if (!me) return;
    const yaw = flightYaw(setup.path);
    this.local = new LocalPlayer(
      me,
      {
        input: this.input, world: this.world, effects: this.effects, audio: this.audio, camera: this.camera,
        vehicles: this.vehicles, actors: this.actors, knives: this.knives, grenades: this.grenades, crateAt: (x, y, z) => this.crateAtPoint(x, y, z), req: (r) => this.request(r), marker: (kind) => this.mark(kind),
        dmg: (pos, amount, head) => this.dmgNums.push({ pos: pos.clone(), text: String(Math.round(amount)), head, t: this.mt }),
        door: (i, loud, ajar) => this.toggleDoor(i, loud, ajar),
        pickups: this.pickups, train: this.trainRig ?? undefined,
        aerialSpectate: () =>
          this.setup?.surge && this.respawnDeadline > 0 && this.local && !this.local.me.alive
            ? this.zone.current
            : null,
        say: (title, sub, tone) => this.announce(title, sub, tone), stats: this.stats,
      },
      this.cfg,
      setup.mode === "campaign",
      yaw,
      this.loadout,
      (() => {
        const worn = this.wornCosmetics();
        return { outfit: worn.outfit, gunSkinId: worn.gunSkin.id };
      })(),
      this.sandboxGuns,
      brDrop,
    );

    if (setup.mode === "campaign") me.hasSelfRevive = true; // local BR: everyone gets one kit
    if (!this.client) {
      this.match = new Match({
        world: this.world, zone: this.zone, pickups: this.pickups, vehicles: this.vehicles, actors: this.actors,
        cfg: this.cfg, setup, emit: (e) => this.emit(e),
        grenadesLiveFrags: () => this.grenades.liveFrags(),
      });
      this.host?.broadcast({ t: "start", setup });
      this.match.start();
    } else {
      this.zone.reset(this.cfg.zonePace);
    }

    this.input.active = true;
    if (!this.store.get().touch) this.input.requestLock();
    this.store.set({ phase: "playing", results: null, marker: null, pop: [], feed: [], menuOpen: false, buyOpen: false, mode: setup.mode });
    const title = setup.mode === "campaign" ? `LEVEL ${setup.level} · ${this.cfg.theme.name.toUpperCase()}` : setup.mode === "ffa" ? "SOLO SHOWDOWN" : "TEAM MATCH";
    const sub =
      setup.mode === "campaign" ? (this.store.get().settings.brMode === "duos" ? "Duos — you and Buddy vs bot pairs. Pick your drop" : "Solos — every bot for themselves. Pick your drop")
      : setup.mode === "ffa" ? "No teams, HARD bots — last one standing wins"
      : "Stick together against the HARD bots";
    this.announce(title, sub, "info");
    this.audio.plane();
    this.pushHud();
    } finally {
      this.launching = false;
    }
  }

  /* ---------------------------------------------------------------- rooms */

  /** Bring up voice chat on the match peer (created once per room session). */
  private startVoice(peer: Peer) {
    this.voice?.destroy();
    this.voice = new VoiceChat(peer, (snap) => this.onVoiceSnap(snap));
    this.voice.setChannel(this.store.get().settings.voiceChannel);
    this.syncVoiceRoster();
  }

  private onVoiceSnap(snap: VoiceSnap) {
    this.store.set({
      voiceOn: snap.micOn,
      voiceError: snap.micError,
      voiceChannel: snap.channel,
      voiceTalking: snap.talking,
      voicePeers: snap.peers,
    });
  }

  /** Push the current lobby (peer ids) + match teams into the voice mesh. */
  private syncVoiceRoster() {
    if (!this.voice) return;
    const peers: VoiceRosterPeer[] = [];
    for (const p of this.lobby) {
      if (!p.pid) continue;
      let team = 0;
      if (this.setup) {
        const a = this.setup.actors.find((x) => x.peer === p.id);
        team = a ? a.team : 0;
      }
      peers.push({ slot: p.id, pid: p.pid, name: p.name, team });
    }
    this.voice.setRoster(peers, this.myId);
  }

  /** Enable the microphone (call from a user gesture: lobby/HUD button). */
  enableMic() {
    void this.voice?.startMic();
  }

  /** Flip between the ALL and TEAM voice channels (Y key / HUD chip). */
  toggleVoiceChannel() {
    const next = this.store.get().voiceChannel === "all" ? "team" : "all";
    this.voice?.setChannel(next);
    this.updateSettings({ voiceChannel: next });
  }

  setVoiceMuted(slot: number, muted: boolean) {
    this.voice?.setMuted(slot, muted);
  }

  private closeNet() {
    this.voice?.destroy();
    this.voice = null;
    this.host?.destroy();
    this.client?.destroy();
    this.host = null;
    this.client = null;
    this.lobby = [];
    this.myId = 0;
    this.store.set({ online: "off", roomCode: "", lobby: [], myId: 0, ping: 0, busy: false, voiceOn: false, voiceError: null, voiceTalking: false, voicePeers: [] });
  }

  private fail(title: string, e: unknown) {
    this.closeNet();
    this.announce(title, (e as Error).message, "warn");
  }

  async createRoom() {
    if (this.host || this.client || this.store.get().busy) return;
    this.audio.unlock();
    this.store.set({ busy: true });
    try {
      this.host = await HostSession.create({
        refuse: () => (this.setup ? "That match has already started" : null),
        onMessage: (id, msg) => this.hostReceive(id, msg),
        onLeave: (id) => this.playerLeft(id),
      });
      this.myId = 0;
      // seed the room with the main-menu map pick (+ its default bot floor)
      const pref = this.store.get().settings.mapId;
      if (pref && isMapId(pref)) {
        const defBot = mapDef(pref).botDefault;
        this.store.set({ mapId: pref, botCount: Math.max(this.store.get().botCount, defBot) });
      }
      this.lobby = [{ id: 0, name: this.playerName(), pid: this.host.ownId, perks: [...this.loadout.perks], field: this.loadout.field }];
      this.startVoice(this.host.rawPeer);
      this.leaveScreen("lobby");
      this.store.set({ busy: false, online: "host", roomCode: this.host.code, myId: 0, toast: null });
      this.syncLobby();
    } catch (e) {
      this.fail("COULD NOT CREATE ROOM", e);
    }
  }

  async joinRoom(code: string) {
    if (this.host || this.client || this.store.get().busy || code.trim().length < 4) return;
    this.audio.unlock();
    this.store.set({ busy: true });
    try {
      this.client = await ClientSession.join(code, (m) => this.clientReceive(m), () => this.lostHost("The host left the room"));
      this.startVoice(this.client.rawPeer);
      this.store.set({ roomCode: code.trim().toUpperCase() });
      this.client.send({ t: "hello", name: this.playerName(), perks: [...this.loadout.perks], field: this.loadout.field });
    } catch (e) {
      this.fail("COULD NOT JOIN", e);
    }
  }

  private lostHost(reason: string) {
    if (!this.client) return;
    this.closeNet();
    this.leaveScreen("menu");
    this.announce("DISCONNECTED", reason, "warn");
  }

  setLobby(partial: { mode?: MatchMode; bots?: number; map?: MapId }) {
    const s = this.store.get();
    const mapId = partial.map && this.host ? partial.map : s.mapId;
    let botCount = partial.bots ?? s.botCount;
    if (partial.map && this.host && partial.map !== s.mapId) {
      const defBot = mapDef(mapId).botDefault;
      if (botCount < defBot) botCount = defBot;
    }
    this.store.set({ lobbyMode: partial.mode ?? s.lobbyMode, botCount, mapId });
    this.syncLobby();
  }

  private syncLobby() {
    if (!this.host) return;
    const { lobbyMode, botCount } = this.store.get();
    this.store.set({ lobby: [...this.lobby] });
    this.host.broadcast({ t: "lobby", players: this.lobby, mode: lobbyMode, bots: botCount, mapId: this.store.get().mapId });
    this.syncVoiceRoster();
  }

  hostStart() {
    const { lobbyMode, botCount } = this.store.get();
    if (!this.host || this.lobby.length + botCount < 2) return;
    void this.launch(() => this.buildSetup(lobbyMode, 1, this.lobby, botCount), this.store.get().mapId);
  }

  /** Host: bring the whole room back to the lobby. */
  backToRoom() {
    if (!this.host) return;
    this.leaveScreen("lobby");
    this.host.broadcast({ t: "tolobby" });
    this.syncLobby();
  }

  private playerLeft(id: number) {
    const gone = this.lobby.find((p) => p.id === id);
    this.lobby = this.lobby.filter((p) => p.id !== id);
    this.syncLobby();
    const actor = this.actors.find((a) => !a.bot && this.setup?.actors[a.id].peer === id);
    if (actor?.alive) {
      // a disconnected player is out of the match; clear the in-plane
      // invulnerability immediately (animate() re-derives it from air state
      // next tick — leaving it set would make damage() swallow the kill and
      // strand the disconnected player alive on the ground)
      if (actor.air === PLANE) actor.air = GROUND;
      actor.invulnerable = false;
      this.match?.damage(actor, 1e6, null, false, "Disconnected", true);
    }
    if (gone) this.announce("PLAYER LEFT", gone.name, "warn");
  }

  private hostReceive(id: number, msg: NetMsg) {
    const actor = this.setup ? this.actors.find((a) => !a.bot && this.setup!.actors[a.id].peer === id) : undefined;
    switch (msg.t) {
      case "hello": {
        const base = String(msg.name).replace(/[^A-Za-z0-9_ -]/g, "").slice(0, 14) || "Player";
        let name = base;
        for (let n = 2; this.lobby.some((p) => p.name.toLowerCase() === name.toLowerCase()); n++) name = `${base}-${n}`;
        const perks = [msg.perks?.[0], msg.perks?.[1], msg.perks?.[2]].map((v, i) =>
          [PERK_SLOT1, PERK_SLOT2, PERK_SLOT3][i].some((sp) => sp.id === v) ? (v as string) : "",
        );
        this.lobby = [...this.lobby.filter((p) => p.id !== id), { id, name, pid: this.host?.peerIdOf(id), perks, field: cleanField(msg.field) }];
        this.syncLobby();
        this.announce("PLAYER JOINED", name, "good");
        break;
      }
      case "pose":
        if (actor?.alive) { actor.unpackMotion(msg.s); actor.soldier.setAttachments(actor.suppressed ? "suppressor" : "standard", "standard"); }
        break;
      case "req":
        if (actor) this.match?.request(actor.id, msg.r);
        break;
      case "ping":
        this.host?.send(id, { t: "pong", ts: msg.ts });
        break;
    }
  }

  private clientReceive(msg: NetMsg) {
    switch (msg.t) {
      case "welcome":
        this.myId = msg.id;
        this.leaveScreen("lobby");
        this.store.set({ online: "guest", busy: false, myId: msg.id, toast: null });
        break;
      case "full":
        this.fail("CAN'T JOIN", new Error(msg.reason));
        break;
      case "lobby":
        this.lobby = msg.players;
        this.store.set({
          lobby: msg.players, lobbyMode: msg.mode, botCount: msg.bots,
          mapId: isMapId(msg.mapId) ? msg.mapId : "sector04",
        });
        this.syncVoiceRoster();
        break;
      case "start":
        void this.launch(() => msg.setup, isMapId(msg.setup.mapId) ? msg.setup.mapId : this.world.mapId);
        break;
      case "tolobby":
        this.leaveScreen("lobby");
        break;
      case "snap":
        this.receiveSnapshot(msg.s);
        break;
      case "ev":
        if (this.setup) this.onEvent(msg.e);
        break;
      case "pong":
        this.store.set({ ping: Math.round(performance.now() - msg.ts) });
        break;
    }
  }

  private receiveSnapshot(s: Snapshot) {
    if (!this.setup) return;
    this.heardHostAt = performance.now();
    this.mt = Math.abs(s.mt - this.mt) > 0.5 ? s.mt : lerp(this.mt, s.mt, 0.1);
    s.a.forEach((d, i) => {
      const snap = this.snaps[i];
      if (!snap) this.snaps[i] = { pt: this.wall, pd: d, ct: this.wall, cd: d };
      else {
        snap.pt = snap.ct;
        snap.pd = snap.cd;
        snap.ct = this.wall;
        snap.cd = d;
      }
    });
    if (s.ts) this.trainRig?.sim.setFromSnap(s.ts[0], s.ts[1], s.ts[2] === 1);
    const z = s.z;
    this.zone.setRemote(z[0], z[1], z[2], z[3], z[4], z[5], z[6] === 1, z[7] === 1, z[8]);
    s.d.forEach((flag, i) => {
      const door = this.world.doors[i];
      if (!door) return;
      // a snapshot minted before the host saw our door request carries the
      // pre-press flag; applying it would snap the predicted swing back and
      // flicker — give the host a beat to confirm its own verdict instead
      const pt = this.doorPredictAt.get(i);
      if (pt !== undefined && this.mt - pt < 0.35 && flag !== this.world.doorFlag(door)) return;
      this.world.setDoorState(i, flag);
    });
    const me = this.local?.me;
    s.v.forEach(([x, z2, yaw, driver, speed, y, hp, fuel, t0, t1, t2, t3, tmask], i) => {
      const v = this.vehicles[i];
      if (!v) return;
      if (hp !== undefined) v.hp = hp;
      if (fuel !== undefined) v.fuel = fuel;
      if (tmask !== undefined) v.setTireSync([t0 ?? 35, t1 ?? 35, t2 ?? 35, t3 ?? 35], tmask);
      const wasExploded = v.exploded;
      if (v.hp <= 0 && !wasExploded) v.explodeVisual();
      if (me && me.veh === i) {
        // host correction (someone else holds the wheel) or the hull just
        // cooked off under us: eject through the radial clearance probe
        if ((me.seat === 0 && driver >= 0 && driver !== me.id) || (!wasExploded && v.exploded)) {
          this.local?.forceExitVehicle();
        }
        return;
      }
      v.pos.set(x, y !== undefined ? y : this.world.getHeight(x, z2), z2);
      v.yaw = yaw;
      v.speed = speed;
    });
  }

  /** Guest side: show everyone else slightly in the past and interpolate. */
  private applySnapshots() {
    const me = this.local?.me;
    const rt = this.wall - 0.1;
    this.actors.forEach((a, i) => {
      const s = this.snaps[i];
      if (!s) return;
      const d = s.cd;
      // health is always the host's call
      a.hp = d[15];
      a.armor = d[16];
      a.helmet = d[17] === 1;
      a.kills = d[19];
      a.alive = d[18] === 1;
      a.invulnerable = d[28] === 1;
      if (a === me) { a.gasMask = d[22] ?? a.gasMask; a.isFiring = d[29] === 1; a.lifeState = d[18] !== 1 ? "eliminated" : d[21] === 1 ? "downed" : "alive"; return; }
      const moved = a.air;
      a.unpackMotion(d);
      a.soldier.setAttachments(a.suppressed ? "suppressor" : "standard", "standard");
      a.lastShot = this.mt - d[20];
      if (s.ct > s.pt && moved === d[7]) {
        const k = clamp((rt - s.pt) / (s.ct - s.pt), 0, 1.2);
        a.pos.set(lerp(s.pd[0], d[0], k), lerp(s.pd[1], d[1], k), lerp(s.pd[2], d[2], k));
        a.yaw = s.pd[3] + wrapAngle(d[3] - s.pd[3]) * k;
      }
    });
  }

  private request(r: Req) {
    if (this.client) this.client.send({ t: "req", r });
    else if (this.local) this.match?.request(this.local.me.id, r);
  }

  private emit(e: Ev) {
    this.onEvent(e);
    this.host?.broadcast({ t: "ev", e });
  }

  /* ---------------------------------------------------------- match events */

  private panTo(x: number, z: number) {
    const l = this.local;
    if (!l) return 0;
    return -Math.sin(wrapAngle(Math.atan2(x - l.me.pos.x, z - l.me.pos.z) - l.yaw)) * 0.8;
  }

  /** Pose the freight consist from the (host-synced) sim, ride the flatbed
   *  legendary crate along, and run the rolling chug bed within 120 m. */
  private updateTrainVisual(dt: number) {
    const rig = this.trainRig;
    if (!rig) return;
    rig.pose(dt);
    if (this.pickups.trainCrateId >= 0) {
      const f = rig.frame(1, this.trainFrameTmp);
      fromCarLocal(f, FLATBED_CRATE_LOCAL.x, FLATBED_CRATE_LOCAL.y, FLATBED_CRATE_LOCAL.z, this.trainBuyPt);
      this.pickups.moveCrate(this.pickups.trainCrateId, this.trainBuyPt.x, this.trainBuyPt.y, this.trainBuyPt.z, f.yaw);
    }
    const me = this.local?.me;
    if (me && me.alive) {
      const f = rig.frame(0, this.trainFrameTmp);
      const d = Math.hypot(f.x - me.pos.x, f.y + 2 - me.pos.y, f.z - me.pos.z);
      const lvl = clamp(1 - d / 120, 0, 1) * clamp(rig.sim.speed / 3, 0, 1);
      this.audio.trainChug(lvl, this.panTo(f.x, f.z), 0.55 + clamp(rig.sim.speed / TRAIN_SPEED, 0, 1) * 0.6);
    } else {
      this.audio.trainChug(0);
    }
    // level crossings: alternating flash + bell while the consist is within
    // 110 m of (or covering) the crossing; dark + silent once it clears
    const phase = (this.mt * 1.3) % 1 < 0.5;
    const cam = this.camera.position;
    for (let i = 0; i < this.world.crossingUnits.length; i++) {
      const u = this.world.crossingUnits[i];
      const active = trainNearCrossing(rig.sim, u.s);
      u.a.color.setHex(active && phase ? 0xff2a18 : 0x2a0805);
      u.b.color.setHex(active && !phase ? 0xff2a18 : 0x2a0805);
      const d = Math.hypot(u.x - cam.x, u.z - cam.z);
      this.audio.crossingBell(i, active ? clamp(1 - d / 140, 0, 1) : 0, this.panTo(u.x, u.z));
    }
  }

  /** Spatial water beds: waterfall roar (<=110 m) + fountain splash (<=55 m). */
  private updateWaterAudio() {
    const me = this.local?.me;
    if (!me || !me.alive) {
      this.audio.waterfall(0);
      this.audio.fountain(0);
      return;
    }
    const df = Math.hypot(FALLS_POOL.x - me.pos.x, FALLS_POOL.z - me.pos.z);
    const lf = clamp(1 - df / 110, 0, 1);
    this.audio.waterfall(lf * lf, lf > 0 ? this.panTo(FALLS_POOL.x, FALLS_POOL.z) : 0);
    const fp = this.world.fountainPos;
    const dn = Math.hypot(fp.x - me.pos.x, fp.z - me.pos.z);
    const ln = clamp(1 - dn / 55, 0, 1);
    this.audio.fountain(ln * ln, ln > 0 ? this.panTo(fp.x, fp.z) : 0);
  }

  /* ------------------------------------------------------- Buy Stations */

  /* -------------------------------------------------------- Tactical Contracts */

  /** Accept a contract at an amber radio (max one active at a time). */
  private acceptContract(radioIdx: number) {
    const local = this.local;
    const me = local?.me;
    if (!local || !me || this.contract) return;
    this.contractCount++;
    const kind = this.contractCount % 2 === 1 ? "bounty" : "intel";
    if (kind === "bounty") {
      const target = pickBountyTarget(this.actors, me);
      if (!target) {
        this.announce("NO VALID BOUNTY TARGET", "No rival fighters in range", "warn");
        this.audio.warning();
        return;
      }
      this.contract = { kind, endsAt: this.mt + BOUNTY_TIME, targetId: target.id, tx: 0, tz: 0, progress: 0, flared: false };
      const d = Math.round(Math.hypot(target.pos.x - me.pos.x, target.pos.z - me.pos.z));
      this.announce("BOUNTY ACCEPTED", `${target.name} — ${d}m · $${BOUNTY_REWARD.toLocaleString()}`, "gold");
    } else {
      const pos = pickUplinkPos(this.world.pois, me);
      this.contract = { kind, endsAt: this.mt + INTEL_TIME, targetId: -1, tx: pos.x, tz: pos.z, progress: 0, flared: false };
      this.uplink.group.position.set(pos.x, this.world.getHeight(pos.x, pos.z), pos.z);
      this.uplink.group.visible = true;
      const d = Math.round(Math.hypot(pos.x - me.pos.x, pos.z - me.pos.z));
      this.announce("INTEL RECON", `Uplink terminal ${d}m out — hold position to upload`, "gold");
    }
    this.audio.contractAccept();
    void radioIdx;
  }

  /** Host-validated payout via contractPay; the contractPaid event credits the wallet. */
  private completeContract(amt: number, plates: number, title: string, sub: string) {
    this.request({ k: "contractPay", amt, plates });
    this.audio.contractComplete();
    this.announce(title, sub, "gold");
    this.contract = null;
    this.uplink.group.visible = false;
  }

  private updateContracts(dt: number) {
    for (const r of this.radios) {
      r.beacon.visible = (this.local?.adsK ?? 0) <= 0.25;
      (r.beacon.material as THREE.MeshBasicMaterial).opacity = 0.55 + 0.4 * Math.sin(this.mt * 3 + r.phase);
    }
    if (this.uplink) {
      (this.uplink.lamp.material as THREE.MeshBasicMaterial).opacity = 0.6 + 0.4 * Math.sin(this.mt * 5);
    }
    const local = this.local;
    const me = local?.me;
    if (!local || !me) return;
    const c = this.contract;
    if (c) {
      if (!me.alive || me.downed) {
        this.contract = null;
        this.uplink.group.visible = false;
        return;
      }
      if (this.mt >= c.endsAt) {
        this.announce("CONTRACT FAILED", c.kind === "bounty" ? "The bounty slipped away" : "The uplink window closed", "warn");
        this.audio.warning();
        this.contract = null;
        this.uplink.group.visible = false;
        return;
      }
      if (c.kind === "intel") {
        const near = Math.hypot(me.pos.x - c.tx, me.pos.z - c.tz) < 5.5 && Math.abs(me.pos.y - this.world.getHeight(c.tx, c.tz)) < 3;
        if (near && me.air === GROUND) {
          if (!c.flared) {
            c.flared = true;
            this.request({ k: "contractFlare", x: c.tx, y: this.world.getHeight(c.tx, c.tz) + 2, z: c.tz });
            this.announce("UPLINKING INTEL", "Signal flare sent — hold position!", "gold");
          }
          c.progress += dt / INTEL_UPLOAD_TIME;
          if (c.progress >= 1) {
            this.nextReveal = true;
            this.completeContract(INTEL_REWARD, 0, "INTEL COMPLETE", "Next zone revealed — check your map");
          }
        }
      }
      return;
    }
    // accept: stand at a radio and press F (a targeted door still wins F)
    if (!me.alive || me.downed || me.air !== GROUND || me.veh >= 0) return;
    for (let i = 0; i < this.radios.length; i++) {
      const r = this.radios[i];
      if (r.x - me.pos.x > 2.6 || me.pos.x - r.x > 2.6 || r.z - me.pos.z > 2.6 || me.pos.z - r.z > 2.6) continue;
      if (Math.hypot(r.x - me.pos.x, r.z - me.pos.z) > 2.6) continue;
      if (Math.abs(me.pos.y - this.world.getHeight(r.x, r.z)) > 2.5) continue;
      if (local.doorTarget() < 0 && this.input.consume("use")) {
        this.acceptContract(i);
        break;
      }
    }
  }

  private nearBuyStation(maxR = 2.6, only = -1): number {
    const me = this.local?.me;
    if (!me || !me.alive || me.downed || me.air !== GROUND || me.veh >= 0) return -1;
    // mobile buy station in the moving boxcar: sentinel index stations.length
    if (only < 0 || only === this.pickups.stations.length) {
      this.trainRig?.carPoint(BUY_LOCAL.car, BUY_LOCAL.x, BUY_LOCAL.y + 0.5, BUY_LOCAL.z, this.trainBuyPt);
      if (Math.hypot(this.trainBuyPt.x - me.pos.x, this.trainBuyPt.z - me.pos.z) < Math.max(maxR, 3.2) &&
        Math.abs(me.pos.y - this.trainBuyPt.y) < 3.5) return this.pickups.stations.length;
    }
    if (only >= this.pickups.stations.length) return -1;
    const from = only >= 0 ? only : 0;
    const to = only >= 0 ? only + 1 : this.pickups.stations.length;
    for (let i = from; i < to; i++) {
      const s = this.pickups.stations[i];
      if (Math.hypot(s.x - me.pos.x, s.z - me.pos.z) < maxR && Math.abs(me.pos.y - this.world.getHeight(s.x, s.z)) < 3) return i;
    }
    return -1;
  }

  private setBuyOpen(open: boolean, idx = this.buyStationIdx) {
    this.buyOpen = open;
    if (open) {
      this.buyStationIdx = idx;
      this.input.exitLock(); // free the cursor for the menu buttons
      this.audio.swap();
    } else if (!this.store.get().touch) {
      this.input.requestLock();
    }
    this.store.set({ buyOpen: open, buyStation: open && idx >= 0 ? (this.pickups.stations[idx]?.name ?? "FREIGHT TRAIN") : "" });
  }

  private setLoadoutPicker(open: boolean) {
    this.loadoutPickerOpen = open;
    if (open) {
      this.input.exitLock();
      this.audio.swap();
    } else if (!this.store.get().touch) {
      this.input.requestLock();
    }
    this.store.set({ loadoutPicker: open });
  }

  /** Picker choice: swap the local kit to a saved Custom Loadout, consume the crate. */
  applyLoadoutSlot(i: number) {
    const local = this.local;
    const saved = this.loadout.customSlots[i];
    if (!local || !saved || !this.loadoutPickerOpen) return;
    local.applyLoadoutFull(applyCustomSlot(this.loadout, saved));
    this.pickups.takeStreakCrate();
    this.setLoadoutPicker(false);
    this.pushPop(`LOADOUT EQUIPPED \u2014 ${saved.name}`, "info");
  }

  /** Menu click: guests spend optimistically, the host re-validates (buyFail refunds). */
  /** True while an enemy Counter-Radar Drone is jamming this player's radar. */
  private enemyDroneJamming(): boolean {
    const me = this.local?.me;
    if (!me) return false;
    for (const d of this.pickups.drones.values()) {
      if (d.owner === me.id) continue;
      const oa = this.actors[d.owner];
      if (!oa || oa.teamId !== me.teamId) return true;
    }
    return false;
  }

  buyItem(item: BuyItemId) {
    const local = this.local;
    if (!local || !this.buyOpen) return;
    const me = local.me;
    if (!me.alive || me.downed) return;
    const price = BUY_PRICES[item];
    if (this.client) {
      if (me.cash < price) {
        this.announce("NOT ENOUGH CASH", `$${price} needed`, "warn");
        this.audio.warning();
        return;
      }
      me.cash -= price;
    }
    this.request({ k: "buy", item });
  }

  /** Munitions Crate at a bullet endpoint (izquierda→right AABB around the box). */
  private crateAtPoint(x: number, y: number, z: number): number {
    for (const [id, c] of this.munCrates) {
      if (Math.abs(x - c.x) < 0.62 && Math.abs(z - c.z) < 0.5 && y > c.y - 0.15 && y < c.y + 0.75) return id;
    }
    return -1;
  }

  /** Pod hook: an enemy projectile inside a friendly sphere is zapped mid-flight. */
  private tryPodIntercept(pos: THREE.Vector3, owner: number, kind: "nade" | "knife") {
    const gOwner = this.actors[owner];
    const center = new THREE.Vector3();
    for (const [id, p] of this.pods) {
      if (p.charges <= 0) continue;
      const pOwner = this.actors[p.owner];
      if (gOwner && pOwner && gOwner.teamId === pOwner.teamId) continue;
      const dx = pos.x - p.dev.group.position.x;
      const dy = pos.y - (p.dev.group.position.y + 0.45);
      const dz = pos.z - p.dev.group.position.z;
      if (dx * dx + dy * dy + dz * dz > POD_RADIUS * POD_RADIUS) continue;
      p.charges--;
      center.copy(pos);
      this.effects.burst(center, 0x35d8f2, 16, 4.5, 0.09);
      this.effects.muzzle(center, 1.5, true);
      const d = pos.distanceTo(this.camera.position);
      this.audio.podIntercept(clamp(1 - d / 55, 0.1, 0.9), this.panTo(pos.x, pos.z));
      if (this.match && !this.client) {
        this.emit({ k: "podIntercept", id, x: pos.x, y: pos.y, z: pos.z, left: p.charges, kind, owner: p.owner });
      }
      if (p.charges <= 0) {
        this.disposeGroup(p.dev.group);
        this.pods.delete(id);
        if (this.match && !this.client) this.emit({ k: "podEnd", id });
      }
      return true;
    }
    return false;
  }

  /** Pod rotors/LEDs, vehicle-hood riders, expiries, and local crate proximity. */
  private updateFieldDevices(dt: number) {
    for (const [id, p] of [...this.pods]) {
      p.dev.rotor.rotation.y += dt * 9;
      const s = 1 + Math.sin(this.mt * 6 + id) * 0.18;
      p.dev.led.scale.setScalar(s);
      if (p.veh >= 0) {
        const v = this.vehicles[p.veh];
        if (v && !v.exploded) p.dev.group.position.set(v.pos.x + p.dx, v.pos.y + 1.05, v.pos.z + p.dz);
      }
      if (this.mt - p.born > POD_LIFE) {
        this.disposeGroup(p.dev.group);
        this.pods.delete(id);
        if (this.match && !this.client) this.emit({ k: "podEnd", id });
      }
    }
    if (!this.local) return;
    const me = this.local.me;
    this.local.nearCrateId = -1;
    if (me && me.alive && me.air === GROUND) {
      let best = 2.4;
      for (const [id, c] of this.munCrates) {
        if (this.local!.crateUsedIds.has(id)) continue;
        const d = Math.hypot(c.x - me.pos.x, c.z - me.pos.z);
        if (d < best && Math.abs(c.y - me.pos.y) < 2.6) {
          best = d;
          this.local!.nearCrateId = id;
        }
      }
    }
  }

  /** Trophy hook: an enemy frag inside a friendly sphere is eaten mid-flight. */
  private tryTrophyIntercept(kind: Nade, pos: THREE.Vector3, owner: number) {
    if (kind === "smoke") return false; // trophies eat every explosive throwable
    const gOwner = this.actors[owner];
    const center = new THREE.Vector3();
    for (const t of this.pickups.trophies.values()) {
      if (t.charges <= 0) continue;
      const tOwner = this.actors[t.owner];
      if (gOwner && tOwner && gOwner.teamId === tOwner.teamId) continue;
      this.pickups.trophyCenter(t, center);
      if (center.distanceTo(pos) > TROPHY_RADIUS) continue;
      t.charges--;
      this.pickups.setTrophyCharges(t.id, t.charges);
      this.effects.burst(pos, 0x53d8ff, 18, 5, 0.1);
      this.effects.muzzle(pos, 1.6, true);
      const d = pos.distanceTo(this.camera.position);
      this.audio.boom(clamp(0.5 - d / 90, 0.08, 0.5), this.panTo(pos.x, pos.z));
      if (this.match && !this.client) this.emit({ k: "trophyHit", id: t.id, left: t.charges });
      return true;
    }
    return false;
  }

  private onBoom(kind: Nade, pos: THREE.Vector3, owner: number, stuckId?: number) {
    const d = pos.distanceTo(this.camera.position);
    if (kind === "smoke") {
      this.audio.smokeHiss(clamp(1 - d / 45, 0.08, 1), this.panTo(pos.x, pos.z));
      return;
    }
    if (kind === "gas") {
      this.audio.smokeHiss(clamp(1 - d / 40, 0.08, 1), this.panTo(pos.x, pos.z));
      this.match?.gas(pos, owner);
      return;
    }
    if (kind === "molotov") {
      this.audio.molotovShatter(clamp(1 - d / 55, 0.12, 1), this.panTo(pos.x, pos.z), d);
      this.effects.startFire(pos);
      this.match?.molotov(pos, owner); // host registers the burn zone (every client shows the flames)
      return;
    }
    if (kind === "thermite") {
      this.match?.thermite(pos, owner); // host ticks the 28 DPS burn; beds run from Grenades.activeBurns
      return;
    }
    if (kind === "drill") {
      // entry-hole burst only (the ejected frag detonates 0.8 s later on its own)
      this.audio.boom(clamp(0.6 - d / 90, 0.05, 0.6), this.panTo(pos.x, pos.z));
      return;
    }
    if (kind === "flash") {
      this.audio.flashBang(clamp(1 - d / 70, 0.1, 1), this.panTo(pos.x, pos.z), d);
      this.match?.flash(pos, owner); // host blinds bots + broadcasts flashfx for the whiteout
      return;
    }
    if (kind === "stun") {
      this.audio.stunBlast(clamp(1 - d / 60, 0.08, 1), this.panTo(pos.x, pos.z));
      if (this.local) this.local.shake = Math.max(this.local.shake, clamp(1 - d / 18, 0, 0.7));
      this.match?.stun(pos, owner);
      return;
    }
    if (kind === "pulse") {
      this.audio.pulseScan(clamp(1 - d / 70, 0.1, 1), this.panTo(pos.x, pos.z));
      this.match?.pulse(pos, owner);
      return;
    }
    this.audio.boom(clamp(1 - d / 110, 0.12, 1), this.panTo(pos.x, pos.z));
    if (this.local) this.local.shake = Math.max(this.local.shake, clamp(1 - d / 25, 0, 1));
    this.match?.explode(pos, owner, kind, stuckId);
  }

  private onEvent(e: Ev) {
    const me = this.local?.me;
    switch (e.k) {
      case "shot": {
        const a = this.actors[e.id];
        if (!a || a === me) return;
        a.lastShot = this.mt;
        if (me && !a.suppressed && Math.hypot(a.pos.x - me.pos.x, a.pos.z - me.pos.z) < 110) {
          this.shotBlips = [...this.shotBlips, { x: a.pos.x, z: a.pos.z, y: a.pos.y, t: this.mt }].slice(-24);
        }
        const m = new THREE.Vector3(...e.m);
        const weapon = WEAPON_ORDER[e.w];
        const d = m.distanceTo(this.camera.position);
        let close = false;
        for (const end of e.ends) {
          const p = new THREE.Vector3(...end);
          this.effects.tracer(m, p, WEAPONS[weapon]?.fireMode === "bolt" ? 0xff7a4a : 0xffbe5c);
          if (me && p.distanceTo(me.pos) < 4) close = true;
          if (p.y - this.world.getHeight(p.x, p.z) < 0.3) this.effects.puff(p, 0xc2b59a, 0.2, 0.4, 0.3, 0.45, 2);
        }
        this.effects.muzzle(m, WEAPONS[weapon] && (WEAPONS[weapon].pellets > 1 || WEAPONS[weapon].fireMode === "bolt") ? 0.9 : 0.6, false);
        a.soldier.recoil();
        const pan = this.panTo(a.pos.x, a.pos.z);
        this.audio.shot(weapon, clamp(1 - d / 100, 0.07, 1) * 0.55, pan, d, this.world.isInside(a.pos.x, a.pos.z), a.suppressed);
        if (close && Math.random() < 0.5) this.audio.whiz(pan);
        break;
      }
      case "plateSfx": {
        // a bot inserting an armor plate behind cover — audible within ~40 m
        const pd = Math.hypot(e.x - this.camera.position.x, e.y - this.camera.position.y, e.z - this.camera.position.z);
        if (pd < 40) this.audio.plateSfx("plateInserted");
        break;
      }
      case "doorState": {
        const door = this.world.doors[e.i];
        if (!door) break;
        this.world.setDoorExact(e.i, e.angle, e.bashed, e.broken);
        this.doorPredictAt.set(e.i, this.mt);
        if (e.bashed && me && !e.broken) {
          // a neighbour's breach — hear it from where we stand
          const dd = Math.hypot(door.x - me.pos.x, door.z - me.pos.z);
          if (dd < 30) {
            const rel = wrapAngle(Math.atan2(door.x - me.pos.x, door.z - me.pos.z) - me.yaw);
            this.audio.doorBurst(Math.sin(rel), clamp(1 - dd / 30, 0.08, 1) * 0.9);
          }
        }
        break;
      }
      case "tirePop": {
        const v = this.vehicles[e.v];
        if (!v || e.w < 0 || e.w > 3) break;
        v.popTire(Math.round(e.w));
        const at = new THREE.Vector3(e.x, e.y, e.z);
        this.effects.puff(at, 0x232323, 0.5, 0.7, 0.35, 0.75, 2.2);
        this.effects.puff(at, 0x8a7a5f, 0.4, 0.55, 0.3, 0.6, 1.8);
        this.effects.burst(at, 0x3a3a3a, 7, 2.6, 0.055);
        if (me) {
          const dd = at.distanceTo(me.pos);
          if (dd < 60) {
            const rel = wrapAngle(Math.atan2(e.x - me.pos.x, e.z - me.pos.z) - me.yaw);
            this.audio.tirePop(clamp(1 - dd / 60, 0.08, 1), Math.sin(rel));
          }
        }
        break;
      }
      case "trainHorn": {
        if (me) {
          const dd = Math.hypot(e.x - me.pos.x, e.y - me.pos.y, e.z - me.pos.z);
          if (dd < 130) this.audio.trainHorn(clamp(1 - dd / 130, 0.1, 1), this.panTo(e.x, e.z), dd);
        }
        break;
      }
      case "trainBrakeSfx": {
        if (me) {
          const dd = Math.hypot(e.x - me.pos.x, e.y - me.pos.y, e.z - me.pos.z);
          if (dd < 130) this.audio.trainBrakeSfx((e.on ? 1 : 0.35) * clamp(1 - dd / 130, 0.08, 1), this.panTo(e.x, e.z), dd);
        }
        break;
      }
      case "trainHit": {
        if (me && e.id === me.id) this.local?.trainKnock(e.dx, e.dz, 13);
        break;
      }
      case "trainAmmo": {
        if (me && e.id === me.id) this.local?.crateRefillSelf();
        break;
      }
      case "crateReset": {
        this.pickups.resetCrate(e.id);
        break;
      }
      case "hitConfirm": {
        if (!me || e.by !== me.id || e.id === me.id) break;
        this.mark(e.killed ? "kill" : e.headshot ? "head" : e.armorBreak ? "break" : e.armorHit ? "armor" : "hit");
        break;
      }
      case "doorHit": {
        const door = this.world.doors[e.i];
        if (door) {
          const wasBroken = door.state === "broken";
          const prevFrac = door.hp / door.maxHp;
          this.world.applyDoorFrac(e.i, e.frac);
          if (!wasBroken || !e.broke) {
            if (e.lock) this.world.setDoorAjar(e.i, true);
            this.world.doorShake(e.i, e.broke ? 0 : 0.7);
            const p = new THREE.Vector3(e.x, e.y, e.z);
            const dirv = new THREE.Vector3(e.dx, e.dy, e.dz);
            const dd = p.distanceTo(this.camera.position);
            const vol = clamp(1 - dd / 70, 0.08, 1);
            const pan = this.panTo(e.x, e.z);
            if (e.broke) {
              this.world.breakDoor(e.i);
              this.effects.doorDebris(p, dirv, door.steel);
              this.effects.burst(p, door.steel ? 0xffc46b : 0x8a6844, door.steel ? 8 : 12, 3.2, 0.07);
              this.audio.doorCrunch(vol, pan);
            } else if (Math.abs(prevFrac - e.frac) > 0.001 || e.lock) {
              // (the shooter's client already predicted this hit locally)
              this.world.addScorch(e.i, e.x, e.y, e.z);
              this.effects.splinters(p, dirv, door.steel);
              if (door.steel) this.effects.burst(p, 0xffc46b, 6, 3.4, 0.045);
              this.audio.doorHit(door.steel, vol, pan);
              if (e.lock) this.audio.doorKick(vol, pan);
            }
          }
        }
        break;
      }
      case "barrelBoom": {
        // host-confirmed fuel barrel cook-off (the shooter's client predicted it)
        const wb = this.world.explosiveBarrels[e.i];
        if (wb) wb.alive = false;
        this.world.hideBarrel(e.i);
        const bp = new THREE.Vector3(e.x, e.y, e.z);
        this.effects.fireball(bp);
        const bd = bp.distanceTo(this.camera.position);
        this.audio.boom(clamp(1 - bd / 130, 0.08, 1), this.panTo(e.x, e.z));
        break;
      }
      case "glassBreak": {
        // shooter's client already staged + sounded it locally; others apply here
        const pane = this.world.glass[e.i];
        if (pane) {
          const stage = e.stage ?? "broken";
          const changed = this.world.applyGlassStage(e.i, stage, e.u, e.v);
          const p = new THREE.Vector3(e.x, e.y, e.z);
          const d = p.distanceTo(this.camera.position);
          const vol = clamp(1 - d / 70, 0.08, 1);
          const pan = this.panTo(e.x, e.z);
          if (stage === "cracked") {
            if (changed) {
              this.audio.glassCrack(vol, pan);
              this.effects.puff(p, 0xe8f4ff, 0.55, 0.4, 0.15, 0.5, 1.4);
            }
          } else if (changed) {
            let dir: THREE.Vector3;
            if (e.dir) {
              dir = new THREE.Vector3(e.dir[0], e.dir[1], e.dir[2]);
            } else {
              dir = this.world.paneNormal(e.i);
              if (this.camera.position.clone().sub(p).dot(dir) < 0) dir.negate();
            }
            this.effects.shardBurst(p, dir);
            this.effects.splinters(p, dir, false); // the mullion cross goes with the pane
            this.effects.dropGlitter(p, pane.y - pane.h / 2);
            this.audio.glass(vol, pan);
          }
        }
        break;
      }
      case "hitfx": {
        const t = this.actors[e.id];
        if (!t) break;
        t.soldier.flinch(e.dx, e.dz, t.yaw, e.head ? 1.6 : e.broke ? 1.45 : 1);
        if (t !== me) {
          const at = new THREE.Vector3(e.x, e.y, e.z);
          this.effects.burst(at, e.broke ? 0xffc46b : 0x9e1b1b, e.head ? 14 : 9, 2.4, 0.09);
        }
        if (me && e.by === me.id) this.stats.damage += e.amt;
        break;
      }
      case "flashfx": {
        if (!me || !me.alive) break;
        const eye = me.point(1, new THREE.Vector3());
        const clear = this.world.lineOfSight(new THREE.Vector3(e.x, e.y, e.z), eye);
        const dur = flashDuration(eye.x, eye.y, eye.z, me.yaw, e.x, e.y, e.z, clear) * (me.perk1 === "flak" ? 0.55 : 1);
        if (dur > 0) {
          // Whiteout + muffle only: the bang itself plays once via onBoom
          // (every client sims the grenade), so don't double-trigger here.
          this.flashEnd = this.mt + dur;
          this.flashDur = dur;
          this.audio.setMuffled(true);
        }
        break;
      }
      case "hurt":
        if (!me || e.id !== me.id) return;
        if (this.buyOpen) this.setBuyOpen(false);
        this.damageFrom = [...this.damageFrom, { x: e.x, z: e.z, t: this.mt }].slice(-6);
        this.local!.hurt();
        this.hudTimer = 0;
        break;
      case "armorBreak": {
        const victim = this.actors[e.id];
        if (victim) {
          const p = victim.pos.clone();
          p.y += 1.3;
          this.effects.burst(p, 0x66baff, 18, 4.5, 0.09); // blue shield sparks
        }
        if (me && e.by === me.id && e.id !== me.id) {
          this.pushPop("+50  ARMOR BROKEN", "armor");
          this.mark("break");
          this.audio.armorBreak();
          this.stats.breaks++;
        }
        if (me && e.id === me.id) {
          this.store.set({ armorBreakAt: this.mt });
          this.local?.punch(0.32);
          this.audio.armorBreak();
          this.announce("ARMOR BROKEN", "Press 4 to plate up", "gold");
        } else if (victim && me) {
          const d = victim.pos.distanceTo(me.pos);
          if (d < 35) this.audio.armorBreak(Math.max(0.15, 1 - d / 35) * 0.8, this.panTo(victim.pos.x, victim.pos.z));
        }
        break;
      }
      case "vehBoom": {
        const p = new THREE.Vector3(e.x, e.y, e.z);
        const d = p.distanceTo(this.camera.position);
        const vol = clamp(1 - d / 90, 0.1, 1);
        this.effects.burst(p, 0xff8c3a, 42, 9, 0.18);
        this.effects.burst(p, 0x3a3128, 34, 7, 0.16);
        this.effects.muzzle(p, 6, true);
        this.effects.puff(p, 0x2a2a2a, 3.2, 2.2, 1.4, 0.8, 1.5);
        this.audio.boom(vol, this.panTo(e.x, e.z));
        this.vehicles[e.v]?.explodeVisual();
        if (me && e.by === me.id) {
          this.score += 100;
          this.pushPop("+100  VEHICLE DESTROYED", "elim");
          this.hudTimer = 0;
        }
        if (this.local && this.local.me.veh === e.v) this.local.forceExitVehicle();
        break;
      }
      case "knock": {
        if (this.local && e.id === this.local.me.id) this.local.knockback(e.x, e.y, e.z);
        break;
      }
      case "kill":
        this.onKill(e);
        break;
      case "grant":
        if (me && e.id === me.id) {
          this.pushPop(this.local!.grant(e.loot, e.amt), e.loot === "cash" ? "cash" : "info");
          this.hudTimer = 0;
        }
        break;
      case "lootAdd":
        for (const [id, type, x, z, hot, amt] of e.items) {
          const o = this.pickups.add(id, type, x, z, hot, amt ?? 0);
          if (hot) this.effects.beam(o.position, LOOT_COLORS[type]);
        }
        break;
      case "lootDel":
        this.pickups.remove(e.id);
        break;
      case "wepAdd":
        this.pickups.addWeapon(e.id, e.w as WeaponId, e.atts, e.x, e.y, e.z, !!e.gold);
        break;
      case "wepDel":
        this.pickups.removeWeapon(e.id);
        break;
      case "wepGrant": {
        const ga = this.actors[e.id];
        if (ga) ga.weapon = e.w as WeaponId;
        if (me && e.id === me.id) {
          this.local!.equipGroundWeapon(e.w as WeaponId, {
            optic: e.atts[0] as OpticSlot, muzzle: e.atts[1] as MuzzleSlot, mag: e.atts[2] as MagSlot,
          });
        }
        break;
      }
      case "infilLand": {
        const a = this.actors[e.id];
        if (a && a !== me) {
          const d = a.pos.distanceTo(this.camera.position);
          if (d < 60) {
            this.effects.burst(a.pos, 0xb29d78, 14, 2.6, 0.1);
            this.audio.landHeavy(clamp(1 - d / 55, 0.1, 1), this.panTo(a.pos.x, a.pos.z), d);
          }
        }
        break;
      }
      case "crateOpen": {
        this.pickups.openCrate(e.id);
        const crate = this.pickups.crates[e.id];
        if (crate && me) {
          const cd = Math.hypot(crate.x - me.pos.x, crate.z - me.pos.z);
          this.audio.crateOpen(clamp(1 - cd / 26, 0.05, 1), this.panTo(crate.x, crate.z));
        }
        if (crate) this.effects.burst(new THREE.Vector3(crate.x, crate.y + 1.1, crate.z), crate.gold ? 0xffc233 : 0x35a7ff, 18, 4, 0.16);
        if (me && e.by === me.id) {
          this.announce("SUPPLY CRATE", crate?.gold ? "Gold cache — blueprint weapon, plates, cash and bonus gear" : "Blue cache — weapon, plates, ammo and cash", crate?.gold ? "gold" : "good");
        }
        if (this.respawnDeadline > 0 && me) {
          const byA = this.actors[e.by];
          if (byA && byA.teamId === me.teamId && e.by !== me.id) this.respawnDeadline = Math.max(this.mt, this.respawnDeadline - 2);
        }
        break;
      }
      case "balloonDamage": {
        const z = this.world.zips.find((zz) => zz.kind === "balloon" && zz.balloon === e.id);
        if (z && me) {
          balloonCentre(z, this.zipTmp);
          if (this.zipTmp.distanceTo(me.pos) < 90) this.effects.burst(this.zipTmp, 0xffc46b, 8, 3.5, 0.08);
        }
        break;
      }
      case "balloonDestroy": {
        const b = this.world.balloons[e.id];
        if (b) {
          b.ready = false;
          b.readyAt = e.readyAt;
        }
        const z = this.world.zips.find((zz) => zz.kind === "balloon" && zz.balloon === e.id);
        if (z) {
          balloonCentre(z, this.zipTmp);
          this.effects.puff(this.zipTmp, 0x3a3a3a, 6, 2.2, 1.2, 0.7, 2);
          this.balloonSmoke.set(e.id, this.mt + 2.2);
          if (me) this.audio.zipDetach(0.7, this.panTo(z.a.x, z.a.z), this.zipTmp.distanceTo(me.pos));
        }
        break;
      }
      case "airdrop":
        this.pickups.callAirdrop(e.x, e.z, e.a);
        this.announce("AIRDROP INBOUND", "Follow the red smoke for top-tier loot", "good");
        this.audio.plane();
        break;
      case "airdropTaken":
        this.pickups.takeAirdrop();
        if (me && e.id === me.id) {
          this.local!.refill();
          this.score += 250;
          this.announce("AIRDROP SECURED  +250", "Full health, armor, helmet and ammo", "gold");
        }
        break;
      case "nade":
        if (e.kind === "knife") this.knives.add(e.id, e.p, e.v);
        else this.grenades.add(e.id, e.kind, e.p, e.v, e.fuse, e.gid > 0 ? e.gid : undefined);
        break;
      case "nadeBack":
        this.grenades.applyThrowback(e.gid, e.owner, e.v, e.fuse);
        if (me && e.owner === me.id) this.audio.swap();
        break;
      case "c4Boom":
        this.grenades.detonateC4(e.owner);
        break;
      case "pulseReveal":
        for (const id of e.ids) {
          const a = this.actors[id];
          if (a) a.revealedUntil = this.mt + e.dur;
        }
        break;
      case "debuff": {
        const a = this.actors[e.id];
        if (a) {
          if (e.stun) a.stunUntil = this.mt + e.stun;
          if (e.gas) a.gasUntil = this.mt + e.gas;
        }
        break;
      }
      case "buyFail":
        if (me && e.id === me.id) {
          if (this.client) me.cash += BUY_PRICES[e.item];
          this.announce("BUY FAILED", e.reason, "warn");
          this.audio.warning();
          this.hudTimer = 0;
        }
        break;
      case "buyGrant":
        if (me && e.id === me.id) {
          this.pushPop(this.local!.grantBuy(e.item), "info");
          this.audio.buyConfirm();
          this.hudTimer = 0;
        }
        break;
      case "contractPaid":
        if (me && e.id === me.id) {
          const txt = this.local!.contractPaid(e.amt, e.plates);
          if (txt) this.pushPop(txt, "cash");
          this.hudTimer = 0;
        }
        break;
      case "airstrike": {
        this.pickups.callAirstrike(e.id, e.x, e.y, e.z, e.yaw, e.at);
        if (me) {
          const fx = Math.sin(e.yaw);
          const fz = Math.cos(e.yaw);
          const rx = Math.cos(e.yaw);
          const rz = -Math.sin(e.yaw);
          const dx = me.pos.x - e.x;
          const dz = me.pos.z - e.z;
          const along = dx * fx + dz * fz;
          const across = dx * rx + dz * rz;
          if (e.id === me.id) this.announce("JET STRIKE INBOUND", "Twin jets on your mark — 2.4s", "warn");
          else if (Math.abs(along) <= 30 && Math.abs(across) <= 28) {
            this.announce("AIRSPACE ALERT", "INCOMING JET STRIKE — take cover!", "warn");
          }
          const d = Math.hypot(dx, dz);
          const mine = e.id === me.id;
          this.audio.jetFlyby(mine ? 1 : clamp(1 - d / 300, 0.3, 1), this.panTo(e.x, e.z), mine ? 0 : d);
        }
        break;
      }
      case "mortarStrike": {
        this.pickups.callMortar(e.id, e.x, e.y, e.z, e.at);
        if (me) {
          const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z);
          if (e.id === me.id) this.announce("MORTAR BARRAGE INBOUND", "18 shells on your mark", "warn");
          else if (d < 80) this.announce("MORTAR BARRAGE INBOUND", "Take cover!", "warn");
        }
        break;
      }
      case "loadoutDrop": {
        this.pickups.callLoadoutDrop(e.x, e.y, e.z, e.at);
        if (me) {
          const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z);
          const mine = e.id === me.id;
          this.audio.loadoutFlare(mine ? 1 : clamp(1 - d / 260, 0.25, 1), this.panTo(e.x, e.z), mine ? 0 : d);
        }
        break;
      }
      case "loadoutLanded": {
        if (me) {
          const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z);
          const mine = e.id === me.id;
          this.audio.loadoutLand(mine ? 1 : clamp(1 - d / 300, 0.3, 1), this.panTo(e.x, e.z), mine ? 0 : d);
          if (d < 30) this.local!.shake = Math.max(this.local!.shake, clamp(1 - d / 30, 0, 0.6));
        }
        break;
      }
      case "droneLaunched": {
        this.pickups.addDrone(e.id, e.owner, e.x, e.y, e.z, e.at);
        break;
      }
      case "droneDestroyed": {
        this.pickups.removeDrone(e.id);
        this.scratchV.set(e.x, e.y, e.z);
        this.effects.burst(this.scratchV, 0xff8c3a, 26, 7, 0.18);
        this.effects.burst(this.scratchV, 0x2e2620, 16, 5, 0.15);
        this.effects.muzzle(this.scratchV, 3.6, true);
        if (me) {
          const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z);
          this.audio.boom(clamp(1 - d / 220, 0.15, 1), this.panTo(e.x, e.z));
          if (e.by === me.id) this.pushPop("+100  DRONE DESTROYED", "elim");
        }
        break;
      }
      case "radioBanner": {
        if (me && (e.id === me.id || e.id < 0)) { // id < 0: global event (free loadout drop)
          this.banner = { text: e.text, until: this.mt + 3.4 };
          this.audio.radioSquelch(0.85);
        }
        break;
      }
      case "flare": {
        this.pickups.fireFlare(e.x, e.y, e.z, e.yel);
        this.effects.burst(new THREE.Vector3(e.x, e.y, e.z), 0xff3b30, 14, 4, 0.12);
        break;
      }
      case "fieldUp":
        if (me && e.id === me.id) {
          this.local!.applyFieldUp(e.kind, !!e.refresh);
          if (!e.refresh && e.kind) {
            const info = FIELD_INFO[e.kind as keyof typeof FIELD_INFO];
            if (info) this.pushPop(info.name, "info");
          }
          this.hudTimer = 0;
        }
        break;
      case "fieldGrant":
        if (me && e.id === me.id) this.local!.setField(e.kind);
        break;
      case "podSpawn": {
        const dev = createPod();
        dev.group.position.set(e.x, e.y, e.z);
        this.scene.add(dev.group);
        const veh = this.vehicles[e.veh];
        this.pods.set(e.id, {
          owner: e.owner, veh: e.veh,
          dx: veh ? e.x - veh.pos.x : 0, dz: veh ? e.z - veh.pos.z : 0,
          charges: POD_CHARGES, born: this.mt, dev,
        });
        const d = Math.hypot(e.x - this.camera.position.x, e.z - this.camera.position.z);
        if (d < 55) {
          this.audio.podDeploy();
          this.effects.burst(dev.group.position, 0x35d8f2, 10, 2.5, 0.08);
        }
        break;
      }
      case "podIntercept": {
        const p = this.pods.get(e.id);
        if (p) {
          p.charges = e.left;
          if (e.left <= 0) {
            this.disposeGroup(p.dev.group);
            this.pods.delete(e.id);
          }
        }
        break;
      }
      case "podEnd": {
        const p = this.pods.get(e.id);
        if (p) {
          this.disposeGroup(p.dev.group);
          this.pods.delete(e.id);
        }
        break;
      }
      case "crateSpawn": {
        const dev = createMunitionsCrate();
        dev.group.position.set(e.x, e.y, e.z);
        dev.group.rotation.y = (e.id * 0.7) % Math.PI;
        this.scene.add(dev.group);
        this.munCrates.set(e.id, { owner: e.owner, x: e.x, y: e.y, z: e.z, dev });
        const d = Math.hypot(e.x - this.camera.position.x, e.z - this.camera.position.z);
        if (d < 45) this.audio.crateDeploy();
        break;
      }
      case "crateRefill":
        if (me && e.id === me.id) {
          this.local!.crateRefillSelf();
          this.local!.crateUsedIds.add(e.crate);
          this.pushPop("MUNITIONS REFILLED", "info");
          this.hudTimer = 0;
        }
        break;
      case "crateBoom": {
        const c = this.munCrates.get(e.id);
        if (c) {
          this.disposeGroup(c.dev.group);
          this.munCrates.delete(e.id);
        }
        const at = new THREE.Vector3(e.x, e.y, e.z);
        this.effects.burst(at, 0xffa53a, 34, 8, 0.14);
        this.effects.burst(at, 0x3a3128, 26, 7, 0.16);
        this.effects.muzzle(at, 4, true);
        const d = at.distanceTo(this.camera.position);
        this.audio.boom(clamp(1 - d / 90, 0.1, 1), this.panTo(e.x, e.z));
        if (me) this.local!.shake = Math.max(this.local!.shake, clamp(1 - d / 22, 0, 1));
        break;
      }
      case "crateDel": {
        const c = this.munCrates.get(e.id);
        if (c) {
          this.disposeGroup(c.dev.group);
          this.munCrates.delete(e.id);
        }
        break;
      }
      case "trophy": {
        this.pickups.addTrophy(e.id, e.owner, e.x, e.y, e.z, e.veh);
        this.effects.burst(new THREE.Vector3(e.x, e.y + 0.7, e.z), 0x53d8ff, 14, 3.5, 0.1);
        break;
      }
      case "trophyHit":
        this.pickups.setTrophyCharges(e.id, e.left);
        break;
      case "respawn": {
        const a = this.actors[e.id];
        if (a) {
          a.alive = true;
          a.downed = false;
          a.lifeState = "alive";
          a.hp = 100;
          a.armor = 0;
          a.helmet = false;
          a.gasMask = 0;
          a.hasSelfRevive = false;
          a.air = FALL;
          a.veh = -1;
          a.seat = -1;
          a.pos.set(e.x, e.y, e.z);
          a.deadFor = 0;
        }
        if (me && e.id === me.id) {
          this.respawnDeadline = -1;
          this.local!.spectateId = -1;
          if (this.setup?.surge) {
            this.local!.resetSurgeGear();
            this.announce("SURGE REDEPLOY", "Starter SMG + 2 plates — back in the fight", "good");
          } else {
            this.announce("REDEPLOYED", "Back over the island", "good");
          }
          this.audio.heal();
          this.hudTimer = 0;
        }
        break;
      }
      case "say":
        this.announce(e.title, e.sub, e.tone);
        if (e.tone === "warn") this.audio.warning();
        break;
      case "end":
        this.onEnd(e.team, e.winner);
        break;
      case "downed":
        if (me && e.id === me.id) {
          this.announce("YOU'RE DOWN", "Crawl to a team-mate", "warn");
          this.audio.defeat();
        } else if (me && e.by === me.id) {
          this.score += 50;
          this.pushPop("+50  DOWNED", "downed");
          this.hudTimer = 0;
        }
        break;
      case "revived":
        if (me && e.id === me.id) {
          this.announce("REVIVED", "Back in the fight", "good");
          this.audio.heal();
        }
        break;
    }
  }

  private onKill(e: Extract<Ev, { k: "kill" }>) {
    const me = this.local?.me;
    const victim = this.actors[e.victim];
    const killer = this.actors[e.killer];
    if (!victim) return;
    if (me && this.contract?.kind === "bounty" && e.victim === this.contract.targetId) {
      if (e.killer === me.id) this.completeContract(BOUNTY_REWARD, 2, "CONTRACT COMPLETE", "BOUNTY ELIMINATED — +$3,000");
      else this.completeContract(BOUNTY_POACH, 0, "BOUNTY POACHED", "+$1,000 partial payout");
    }
    victim.alive = false;
    victim.lifeState = "eliminated";
    victim.deathDirX = e.dx;
    victim.deathDirZ = e.dz;
    this.effects.puff(new THREE.Vector3(victim.pos.x, victim.pos.y + 0.4, victim.pos.z), 0xb8a888, 1.7, 0.9, 0.5, 0.55, 2.2);
    const label = (a: Actor) => (a === me ? "You" : a.name);
    this.feed = [
      ...this.feed,
      { id: this.uid++, killer: killer ? label(killer) : e.weapon, victim: label(victim), weapon: e.weapon, headshot: e.head, distance: e.dist, at: this.mt },
    ].slice(-3);

    if (me && killer === me && victim !== me) {
      const s = this.stats;
      s.kills++;
      if (e.head) s.headshots++;
      s.streak = this.mt - s.lastKill <= 4.5 ? s.streak + 1 : 1;
      s.lastKill = this.mt;
      const long = e.dist > 65;
      const blank = e.dist < 7;
      const streakPts = s.streak === 2 ? 150 : s.streak === 3 ? 250 : s.streak > 3 ? 250 + (s.streak - 3) * 50 : 0;
      const points = 100 + (e.head ? 50 : 0) + (long ? 75 : 0) + (blank ? 50 : 0) + streakPts;
      this.score += points;
      if (e.weapon === "THROWING KNIFE" || e.weapon === "KNIFE") this.pushPop("+100  SILENT KNIFE KILL", "silent");
      else if (e.weapon === "MELEE") this.pushPop("+100  MELEE ELIMINATION", "melee");
      else this.pushPop("+100  ELIMINATION", "elim");
      if (e.head) this.pushPop("+50  HEADSHOT", "head");
      if (long) this.pushPop("+75  LONGSHOT", "long");
      if (blank) this.pushPop("+50  POINT BLANK", "elim");
      if (s.streak === 2) this.pushPop("+150  DOUBLE KILL", "multi");
      else if (s.streak === 3) this.pushPop("+250  TRIPLE KILL", "multi");
      else if (s.streak > 3) this.pushPop(`+${streakPts}  ${STREAKS[Math.min(s.streak, STREAKS.length - 1)]}`, "multi");
      // squad wipe: last living member of a multi-man enemy team drops
      const teamSize = this.actors.reduce((n, a) => n + (a.teamId === victim.teamId ? 1 : 0), 0);
      if (
        victim.teamId !== me.teamId && teamSize > 1 &&
        !this.actors.some((a) => a.teamId === victim.teamId && a.alive)
      ) {
        this.score += 200;
        this.pushPop("+200  SQUAD WIPED", "multi");
      }
      if (s.streak === 3 && this.local) {
        this.local.activateUav();
        this.pushPop("UAV ONLINE", "info");
      }
      this.mark("kill");
      this.audio.kill();
    }

    if (me && killer && killer !== me && killer.teamId === me.teamId && victim !== me && this.respawnDeadline > 0) {
      this.respawnDeadline = Math.max(this.mt, this.respawnDeadline - 6);
    }

    // squad banners: last reviver gone, or you just died
    const livingMates = me ? this.actors.filter((a) => a !== me && a.teamId === me.teamId && a.alive) : [];
    if (me && victim !== me && victim.teamId === me.teamId && !livingMates.some((a) => !a.downed)) {
      this.audio.stinger();
      this.announce("SQUAD WIPED", me.alive ? `${victim.name} is gone — no-one left to pick you up` : "No team-mates remaining", "warn");
      if (!me.alive) {
        if (this.local) this.local.spectateId = killer?.id ?? -1;
        if (this.resultsIn < 0) this.resultsIn = 2.6;
      }
    }
    if (me && victim === me) {
      const surge = !!this.setup?.surge && this.zone.phaseIndex <= 2;
      const willRespawn = surge || (!!this.setup?.resurgence && this.zone.phaseIndex <= 2);
      if (willRespawn) this.respawnDeadline = this.mt + (surge ? 8 : 12);
      this.placement = e.left + 1;
      this.input.aimToggle = false;
      this.mapOpen = false;
      this.audio.defeat();
      this.audio.stinger();
      const mate = livingMates.find((a) => !a.downed) ?? livingMates[0];
      if (mate && this.local) {
        // spectate the last living team-mate until the squad is wiped / match ends
        this.local.spectateId = mate.id;
        this.resultsIn = -1;
        this.announce("ELIMINATED", `Spectating ${mate.name}`, "warn");
      } else {
        if (this.local) this.local.spectateId = killer ? killer.id : -1;
        this.resultsIn = willRespawn ? -1 : 2.6;
        this.announce(
          "ELIMINATED",
          surge
            ? "SURGE REDEPLOY — back in 8s"
            : willRespawn
              ? "Resurgence — redeploying shortly"
              : killer
                ? `by ${killer.name} · ${e.weapon}`
                : e.weapon,
          "warn",
        );
      }
    }
    this.hudTimer = 0;
  }

  private onEnd(team: number, winner: string) {
    const me = this.local?.me;
    this.winner = winner;
    if (me && me.team === team) {
      this.won = true;
      this.placement = 1;
      this.resultsIn = this.resultsDone ? -1 : me.alive ? 1.6 : this.resultsIn;
      this.announce("WINNER WINNER", "Chicken dinner!", "gold");
    }
    const results = this.store.get().results;
    if (results) this.store.set({ results: { ...results, winner } });
    else if (this.resultsIn < 0) this.resultsIn = 1.6;
  }

  private showResults() {
    const me = this.local?.me;
    const setup = this.setup;
    if (!me || !setup || this.resultsDone) return;
    this.resultsDone = true;
    const s = this.stats;
    const field = setup.actors.length;
    const combat = this.score - (setup.mode === "campaign" ? this.runScore : 0);
    const accuracy = s.shots ? s.hits / s.shots : 0;
    const lines: [string, number][] = [["Combat score", combat]];
    if (this.won) {
      lines.push(["Chicken dinner bonus", setup.mode === "campaign" ? 500 * this.level : 1000]);
      lines.push(["Health bonus", Math.round(Math.max(0, me.hp) * 3)]);
      lines.push(["Accuracy bonus", Math.round(accuracy * 500)]);
    } else lines.push(["Placement bonus", Math.max(0, field - this.placement) * 20]);
    this.score += lines.slice(1).reduce((n, [, v]) => n + v, 0);
    const earned = this.score - (setup.mode === "campaign" ? this.runScore : 0);
    const xp = Math.round(earned / 5) + 25;
    const coinGain = Math.min(300, 25 + s.kills * 20 + (this.won ? 150 : Math.max(0, field - this.placement) * 4));

    let newBest = false;
    const profile = this.accounts.current;
    if (profile) {
      newBest = this.score > profile.best;
      this.accounts.save({
        ...profile,
        xp: profile.xp + xp,
        coins: profile.coins + coinGain,
        best: Math.max(profile.best, this.score),
        matches: profile.matches + 1,
        wins: profile.wins + (this.won ? 1 : 0),
        kills: profile.kills + s.kills,
        deaths: profile.deaths + (me.alive ? 0 : 1),
        headshots: profile.headshots + s.headshots,
        unlocked: this.won && setup.mode === "campaign" ? Math.max(profile.unlocked, this.level + 1) : profile.unlocked,
      });
    }
    if (this.won) this.audio.victory();

    const results: Results = {
      won: this.won, mode: setup.mode, level: this.level, rank: this.placement, field, kills: s.kills, headshots: s.headshots,
      damage: Math.round(s.damage), breaks: s.breaks, platesUsed: s.platesUsed,
      loadoutName: `${WEAPONS[this.loadout.primary].name} + ${WEAPONS[this.loadout.secondary].name}`,
      accuracy, time: s.time, lines, total: this.score, xp, coins: coinGain, newBest, winner: this.winner, isHost: !this.client,
    };
    this.input.active = false;
    this.input.reset();
    this.input.aimToggle = false;
    this.input.exitLock();
    this.mapOpen = false;
    this.store.set({
      results, phase: "results", profile: this.accounts.current ? { ...this.accounts.current } : null,
      toast: null, pop: [], marker: null, mapOpen: false, menuOpen: false, dying: false, needsClick: false,
    });
  }

  /* ----------------------------------------------------------- pause etc. */

  pause() {
    const s = this.store.get();
    if (s.phase !== "playing" || !this.local?.me.alive) return;
    if (this.host || this.client) {
      if (s.menuOpen) {
        this.resume();
        return;
      }
      this.input.reset();
      this.input.exitLock();
      this.mapOpen = false;
      this.buyOpen = false;
      this.store.set({ menuOpen: true, mapOpen: false, buyOpen: false });
      return;
    }
    this.input.active = false;
    this.input.reset();
    this.input.exitLock();
    this.mapOpen = false;
    this.buyOpen = false;
    this.store.set({ phase: "paused", mapOpen: false, buyOpen: false, needsClick: false });
  }

  resume() {
    const s = this.store.get();
    if (s.phase !== "paused" && !s.menuOpen) return;
    this.input.active = true;
    this.input.reset();
    this.audio.unlock();
    if (!s.touch) this.input.requestLock();
    this.store.set({ phase: "playing", menuOpen: false });
  }

  toggleMap() {
    this.mapOpen = !this.mapOpen;
    if (this.mapOpen) this.buyOpen = false;
    this.store.set({ mapOpen: this.mapOpen, buyOpen: this.buyOpen });
  }

  setLoadout(l: Loadout) {
    this.loadout = l;
    saveLoadout(l);
    this.store.set({ loadout: { ...l } });
  }

  setSandboxGuns(on: boolean) {
    this.sandboxGuns = on;
    try {
      localStorage.setItem("lastzone.sandboxGuns.v1", on ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
    this.store.set({ sandboxGuns: on });
  }

  private toggleDoor(i: number, loud = false, ajar = false) {
    const px = this.local?.me.pos.x;
    const pz = this.local?.me.pos.z;
    if (this.client) {
      // optimistic prediction; the host's verdict arrives via snapshot/event
      if (loud) { if (!this.world.bashDoor(i, px, pz)) this.world.setDoor(i, true, px, pz); }
      else if (ajar) this.world.setDoorAjar(i, true);
      else this.world.toggleDoor(i, px, pz);
      this.doorPredictAt.set(i, this.mt);
      this.client.send({ t: "req", r: { k: "door", i, loud: loud || undefined, ajar: ajar || undefined } });
    } else if (loud) {
      if (!this.world.bashDoor(i, px, pz)) this.world.setDoor(i, true, px, pz);
      this.match?.request(this.local!.me.id, { k: "door", i, loud: true });
    } else if (ajar) {
      this.world.setDoorAjar(i, true);
      this.match?.request(this.local!.me.id, { k: "door", i, ajar: true });
    } else {
      this.world.toggleDoor(i, px, pz);
      const door = this.world.doors[i];
      if (door) this.emit({ k: "doorState", i, angle: door.open ? door.angle : 0, bashed: false });
    }
  }

  selectWeapon(id: WeaponId) {
    this.input.press(`slot${WEAPON_ORDER.indexOf(id) + 1}` as Action);
  }

  /* ----------------------------------------------------------- main loop */

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    this.pumpWorldBuild();
    const dt = this.advance(now);
    const t0 = performance.now();
    this.pickups.setMarkersVisible((this.local?.adsK ?? 0) <= 0.25);
    if (this.local?.thermalActive) {
      const l = this.local;
      this.thermal.renderFrame(l.me, this.actors, this.vehicles, l.thermalPal, l.thermalScreenMesh);
    } else {
      this.thermal.clearScreen();
      this.world.updateWaterReflection(this.renderer, this.camera);
      this.composer.render();
    }
    const renderMs = performance.now() - t0;
    this.adaptResolution(dt);
    // F3 perf readout: smoothed, written 4x/s straight to the DOM node
    this.perfMs += (renderMs - this.perfMs) * 0.08;
    if (dt > 0) this.perfFps += (1 / dt - this.perfFps) * 0.06;
    this.perfT += dt;
    if (this.perfT >= 0.25) {
      this.perfT = 0;
      const el = this.overlay.perf;
      if (el && this.store.get().settings.perfHud) {
        const info = this.renderer.info;
        el.textContent =
          `FPS ${Math.round(this.perfFps)} · ${this.perfMs.toFixed(1)} ms render\n` +
          `DRAW ${info.render.calls} · TRI ${Math.round(info.render.triangles / 1000)}k\n` +
          `GEO ${info.memory.geometries} · TEX ${info.memory.textures}`;
      }
    }
  };

  private advance(now: number) {
    let dt = clamp((now - this.last) / 1000, 0, 0.25);
    this.last = now;
    const total = dt;
    while (dt > 0.0001) {
      const step = Math.min(dt, 0.05);
      this.tick(step);
      dt -= step;
    }
    return Math.min(total, 0.05);
  }

  /** Drops the render resolution if the device can't keep up. */
  private adaptResolution(dt: number) {
    if (this.store.get().phase !== "playing") return;
    this.frameTime += dt;
    this.frameCount++;
    if (this.frameTime < 3) return;
    if (this.frameTime / this.frameCount > 1 / 34 && this.pixelRatio > 0.7) {
      this.pixelRatio = Math.max(0.7, this.pixelRatio - 0.25);
      this.renderer.setPixelRatio(this.pixelRatio);
      this.resize();
    }
    this.frameTime = this.frameCount = 0;
  }

  private tick(dt: number) {
    this.wall += dt;
    // F3: toggle the performance readout
    if (this.input.consume("perf")) {
      this.updateSettings({ perfHud: !this.store.get().settings.perfHud });
    }
    if (this.input.consume("perfAudit")) this.perfAuditCommand();
    // voice: Y flips ALL/TEAM channel; talking = open mic or held V (push-to-talk)
    if (this.voice) {
      if (this.input.consume("voiceChannel")) this.toggleVoiceChannel();
      const st = this.store.get().settings;
      this.voice.setTalking(st.openMic || this.input.pttHeld());
    }
    // friend invites expire; friend presence re-checks every 30s in menu/lobby
    const inv = this.store.get().friendInvite;
    if (inv && Date.now() > inv.expiresAt) {
      this.presence?.respond(inv.id, false);
      this.store.set({ friendInvite: null });
    }
    const phase = this.store.get().phase;
    const cur = this.accounts.current;
    if (cur && !this.presence?.ready && Date.now() - this.presenceRetryAt > 15_000) {
      // presence peer never came up (broker hiccup at sign-in) — try again
      this.startPresence(cur);
    } else if (cur?.friends.length && (phase === "menu" || phase === "lobby") && Date.now() - this.friendRefreshAt > 30_000) {
      void this.refreshFriends();
    }
    if (this.store.get().phase === "loading") { this.input.endFrame(); return; }
    if (!this.setup) this.updateMenu(dt);
    else if (this.store.get().phase !== "paused") this.updateMatch(dt);
    this.input.endFrame();
  }

  private updateMenu(dt: number) {
    const hero = this.hero.root.position;
    this.hero.animate(dt, { speed: 0, mx: 0, mz: 1, stance: 0, lean: 0, pitch: 0, air: "ground", aiming: false, reload: -1, sprint: false });
    this.hero.root.rotation.y = -0.5;
    const portrait = this.camera.aspect < 0.9;
    const angle = 0.42 + Math.sin(this.wall * 0.2) * 0.3;
    const dist = portrait ? 5.6 : 4.1;
    this.camera.position.set(hero.x + Math.sin(angle) * dist, hero.y + 1.65, hero.z + Math.cos(angle) * dist);
    this.camera.position.y = Math.max(this.camera.position.y, this.world.getHeight(this.camera.position.x, this.camera.position.z) + 0.5);
    const fx = -Math.sin(angle);
    const fz = -Math.cos(angle);
    const side = portrait ? 0 : Math.min(1.35, this.camera.aspect * 0.75);
    this.camera.lookAt(hero.x + fz * side, hero.y + (portrait ? 0.75 : 1.2), hero.z - fx * side);
    const fov = portrait ? 62 : 44;
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.effects.update(dt, this.camera.position);
    this.world.update(dt, hero, this.camera.position);
  }

  private frameInfo(): LocalFrame {
    const s = this.store.get();
    return {
      mt: this.mt,
      plane: this.planePos,
      planeYaw: flightYaw(this.setup!.path),
      window: jumpWindow(this.setup!.path),
      blocked: s.menuOpen || s.buyOpen || s.phase !== "playing",
      autoFire: s.settings.autoFire && s.touch,
      sensitivity: s.settings.sensitivity,
      reticleStyle: s.settings.reticleStyle ?? 0,
      dotColor: s.settings.dotColor ?? "red",
      infilCam: this.infil.stage1 ? this.infil.pose : null,
    };
  }

  private updateMatch(dt: number) {
    const setup = this.setup!;
    const local = this.local;
    if (this.input.consume("pause")) {
      if (local && local.binoc) {
        local.cancelBinoc(); // Esc = free binocular cancel, no pause menu
      } else if (this.loadoutPickerOpen) {
        this.setLoadoutPicker(false);
      } else {
        this.pause();
        if (this.store.get().phase === "paused") return;
      }
    }
    if (this.input.consume("mute")) this.updateSettings({ muted: !this.store.get().settings.muted });
    if (this.input.consume("map")) this.toggleMap();
    if (!(local && local.me.veh >= 0) && this.input.consume("inventory")) {
      this.invOpen = !this.invOpen;
      this.store.set({ invOpen: this.invOpen });
    }
    this.updateContracts(dt);
    // Buy Station: F (or 6) opens within 2.6 m when no door has claim on F;
    // number keys 1-6 quick-buy from the menu; Esc/F/damage/>3.2 m closes
    const buyIdx = this.nearBuyStation(2.6);
    this.buyNearIdx = buyIdx;
    if (this.buyOpen) {
      const quick: Action[] = ["slot1", "slot2", "slot3", "slot4", "streak", "buy", "buy7", "buy8", "buy9"];
      for (let qi = 0; qi < 9; qi++) if (this.input.consume(quick[qi])) this.buyItem(BUY_MENU[qi].id);
    }
    const doorWins = this.local !== null && this.local.doorTarget() >= 0;
    if (!this.buyOpen && buyIdx >= 0 && (this.input.consume("buy") || (!doorWins && this.input.consume("use")))) {
      this.setBuyOpen(true, buyIdx);
    } else if (this.buyOpen) {
      const wide = this.nearBuyStation(3.2, this.buyStationIdx);
      if (wide !== this.buyStationIdx || (!doorWins && this.input.consume("use"))) this.setBuyOpen(false);
    }
    // F at a landed Tactical Loadout crate opens the loadout picker overlay
    if (this.local && !this.loadoutPickerOpen && !this.buyOpen) {
      const ld = this.pickups.loadoutDropState;
      const me = this.local.me;
      if (ld && ld.landed && !me.downed && me.veh < 0 && Math.hypot(ld.x - me.pos.x, ld.y - me.pos.y, ld.z - me.pos.z) < 3.1 && this.local.doorTarget() < 0 && this.input.consume("use")) {
        this.setLoadoutPicker(true);
      }
    }
    if (this.loadoutPickerOpen && this.input.consume("use")) this.setLoadoutPicker(false);
    // F opens the airdrop when standing next to it (but a targeted door wins F)
    if (this.local && this.pickups.airdrop?.state === "landed") {
      const d = this.pickups.airdrop;
      const me = this.local.me;
      if (Math.hypot(d.target.x - me.pos.x, d.target.z - me.pos.z) < 2.6 && this.local.doorTarget() < 0 && this.input.consume("use")) {
        this.request({ k: "airdrop" });
      }
    }
    this.mt += dt;
    planeAt(setup.path, this.mt, this.planePos);
    this.planeMesh.visible = this.mt < jumpWindow(setup.path)[1] + 10;
    this.planeMesh.position.copy(this.planePos);
    this.planeMesh.rotation.y = flightYaw(setup.path);
    this.planeSpin(dt);
    for (let i = 0; i < this.glbProps.length; i++) this.glbProps[i].rotation.z += dt * (i % 2 ? 36 : -36);
    this.infil.update(dt, this.mt, local?.me ?? null, this.planePos, flightYaw(setup.path), this.audio, local?.airSink ?? 0, this.planeMesh.visible);

    if (this.client) {
      // a host that vanished without saying goodbye
      if (performance.now() - this.heardHostAt > 20000) {
        this.lostHost("Lost connection to the host");
        return;
      }
      this.applySnapshots();
    }
    const frame = this.frameInfo();
    // client/menu: predict the consist locally (host state overwrites via snapshots / copy below)
    // host: advance the consist STRICTLY FIRST (before player/bot/vehicle
    // updates and the camera) so riders inherit the exact per-tick car delta
    if (!this.match) this.trainRig?.sim.update(dt);
    else this.match.advanceTrain(dt, this.mt);
    local?.update(dt, frame);
    this.match?.update(dt, this.mt);
    if (this.match) this.trainRig?.sim.copyFrom(this.match.train);
    this.updateTrainVisual(dt);
    this.updateWaterAudio();
    {
      const burns = this.grenades.activeBurns();
      for (let i = 0; i < burns.length; i++) {
        const b = burns[i];
        const d = Math.hypot(b.x - this.camera.position.x, b.y - this.camera.position.y, b.z - this.camera.position.z);
        this.audio.thermiteBed(`th${i}`, clamp(1 - d / 45, 0, 1), this.panTo(b.x, b.z));
      }
      if (burns.length === 0) this.audio.thermiteBed("th0", 0);
    }
    // canvas grade: downed desaturation wins over the visual preset
    const flt = local?.me.downed
      ? "saturate(0.32) contrast(1.08)"
      : this.store.get().settings.visual === "bright"
        ? "saturate(1.08) brightness(1.04)"
        : "saturate(0.66) contrast(1.04) brightness(1.02) sepia(0.1)";
    if (flt !== this.lastCanvasFilter) {
      this.renderer.domElement.style.filter = flt;
      this.lastCanvasFilter = flt;
    }
    this.senseScan(dt);
    if (local && local.me.air !== PLANE) this.audio.warAmbience(dt);
    // SURGE REDEPLOY switches off for the last stand (Circle 4)
    if (this.setup?.surge && !this.surgeBannerDone && this.zone.phaseIndex >= 3) {
      this.surgeBannerDone = true;
      this.announce("SURGE REDEPLOY DISABLED — LAST STAND", "No more drops — fight for the win", "warn");
      this.audio.redeployAlert();
    }
    if (local?.me.alive) this.stats.time += dt;

    this.sendAcc += dt;
    if (this.sendAcc >= 0.066) {
      this.sendAcc = 0;
      if (this.match && this.host) this.host.broadcast({ t: "snap", s: this.match.snapshot(this.mt) });
      if (this.client && local) this.client.send({ t: "pose", s: local.me.pack(this.mt) });
    }
    if (this.client) {
      this.pingAcc += dt;
      if (this.pingAcc > 2) {
        this.pingAcc = 0;
        this.pingAt = performance.now();
        this.client.send({ t: "ping", ts: this.pingAt });
      }
    }

    for (const a of this.actors) a.animate(dt, this.wall, this.camera.position);
    this.updateZipVisuals();
    local?.updateCamera(dt, frame);
    // rebuild every vehicle's seats from actor claims, glue driven hulls to
    // their (interpolated/local) driver actor so car and driver never drift
    // apart, and wear hull damage as smoke/fire puffs
    for (const [i, v] of this.vehicles.entries()) {
      v.seats.fill(-1);
      for (const a of this.actors) {
        if (a.alive && a.veh === i && a.seat >= 0 && a.seat < v.seats.length) v.seats[a.seat] = a.id;
      }
      const drv = this.actors[v.driverId];
      if (drv) {
        drv.poseDrive = true;
        if (!(local && drv === local.me)) {
          v.pos.copy(drv.pos);
          v.yaw = drv.yaw;
          v.speed = drv.speed;
        }
        // the driver sprite sits on the actual driver seat (the actor origin
        // stays at the hull centre for snapshot glue)
        v.seatWorld(0, 0, this.scratchV);
        drv.soldier.root.position.copy(this.scratchV);
      }
      for (let sIdx = 1; sIdx < v.seats.length; sIdx++) {
        const occ = this.actors[v.seats[sIdx]];
        if (occ) occ.poseDrive = v.spec.seats[sIdx].poseDrive;
      }
      v.sync(dt);
      // rail-crossing clunk: rising edge onto the ballast shoulder thumps
      v.clunkCd -= dt;
      {
        const bh = this.world.railBallastHeight(v.pos.x, v.pos.z);
        const onRail = bh > -Infinity && bh > this.world.getHeight(v.pos.x, v.pos.z) + 0.06;
        if (onRail && !v.wasBallast && Math.abs(v.speed) > 2.5 && v.clunkCd <= 0) {
          const d = Math.hypot(v.pos.x - this.camera.position.x, v.pos.z - this.camera.position.z);
          this.audio.railClunk(clamp(1 - d / 45, 0, 1) * clamp(Math.abs(v.speed) / 9, 0.3, 1), this.panTo(v.pos.x, v.pos.z));
          v.clunkCd = 0.5;
        }
        v.wasBallast = onRail;
        // steel scrape sparks where the hull kisses a moving car wall
        if (v.scrapeFlash > 0.5 && !v.exploded) {
          v.tireWorld(0, this.scratchV);
          this.scratchV.y = v.pos.y + 0.5;
          this.effects.burst(this.scratchV, 0xffc46a, 5, 4.2, 0.045);
          v.scrapeFlash = 0;
        }
      }
      this.vehicleSmoke(v, dt);
      // driving on bare rims throws orange sparks off the flat corners
      if (v.flatCount > 0 && !v.exploded) {
        v.sparkAcc += dt;
        if (v.sparkAcc > 0.07) {
          v.sparkAcc = 0;
          if (Math.abs(v.speed) > 2) {
            for (let w = 0; w < 4; w++) {
              if (!v.flat[w]) continue;
              v.tireWorld(w, this.scratchV);
              this.scratchV.y = v.pos.y + 0.05;
              this.effects.burst(this.scratchV, 0xffa03c, 3, 3.2, 0.035);
            }
          }
        }
      }
    }
    // the nearest other driven vehicle gets a distance/pan engine voice;
    // a passenger hears their own hull at cabin volume instead
    if (local && local.me.veh >= 0 && local.me.seat > 0) {
      const pv = this.vehicles[local.me.veh];
      this.audio.engine(Math.min(1, pv.speed / 19), 0.45, 0, 1, 0.3, pv.kind);
      this.audio.tireFlat(pv.flatCount > 0 ? clamp(pv.speed / 14, 0, 1) * 0.7 : 0, 0);
    } else if (local && local.me.veh < 0) {
      let bestD = 130;
      let bestV: Vehicle | null = null;
      for (const v of this.vehicles) {
        if (v.driverId < 0 || Math.abs(v.speed) < 0.5) continue;
        const d = v.pos.distanceTo(local.me.pos);
        if (d < bestD) {
          bestD = d;
          bestV = v;
        }
      }
      if (bestV) {
        const rel = wrapAngle(Math.atan2(bestV.pos.x - local.me.pos.x, bestV.pos.z - local.me.pos.z) - local.me.yaw);
        const spd01 = Math.min(1, Math.abs(bestV.speed) / 19);
        if (this.farPrevVeh !== bestV) {
          this.farPrevVeh = bestV;
          this.farPrev01 = spd01;
          this.farLoad = 0;
        }
        // estimate throttle from acceleration for the exhaust/load character
        const accel = Math.max(0, Math.min(1, ((spd01 - this.farPrev01) / Math.max(dt, 1e-3)) * 2.6));
        this.farLoad += (accel - this.farLoad) * 0.25;
        this.farPrev01 = spd01;
        this.audio.engine(spd01, (1 - bestD / 130) * 0.9, Math.sin(rel), 1, this.farLoad, bestV.kind);
        this.audio.tireFlat(
          bestV.flatCount > 0 ? clamp(1 - bestD / 130, 0, 1) * clamp(Math.abs(bestV.speed) / 14, 0, 1) : 0,
          Math.sin(rel),
        );
      } else {
        this.audio.engine(0, 0, 0, 1);
        this.audio.tireFlat(0);
      }
    } else if (local) this.audio.engine(0, 0, 0, 1);
    // burning wrecks crackle and unopened crates hum, nearest first
    if (local) {
      let fireD = 20;
      let fireV: Vehicle | null = null;
      for (const v of this.vehicles) {
        if (!v.disabled || v.exploded) continue;
        const d = v.pos.distanceTo(local.me.pos);
        if (d < fireD) {
          fireD = d;
          fireV = v;
        }
      }
      let fireX = fireV ? fireV.pos.x : Number.NaN;
      let fireZ = fireV ? fireV.pos.z : Number.NaN;
      for (const fz of this.effects.fires) {
        const d = Math.hypot(fz.x - local.me.pos.x, fz.z - local.me.pos.z);
        if (d < fireD) {
          fireD = d;
          fireX = fz.x;
          fireZ = fz.z;
        }
      }
      if (Number.isFinite(fireX)) this.audio.fireLoop(clamp(1 - fireD / 20, 0, 1), this.panTo(fireX, fireZ));
      else this.audio.fireLoop(0);
      // flashbang whiteout decay + master muffle lifecycle
      const flashLeft = this.flashEnd - this.mt;
      const flashA = flashLeft > 0 && this.flashDur > 0 ? clamp(Math.pow(flashLeft / this.flashDur, 0.5), 0, 1) : 0;
      if (Math.abs(flashA - this.flashShown) > 0.02) {
        this.flashShown = flashA;
        this.store.set({ flash: flashA });
      }
      if (flashLeft <= 0 && this.flashDur > 0) {
        this.flashDur = 0;
        this.audio.setMuffled(false);
      }
      let crateD = 14;
      let crateHit: { x: number; z: number; gold: boolean } | null = null;
      for (const c of this.pickups.crates) {
        if (c.open) continue;
        const d = Math.hypot(c.x - local.me.pos.x, c.z - local.me.pos.z);
        if (d < crateD) {
          crateD = d;
          crateHit = c;
        }
      }
      if (crateHit) this.audio.crateHum(clamp((1 - crateD / 14) * (crateHit.gold ? 1.35 : 1), 0, 1), this.panTo(crateHit.x, crateHit.z));
      else this.audio.crateHum(0);
      // counter-radar drone hum bed (nearest drone aloft)
      {
        let humLevel = 0;
        let humPan = 0;
        const cam = this.camera.position;
        for (const d of this.pickups.drones.values()) {
          const dd = Math.hypot(d.group.position.x - cam.x, d.group.position.y - cam.y, d.group.position.z - cam.z);
          if (dd >= 110) continue;
          const lv = clamp(1 - dd / 110, 0, 1);
          if (lv > humLevel) {
            humLevel = lv;
            humPan = this.panTo(d.group.position.x, d.group.position.z);
          }
        }
        this.audio.droneHum(humLevel, humPan);
      }
    }
    this.pickups.update(dt, this.mt);
    this.pickups.updateTrophies(this.vehicles);
    this.updateFieldDevices(dt);
    this.grenades.update(dt, this.mt);
    this.knives.setViewer(this.camera.position);
    this.knives.update(dt, this.mt);
    this.effects.update(dt, this.camera.position);
    this.footsteps(dt);
    this.world.update(dt, local?.me.pos ?? this.planePos, this.camera.position);
    this.zone.updateVisuals(dt, this.camera.position.x, this.camera.position.y, this.camera.position.z, (x, z) => this.world.getHeight(x, z));
    // inside-gas atmosphere: fog tint/squeeze, HUD haze, and the toxic hiss
    // loop all follow proximity to the border (0 inside-safe … 1 deep in gas)
    if (local && local.me.alive && !this.zone.finished && local.me.air !== PLANE) {
      const edge = this.zone.edgeDistance(local.me.pos.x, local.me.pos.z);
      const fogTarget = edge > 0 ? clamp(0.35 + edge / 10, 0, 1) : clamp(1 + edge / 25, 0, 1) * 0.35;
      this.gasK = damp(this.gasK, fogTarget, 3, dt);
      this.world.setGasFog(this.gasK);
      this.audio.gasHiss(edge > 0 ? 1 : this.gasK * 0.7);
    } else {
      this.gasK = damp(this.gasK, 0, 3, dt);
      this.world.setGasFog(this.gasK);
      this.audio.gasHiss(0);
    }

    if (this.resultsIn > 0) {
      this.resultsIn -= dt;
      if (this.resultsIn <= 0) this.showResults();
    }
    if (this.store.get().phase !== "playing" || !local) return;
    this.outside = local.me.alive && local.me.air !== PLANE && local.me.air !== FALL && !this.zone.contains(local.me.pos.x, local.me.pos.z) && this.mt > frame.window[1];
    this.drawOverlay();
    this.hudTimer -= dt;
    if (this.hudTimer <= 0) this.pushHud();
  }

  /** Nearby opponents can be heard — that's how you find them without a radar. */
  private footsteps(dt: number) {
    const me = this.local?.me;
    if (!me) return;
    for (const a of this.actors) {
      if (a === me || !a.alive || a.air !== GROUND || a.veh >= 0 || a.speed < 1.5 || a.stance > 1) continue;
      const d = a.pos.distanceTo(me.pos);
      if (d > 24) continue;
      if (a.silentT > 0) continue; // SILENT STEP: no footstep audio at all
      let walked = (this.stepDist.get(a.id) ?? 0) + a.speed * dt;
      if (walked > 1.9) {
        walked = 0;
        this.audio.step((1 - d / 26) * (a.stance === 1 ? 0.5 : 1.7), this.panTo(a.pos.x, a.pos.z), 1, !this.world.isInside(a.pos.x, a.pos.z));
        if (this.world.nearestShatteredGlass(a.pos.x, a.pos.z) < 1.4) {
          this.audio.glassTick(clamp(1 - d / 26, 0, 1), this.panTo(a.pos.x, a.pos.z));
        }
      }
      this.stepDist.set(a.id, walked);
    }
  }

  /* ------------------------------------------------------------------ HUD */

  private mates() {
    const me = this.local?.me;
    return me ? this.actors.filter((a) => a !== me && a.team === me.team) : [];
  }

  /** Hull damage states worn as smoke/fire puffs from the hood. */
  private vehicleSmoke(v: Vehicle, dt: number) {
    v.fxT -= dt;
    if (v.fxT > 0) return;
    const at = v.hoodWorld(this.scratchV);
    if (v.exploded) {
      v.fxT = 0.5;
      this.effects.puff(at, 0x2e2c28, 0.8, 1.8, 0.7, 0.35, 1.4); // charred wreck smoulder
    } else if (v.hpFrac > 0.65) {
      v.fxT = 0.3;
    } else if (v.hpFrac > 0.35) {
      v.fxT = 0.22; // light smoke
      this.effects.puff(at, 0x9aa0a4, 1.0, 1.5, 1.1, 0.5, 1.3);
    } else if (v.hpFrac > DISABLED_FRAC) {
      v.fxT = 0.11; // heavy smoke with licking flames
      this.effects.puff(at, 0x3c3f42, 1.25, 1.7, 1.3, 0.6, 1.3);
      if (Math.random() < 0.5) this.effects.puff(at, 0xff7a2a, 0.55, 0.5, 1.6, 0.7, 1.2);
    } else {
      v.fxT = 0.05; // crippled and burning down
      this.effects.puff(at, Math.random() < 0.6 ? 0xff8c3a : 0x2a2a2a, 1.1, 0.9, 2.0, 0.75, 1.3);
    }
  }

  private drawOverlay() {
    const local = this.local!;
    const me = local.me;
    const o = this.overlay;
    const mates = this.mates().filter((a) => a.alive);
    const bearing = (x: number, z: number) => ((-Math.atan2(x - me.pos.x, z - me.pos.z) * 180) / Math.PI + 360) % 360;
    if (o.compass) {
      const heading = ((((-local.yaw * 180) / Math.PI) % 360) + 360) % 360;
      this.shotBlips = this.shotBlips.filter((b) => this.mt - b.t < 1.4);
      drawCompass(
        o.compass,
        heading,
        mates.map((a) => bearing(a.pos.x, a.pos.z)),
        this.shotBlips.map((b) => ({ brg: bearing(b.x, b.z), a: Math.max(0, 1.4 - (this.mt - b.t)) })),
      );
    }

    const foeList = this.actors.filter((a) => a !== me && a.alive && a.team !== me.team && !(a.phantom && a.speed > 0.6));
    const jammed = this.enemyDroneJamming();
    const scrambled = jammed || foeList.some((a) => a.counterT > 0 && a.pos.distanceTo(me.pos) < 60);
    const uavFoes = local.uavActive
      ? foeList.map((a, i) => {
          let x = a.pos.x;
          let z = a.pos.z;
          if (scrambled) {
            x += Math.sin(this.mt * 11 + i * 2.3) * 7;
            z += Math.cos(this.mt * 9.3 + i * 1.7) * 7;
          }
          return { x, z, dy: a.pos.y - me.pos.y, ...(local.advancedUav ? { yaw: a.yaw } : {}) };
        })
      : [];
    const drop = this.pickups.airdrop;
    const airborne = me.air === PLANE || me.air === FALL || me.air === CHUTE;
    const data: MapData = {
      map: this.world.mapCanvas,
      x: me.pos.x,
      z: me.pos.z,
      yaw: local.yaw,
      zone: this.zone.current,
      next: this.zone.finished ? null : this.zone.next,
      airdrop: drop && drop.state !== "looted" ? drop.target : null,
      mates: mates.map((a) => a.pos),
      vehicles: this.vehicles.filter((v) => v.driverId < 0).map((v) => v.pos),
      path: airborne || this.mt < jumpWindow(this.setup!.path)[1] + 10 ? this.setup!.path : null,
      plane: this.mt < jumpWindow(this.setup!.path)[1] + 10 ? { x: this.planePos.x, z: this.planePos.z, yaw: flightYaw(this.setup!.path) } : undefined,
      train: (() => { const f = this.trainRig?.frame(0, this.trainFrameTmp) ?? this.trainFrameTmp; return { x: f.x, z: f.z, yaw: f.yaw }; })(),
      pois: this.world.pois,
      footprints: this.world.buildingFootprints(),
      crates: this.pickups.crates.filter((c) => !c.open).map((c) => ({ x: c.x, z: c.z, gold: c.gold, open: c.open })),
      zips: this.world.zips.filter((z) => z.kind !== "balloon").map((z) => ({ kind: z.kind === "zip" ? ("zip" as const) : ("ascender" as const), ax: z.a.x, az: z.a.z, bx: z.b.x, bz: z.b.z })),
      balloons: this.world.zips.filter((z) => z.kind === "balloon").map((z) => ({ x: z.a.x, z: z.a.z, readyAt: this.world.balloons[z.balloon]?.ready ? -1 : (this.world.balloons[z.balloon]?.readyAt ?? -1) })),
      shots: this.shotBlips.map((b) => ({ x: b.x, z: b.z, dy: b.y - me.pos.y, a: Math.max(0, 1.4 - (this.mt - b.t)) })),
      teamsAlive: new Set(this.actors.filter((a) => a.alive).map((a) => a.teamId)).size,
      aliveCount: this.actors.filter((a) => a.alive).length,
      uavPhase: local.uavActive ? (this.mt % 2.5) / 2.5 : -1,
      foes: uavFoes,
      stations: this.pickups.stations,
      radios: this.radios,
      contractTarget:
        this.contract?.kind === "bounty" && this.actors[this.contract.targetId]
          ? { x: this.actors[this.contract.targetId].pos.x, z: this.actors[this.contract.targetId].pos.z }
          : null,
      contractTerminal: this.contract?.kind === "intel" ? { x: this.contract.tx, z: this.contract.tz } : null,
      nextReveal: this.nextReveal,
      scrambled,
      jammed,
      streakIcons: this.pickups.streakMapIcons(this.mt),
      drones: [...this.pickups.drones.values()].map((d) => ({ x: d.group.position.x, z: d.group.position.z, mine: d.owner === me.id })),
      time: this.mt,
    };
    if (o.minimap) drawMinimap(o.minimap, data, false);
    if (this.mapOpen && o.bigmap) drawMinimap(o.bigmap, data, true);

    if (o.crosshair) {
      const half = this.container.clientHeight / 2;
      const gap = (Math.tan(local.spread()) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * half;
      o.crosshair.style.setProperty("--gap", `${clamp(gap, 3, 80).toFixed(1)}px`);
      o.crosshair.dataset.target = local.onTarget ? "1" : "0";
    }

    if (o.damage) {
      this.damageFrom = this.damageFrom.filter((d) => this.mt - d.t < 1.6);
      for (let i = 0; i < o.damage.children.length; i++) {
        const el = o.damage.children[i] as HTMLElement;
        const d = this.damageFrom[i];
        if (!d) {
          el.style.opacity = "0";
          continue;
        }
        el.style.transform = `rotate(${wrapAngle(local.yaw - Math.atan2(d.x - me.pos.x, d.z - me.pos.z))}rad)`;
        el.style.opacity = String(clamp(1.6 - (this.mt - d.t), 0, 1));
      }
    }
    this.drawTags(mates);
    this.drawThermalOverlay();
    this.drawDmgNums();
    this.drawPing();
    if (o.gasHaze) drawGasHaze(o.gasHaze, this.gasK, this.mt);
    if (o.gasmask) drawGasMask(o.gasmask, clamp(me.gasMask / 12, 0, 1));
    if (o.veh) {
      const v = me.veh >= 0 ? this.vehicles[me.veh] : undefined;
      if (v) {
        drawVehicleHud(o.veh, {
          kind: v.kind,
          seat: me.seat,
          seatCount: v.spec.seats.length,
          occupied: v.seats.map((s) => s >= 0),
          hpFrac: v.hpFrac,
          fuelFrac: v.fuelFrac,
          kmh: v.speed * 3.6,
          disabled: v.disabled,
          burning: v.disabled && !v.exploded,
        }, this.mt);
      } else {
        // not seated (just exited, or the vehicle was destroyed under us):
        // wipe the last vehicle plate so the name/hull/seat pips don't
        // freeze on screen — drawVehicleHud clears-then-draws, but only
        // runs while seated, so the canvas needs an explicit clear here
        const g = o.veh.getContext("2d");
        if (g) {
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.clearRect(0, 0, o.veh.width, o.veh.height);
        }
      }
    }
  }

  /** Floating damage numbers at the hit point. */
  private drawDmgNums() {
    const root = this.overlay.dmgnums;
    if (!root) return;
    this.dmgNums = this.dmgNums.filter((n) => this.mt - n.t < 0.9);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const v = new THREE.Vector3();
    for (let i = 0; i < root.children.length; i++) {
      const el = root.children[i] as HTMLElement;
      const n = this.dmgNums[i];
      if (!n) {
        el.style.opacity = "0";
        continue;
      }
      v.copy(n.pos);
      v.y += (this.mt - n.t) * 0.9;
      v.project(this.camera);
      if (v.z > 1) {
        el.style.opacity = "0";
        continue;
      }
      el.textContent = n.text;
      el.style.color = n.head ? "#ffd21f" : "#fff";
      el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%,-100%)`;
      el.style.opacity = String(clamp(1.2 - (this.mt - n.t), 0, 1));
    }
  }

  /** Pulse Scan wall-reveal silhouettes ONLY — drawn through walls by design
   *  (the grenade's one job). Thermal optics no longer use this canvas: they
   *  render through the depth-tested FLIR pass in thermal.ts. */
  private drawThermalOverlay() {
    const canvas = this.overlay.thermal;
    const local = this.local;
    if (!canvas || !local) return;
    const anyReveal = this.actors.some((a) => a.revealedUntil > this.mt && a.id !== me.id);
    if (!anyReveal) {
      const g = canvas.getContext("2d");
      if (g && canvas.width > 0) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); }
      return;
    }
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const me = local.me;
    const targets: ThermalTarget[] = [];
    const v = this.tmpV ?? (this.tmpV = new THREE.Vector3());
    const push = (x: number, y: number, z: number, s: number, kind: ThermalTarget["kind"], dim: boolean, hot: number) => {
      const dist = Math.hypot(x - this.camera.position.x, y - this.camera.position.y, z - this.camera.position.z);
      if (dist > 320 || dist < 1.5) return;
      v.set(x, y, z).project(this.camera);
      if (v.z >= 1 || v.x < -1.15 || v.x > 1.15 || v.y < -1.15 || v.y > 1.15) return;
      targets.push({ x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, s: (s * h) / (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)), kind, dim, hot });
    };
    for (const a of this.actors) {
      if (!a.alive || a.id === me.id || a.team === me.team || a.air === PLANE) continue;
      const revealed = a.revealedUntil > this.mt;
      if (!revealed) continue;
      if (revealed && a.perk3 === "phantom") continue; // PHANTOM stays hidden from Pulse Scan
      const dim = a.perk3 === "phantom";
      push(a.pos.x, a.pos.y + (a.stance === 2 ? 0.55 : 1.05), a.pos.z, a.stance === 2 ? 1.1 : 1.8, "person", dim, dim ? 0.25 : 1);
    }
    for (const veh of this.vehicles) {
      if (veh.exploded) continue;
      const burning = veh.disabled && !veh.exploded;
      const hot = burning ? 1 : veh.speed > 0.5 || veh.seats.some((s) => s >= 0) ? 0.7 : 0.4;
      push(veh.pos.x, veh.pos.y + 0.9, veh.pos.z, 1.9, "vehicle", false, hot);
      if (burning) push(veh.pos.x, veh.pos.y + 1.4, veh.pos.z, 1.5, "fire", false, 1);
    }
    drawThermal(canvas, targets, 0, this.mt);
  }

  /** Name tags for team-mates only. */
  private drawTags(mates: Actor[]) {
    const root = this.overlay.tags;
    if (!root) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const v = new THREE.Vector3();
    for (const a of this.mates()) {
      let el = this.tagEls.get(a.id);
      if (!el || el.parentElement !== root) {
        el?.remove();
        el = document.createElement("span");
        el.className = "nametag";
        root.appendChild(el);
        this.tagEls.set(a.id, el);
      }
      v.set(a.pos.x, a.pos.y + (a.stance === 2 ? 0.9 : 2.3), a.pos.z);
      const dist = v.distanceTo(this.camera.position);
      v.project(this.camera);
      const show = mates.includes(a) && a.air !== PLANE && v.z < 1;
      el.style.display = show ? "block" : "none";
      if (!show) continue;
      // ADS hygiene: never inside a scope; faded when aiming or near the crosshair centre
      const px = ((v.x + 1) / 2) * w, py = ((1 - v.y) / 2) * h;
      const centreDist = Math.hypot(px - w / 2, py - h / 2);
      const adsK = this.local?.adsK ?? 0;
      el.style.opacity = this.local?.scoped ? "0" : centreDist < 140 ? "0.08" : adsK > 0.25 ? "0.15" : "1";
      el.textContent = a.downed
        ? `✚ ${a.name} — DOWNED ${Math.max(0, Math.round(a.downedHp))} HP`
        : `▼ ${a.name} ${Math.round(dist)}m`;
      el.classList.toggle("downed-tag", a.downed);
      el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%,-100%)`;
    }
  }

  /** Projected contextual ping marker (single-tap point or 4s red enemy tracker). */
  private drawPing() {
    const root = this.overlay.pings;
    const local = this.local;
    if (!root || !local) return;
    let el = root.children[0] as HTMLElement | undefined;
    if (!el) {
      el = document.createElement("span");
      el.className = "world-ping";
      root.appendChild(el);
    }
    const p = local.pingState;
    if (!p || local.scoped) { el.style.display = "none"; return; }
    const v = new THREE.Vector3().copy(p.pos);
    const dist = v.distanceTo(this.camera.position);
    v.project(this.camera);
    if (v.z > 1 || v.z < -1) { el.style.display = "none"; return; }
    el.style.display = "block";
    el.style.color = p.danger ? "#ff4747" : "#ffc233";
    el.textContent = `${p.danger ? "◆" : "◇"} ${p.label} ${Math.round(dist)}m`;
    el.style.transform = `translate(${((v.x + 1) / 2) * this.container.clientWidth}px, ${((1 - v.y) / 2) * this.container.clientHeight}px) translate(-50%,-140%)`;
  }

  private announce(title: string, sub: string, tone: Toast["tone"]) {
    this.store.set({ toast: { id: this.uid++, title, sub, tone } });
  }

  /** Stacked score popups (armor broken / elimination / headshot / longshot / streaks). */
  private pushPop(text: string, kind: PopKind) {
    this.pops.push({ id: this.uid++, text, kind, at: this.mt });
    if (this.pops.length > 8) this.pops = this.pops.slice(-8); // ring of 8; HUD shows the last 4
    this.store.set({ pop: [...this.pops] });
  }

  /**
   * Magnified-optic scope glints + Sixth Sense off-screen threat edges.
   * Runs at 20 Hz with preallocated scratch vectors (zero per-frame allocation).
   * Glint: enemy bot ADS with a magnified optic (Kar98k/HDR-50 8x tier, MK-14
   * marksman tier), aim within ~28° of the player camera, clear LoS (walls,
   * terrain, doors and smoke all block via world.lineOfSight).
   * Sixth Sense: aiming enemy outside the central 48° of view within 120 m.
   */
  private senseScan(dt: number) {
    this.senseScanT += dt;
    if (this.senseScanT < 0.05) return;
    const step = this.senseScanT;
    this.senseScanT = 0;
    const me = this.local?.me;
    const settings = this.store.get().settings;
    let tL = 0;
    let tR = 0;
    let tB = 0;
    let slot = 0;
    if (me && me.alive && me.air === GROUND) {
      this.camera.getWorldDirection(this.scanFwd);
      this.scanRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const cam = this.camera.position;
      for (const a of this.actors) {
        if (!a.bot || !a.alive || a.downed || a.air !== GROUND || !a.aiming) continue;
        const dx = a.pos.x - cam.x;
        const dy = a.pos.y - cam.y;
        const dz = a.pos.z - cam.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > 260 * 260) continue;
        const tier = a.weapon === "sniper" || a.weapon === "hdr50" ? 2 : a.weapon === "mk14" ? 1 : 0;
        const wantGlint = tier > 0;
        const wantSense = settings.sixthSense && this.loadout.perks[2] === "sixthsense" && distSq < 120 * 120;
        if (!wantGlint && !wantSense) continue;
        const dist = Math.sqrt(distSq);
        a.point(1, this.scanEye);
        const cp = Math.cos(a.pitch);
        const fx = Math.sin(a.yaw) * cp;
        const fy = Math.sin(a.pitch);
        const fz = Math.cos(a.yaw) * cp;
        const tx = cam.x - this.scanEye.x;
        const ty = cam.y - this.scanEye.y;
        const tz = cam.z - this.scanEye.z;
        const tl = Math.hypot(tx, ty, tz) || 1;
        const aimDot = (fx * tx + fy * ty + fz * tz) / tl;
        const viewDot = -(this.scanFwd.x * tx + this.scanFwd.y * ty + this.scanFwd.z * tz) / tl;
        let clear: boolean | null = null;
        if (wantGlint && aimDot > 0.883 && viewDot > 0.08) {
          clear = this.world.lineOfSight(this.scanEye, cam);
          if (clear) {
            const k = clamp((aimDot - 0.883) / 0.117, 0, 1);
            const rangeK = clamp((dist - 45) / 195, 0, 1);
            const scale = (tier === 2 ? 1.15 : 0.72) * (0.72 + 0.6 * rangeK);
            let op = (tier === 2 ? 0.95 : 0.7) * (0.35 + 0.65 * k);
            if (dist < 14) op *= 0.55; // never blinding up close
            this.effects.setGlint(
              slot++,
              this.scanEye.x + fx * 0.45, this.scanEye.y + fy * 0.45, this.scanEye.z + fz * 0.45,
              scale, op, tier === 2 ? 0xfff1d4 : 0xbdf3ff,
            );
          }
        }
        if (wantSense && viewDot < 0.669 && aimDot > 0.85) {
          clear ??= this.world.lineOfSight(this.scanEye, cam);
          if (clear) {
            const hl = Math.hypot(tx, tz) || 1;
            const r = -(this.scanRight.x * tx + this.scanRight.z * tz) / hl;
            const f = -(this.scanFwd.x * tx + this.scanFwd.z * tz) / hl;
            const behind = f < -0.35;
            if (behind) tB = 1;
            else if (r >= 0) tR = 1;
            else tL = 1;
            const last = this.senseLastSound.get(a.id);
            if (last === undefined || this.mt - last >= 0.3) {
              this.senseLastSound.set(a.id, this.mt);
              this.audio.alertSense(behind ? 0 : r >= 0 ? 0.6 : -0.6);
            }
          }
        }
      }
    }
    this.effects.hideGlints(slot);
    // smooth attack/decay so the edge pulse feels urgent without flicker
    const atk = Math.min(1, step * 11);
    const dec = Math.min(1, step * 3.2);
    const lvl = this.senseLevel;
    lvl.left += (tL - lvl.left) * (tL > lvl.left ? atk : dec);
    lvl.right += (tR - lvl.right) * (tR > lvl.right ? atk : dec);
    lvl.bottom += (tB - lvl.bottom) * (tB > lvl.bottom ? atk : dec);
  }

  private mark(kind: "hit" | "head" | "armor" | "break" | "kill" | "veh") {
    this.store.set({ marker: { id: this.uid++, kind } });
  }

  /** Balloon sway + destroy smoke, canopy visibility from mirrored state, spatial zip motor bed (≤35 m). */
  private updateZipVisuals() {
    const local = this.local;
    const me = local?.me;
    for (const z of this.world.zips) {
      if (z.kind === "balloon" && z.sway) {
        const bst = this.world.balloons[z.balloon];
        if (bst && !bst.ready && this.mt >= bst.readyAt) bst.ready = true; // clients infer re-inflation from the host's readyAt
        z.sway.visible = !!bst?.ready;
        if (z.sway.visible) {
          z.sway.rotation.x = Math.sin(this.mt * 0.23 + z.id * 2.1) * 0.024;
          z.sway.rotation.z = Math.cos(this.mt * 0.19 + z.id * 1.3) * 0.024;
        }
        const until = this.balloonSmoke.get(z.balloon);
        if (until) {
          if (this.mt < until) {
            balloonCentre(z, this.zipTmp);
            this.effects.puff(this.zipTmp, 0x444444, 4.5, 1.6, 1.6, 0.55, 2.2);
          } else this.balloonSmoke.delete(z.balloon);
        }
      }
    }
    if (me) {
      let lv = 0;
      let pan = 0;
      let rate = 1;
      for (const a of this.actors) {
        if (!a.alive || !a.zipActive || a.zipId < 0) continue;
        if (a === me) {
          lv = 0.9;
          pan = 0;
          rate = 0.85 + (local!.zipRideSpd / 22) * 0.35;
        } else {
          const d = a.pos.distanceTo(me.pos);
          if (d < 35) {
            const l = 1 - d / 35;
            if (l * 0.9 > lv) {
              lv = l * 0.9;
              pan = this.panTo(a.pos.x, a.pos.z);
              rate = 1;
            }
          }
        }
      }
      this.audio.zipMotor(lv, pan, rate);
    }
  }

  private pushHud() {
    this.hudTimer = 0.08;
    const local = this.local;
    if (!local || !this.setup) return;
    const me = local.me;
    this.feed = this.feed.filter((f) => this.mt - f.at < 6);
    if (this.pops.some((pp) => this.mt - pp.at >= 1.6)) this.pops = this.pops.filter((pp) => this.mt - pp.at < 1.6);
    const s = this.store.get();
    this.store.set({
      mode: this.setup.mode,
      level: this.level,
      themeName: this.cfg.theme.name,
      score: this.score,
      kills: this.stats.kills,
      pop: [...this.pops],
      alive: this.actors.reduce((n, a) => n + (a.alive ? 1 : 0), 0),
      teamsAlive: new Set(this.actors.filter((a) => a.alive).map((a) => a.teamId)).size,
      spectating: !me.alive && local.spectateId >= 0 ? (this.actors[local.spectateId]?.name ?? null) : null,
      health: Math.ceil(Math.max(0, me.hp)),
      lowHp: me.alive && !me.downed && me.hp <= 35 ? clamp((35 - me.hp) / 35, 0, 1) * 0.75 + 0.25 : 0,
      chutePrompt: me.alive && me.air === FALL && me.landedAt < 1e8 && me.pos.y - this.world.supportHeight(me.pos.x, me.pos.z, me.pos.y) > 5.5,
      armor: Math.round((Math.min(MAX_ARMOR, Math.max(0, me.armor)) / MAX_ARMOR) * 100),
      armorAbs: Math.ceil(me.armor),
      plateFlash: local.plateFlash,
      uavActive: local.uavActive,
      stimActive: local.stimActive,
      stamina: local.stamina,
      inGas: me.air !== 1 && !this.zone.finished && !this.zone.contains(me.pos.x, me.pos.z),
      helmet: me.helmet,
      medkits: local.medkits,
      knives: local.knives,
      knifeInv: local.knives,
      stims: local.stims,
      uavCharges: local.uavCharges,
      cash: Math.max(0, Math.floor(me.cash)),
      strikeHeld: local.strikeHeld,
      streak: local.streak,
      binocState: local.binocState,
      banner: this.banner && this.mt < this.banner.until ? this.banner : null,
      radarJammed: this.enemyDroneJamming(),
      droneActive: [...this.pickups.drones.values()].some((d) => d.owner === me.id),
      nearLoadoutCrate: (() => {
        const ld = this.pickups.loadoutDropState;
        return !!ld && ld.landed && Math.hypot(ld.x - me.pos.x, ld.y - me.pos.y, ld.z - me.pos.z) < 3.1;
      })(),
      strikeCd: Math.ceil(local.strikeCdT),
      binoc: local.binoc,
      binocDist: Math.round(local.binocDist),
      contractKind: this.contract?.kind ?? "",
      contractT: this.contract ? Math.max(0, this.contract.endsAt - this.mt) : 0,
      contractBars:
        this.contract?.kind === "bounty" && this.actors[this.contract.targetId]
          ? threatBars(Math.hypot(this.actors[this.contract.targetId].pos.x - me.pos.x, this.actors[this.contract.targetId].pos.z - me.pos.z))
          : 0,
      contractProg: this.contract?.kind === "intel" ? Math.min(1, this.contract.progress) : -1,
      buyNear: this.buyNearIdx,
      gasMask: Math.round(me.gasMask),
      hasSelfRevive: me.hasSelfRevive,
      counterActive: local.counterActive,
      advancedUav: local.advancedUav,
      uavStack: local.uavStack,
      trophies: local.trophies,
      buyOpen: this.buyOpen,
      buyStation: this.buyOpen && this.buyStationIdx >= 0 ? this.pickups.stations[this.buyStationIdx].name : "",
      duos: !!this.setup.duos,
      redeployReady: !!this.setup.duos && this.actors.some((a) => a !== me && a.teamId === me.teamId && !a.alive),
      respawnIn: !me.alive && this.respawnDeadline > 0 ? Math.max(0, Math.ceil(this.respawnDeadline - this.mt)) : -1,
      lethal: this.loadout.lethal,
      tactical: local.scannerEquipped() ? "scanner" : (this.loadout.tactical as TacticalId),
      weapon: me.weapon,
      perk1: this.loadout.perks[0],
      perk2: this.loadout.perks[1],
      perk3: this.loadout.perks[2],
      fieldKind: local.field,
      fieldFrac: 1 - local.fieldCd / FIELD_RECHARGE,
      silentT: local.silentT,
      scannerBat: local.scannerBattery,
      nearCrate: local.nearCrateId >= 0,
      scannerUp: local.scannerRaised,
      arsenal: local.slots.map((id) => ({ id, mag: local.mag[id], reserve: local.reserve[id], optic: local.opticOf(id) })),
      reload: me.reload,
      heal: local.healProgress,
      scoped: local.scoped && me.alive && me.air === GROUND,
      aiming: local.aimT > 0.35,
      optic: local.opticId,
      scopeK: local.scopeK,
      scopeSwayX: local.scopeSwayX,
      scopeSwayY: local.scopeSwayY,
      scopeShadowX: local.scopeShadowX,
      scopeShadowY: local.scopeShadowY,
      opticAlt: local.opticAltActive,
      thermalOn: local.thermalActive,
      thermalPal: local.thermalPal,
      breathState: local.breathState,
      breathLeft: local.breathLeft,
      rangeDist: local.rangeDist,
      rangeLock: local.rangeLock,
      dropK: local.dropK,
      cookK: local.cookK,
      throwBack: local.throwBackActive,
      threats: this.grenades.threatsFor(me.pos, local.yaw, me.id),
      stimFlash: local.stimFlashK,
      gasVision: local.gasVisionK,
      lethalN: local.lethalCount,
      tacticalN: local.tacticalCount,
      aimK: local.aimT,
      stance: me.stance,
      lean: me.lean,
      air: me.air,
      infilStage: me.air === PLANE ? (this.infil.stage1 ? 1 : 2) : me.air === FALL ? 3 : me.air === CHUTE ? 4 : 0,
      inPlane: this.actors.reduce((n, a) => n + (a.alive && a.air === PLANE ? 1 : 0), 0),
      fallSpeed: Math.round(local.airSink),
      airDive: local.airDive,
      altitude: me.air === FALL || me.air === CHUTE ? Math.round(local.airAlt) : Math.max(0, Math.round(me.pos.y - this.world.getHeight(me.pos.x, me.pos.z))),
      canJump: local.canJump && me.air === PLANE,
      chuteReady: local.canRedeploy,
      vehicle: me.veh >= 0 ? "driving" : local.nearVehicle >= 0 ? "enter" : null,
      vehiclePrompt:
        me.veh < 0 && local.nearVehicle >= 0 && me.alive && !me.downed
          ? local.driverSeatOpen(local.nearVehicle)
            ? "E:DRIVE|F:RIDE"
            : "F:RIDE"
          : null,
      speed: Math.round(me.speed * 3.6),
      sprintLock: this.input.sprintLocked,
      sliding: local.sliding,
      stateName: local.state.toUpperCase(),
      plates: local.plates,
      plating: local.plateProgress,
      downed: me.downed ? Math.ceil(me.bleed) : -1,
      bleedFrac: me.downed ? clamp(me.bleed / (me.hasSelfRevive ? 18 : 45), 0, 1) : 0,
      fadeK: this.fadeK,
      sense: { left: this.senseLevel.left, right: this.senseLevel.right, bottom: this.senseLevel.bottom },
      selfRevive: local.selfReviveProgress,
      reviving: me.downed && me.revive > 0,
      invOpen: this.invOpen,
      buyPrompt: this.nearBuyStation() >= 0,
      doorPrompt: (() => {
        if (me.air !== GROUND || me.veh >= 0 || local.nearVehicle >= 0) return null;
        const di = local.doorTarget();
        const buy = this.nearBuyStation() >= 0;
        if (di >= 0) {
          const door = this.world.doors[di];
          const core = door.state === "ajar" || door.open ? `[${bindLabel("use")}] CLOSE DOOR` : `[${bindLabel("use")}] OPEN DOOR`;
          return buy ? `${core}  ·  ${bindLabel("buy")} — Buy Station` : core;
        }
        if (buy) return `${bindLabel("buy")} — Buy Station`;
        const drop = this.pickups.airdrop;
        if (drop?.state === "landed" && Math.hypot(drop.target.x - me.pos.x, drop.target.z - me.pos.z) < 2.6) return `${bindLabel("use")} — Open airdrop`;
        return null;
      })(),
      cratePrompt: local.crateTarget >= 0 && me.alive && !me.downed && me.air === GROUND && me.veh < 0 ? `[${bindLabel("use")}] OPEN SUPPLY CRATE` : null,
      trainPrompt: me.alive && !me.downed ? local.trainTargetLabel : null,
      zipPrompt: local.zipPrompt,
      groundWep: (() => {
        if (local.groundWepTarget < 0) return null;
        const gw = this.pickups.weapons.get(local.groundWepTarget);
        if (!gw) return null;
        const def = WEAPONS[gw.w];
        const CLASS_LABEL: Record<string, string> = { ar: "AR", smg: "SMG", sniper: "SNIPER", marksman: "DMR", shotgun: "SHOTGUN", lmg: "LMG", pistol: "PISTOL" };
        const atts: string[] = [];
        const opticName = OPTICS[ATTACHMENT_OPTIC[gw.atts[0] as OpticSlot] ?? "iron"]?.name;
        if (opticName && opticName !== "IRON SIGHTS") atts.push(opticName);
        if (gw.atts[1] === "suppressor") atts.push("SUPPRESSED");
        else if (gw.atts[1] === "compensator") atts.push("COMPENSATOR");
        if (gw.atts[2] === "extended_mag") atts.push("EXTENDED MAG");
        else if (gw.atts[2] === "fast_hands") atts.push("FAST HANDS");
        return { name: def.name, cls: CLASS_LABEL[def.category] ?? def.category.toUpperCase(), gold: gw.gold, atts };
      })(),
      team: this.setup.mode === "team" ? this.mates().filter((a) => !a.bot).map((a) => ({ name: a.name, hp: Math.ceil(a.hp), alive: a.alive, kills: a.kills })) : [],
      zoneLabel: this.mt > jumpWindow(this.setup.path)[1] ? this.zone.label : "",
      zoneWarn: this.zone.shrinking,
      outside: this.outside,
      location: this.world.locationName(me.pos.x, me.pos.z),
      mapOpen: this.mapOpen,
      needsClick: !s.touch && !this.input.locked && !this.input.lockBlocked && !s.menuOpen,
      dying: !me.alive,
      feed: this.feed,
    });
  }
}
