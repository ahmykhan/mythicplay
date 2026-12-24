import { BIND_DEFS, getBinding, getBindings, onBindingsChanged } from "./keybinds";

export type Action =
  | "reload" | "jump" | "crouch" | "prone" | "heal" | "lethal" | "tactical" | "use" | "plate" | "melee" | "inventory" | "ping"
  | "slot1" | "slot2" | "slot3" | "slot4" | "next" | "prev" | "pause" | "map" | "inspect" | "stim" | "uav" | "voiceChannel" | "streak"
  | "seat1" | "seat2" | "seat3" | "seat4" | "trophy" | "vehicle" | "buy" | "buy7" | "buy8" | "buy9" | "mute" | "field" | "perf" | "perfAudit" | "opticToggle";

/** Binding ids that are held-state only (no queued tap action). */
const HELD_ONLY = new Set(["forward", "back", "strafeLeft", "strafeRight", "sprint", "leanLeft", "leanRight", "ptt", "fire", "aim"]);

/**
 * Collects keyboard, mouse and touch input into one place the game loop can poll.
 * Mouse look uses pointer lock, with a drag-to-look fallback where it isn't allowed
 * (for example inside a sandboxed iframe).
 */
export class Input {
  private readonly keys = new Set<string>();
  private readonly queue = new Set<Action>();
  private lookX = 0;
  private lookY = 0;
  private mouseFire = false;
  private mouseAim = false;
  private el: HTMLElement | null = null;
  private expectUnlock = false;
  readonly touch = { mx: 0, my: 0, fire: false, sprint: false, lean: 0, ptt: false };
  aimToggle = false;
  /** Sprint latched on by tapping Shift (shift-lock sprint); tap Shift again to release. */
  sprintLocked = false;
  private lastShiftAt = -1e9;
  private doubleTapSprint = false;
  private sprintEdge = false;
  /** Whether tapping Shift toggles the sprint lock (setting; holding Shift always sprints). */
  sprintLockEnabled = true;
  /** W-forward sprint engages tactical sprint immediately */
  autoTacEnabled = true;
  locked = false;
  lockBlocked = false;
  /** earliest time a fresh lock attempt may be made again (browser cooldown after ESC/denial) */
  private lockRetryAt = 0;
  lookSource: "mouse" | "touch" | "keys" = "mouse";
  /** True while the game is being played (not in a menu) */
  active = false;
  onLockLost: (() => void) | null = null;

  // --- remappable bindings (see keybinds.ts; rebuilt live on change) ---
  private codeToAction = new Map<string, Action>();
  private heldCodes = new Set<string>();
  private mouseHeld = new Set<string>();
  private fireCode = "mouse0";
  private aimCode = "mouse2";
  private sprintCode = "ShiftLeft";
  private sprintAltCode = "ShiftRight";
  private proneCode = "ControlLeft";
  private leanLeftCode = "AltLeft";
  private leanRightCode = "KeyE";
  private crouchCode = "KeyC";
  private jumpCode = "Space";
  private useCode = "KeyF";
  private pttCode = "KeyZ";

  constructor() {
    this.rebuildBindings();
    onBindingsChanged(() => this.rebuildBindings());
  }

  private sprintAltOf(code: string) {
    return code.includes("Left") ? code.replace("Left", "Right")
      : code.includes("Right") ? code.replace("Right", "Left") : code;
  }

  private rebuildBindings() {
    const b = getBindings();
    this.codeToAction.clear();
    for (const d of BIND_DEFS) {
      const code = b[d.id];
      if (code && !HELD_ONLY.has(d.id)) this.codeToAction.set(code, d.id as Action);
    }
    // buy-menu quick keys + ESC pause stay fixed alongside their bindings
    this.codeToAction.set("Digit7", "buy7");
    this.codeToAction.set("Digit8", "buy8");
    this.codeToAction.set("Digit9", "buy9");
    this.codeToAction.set("Escape", "pause");
    this.heldCodes = new Set(
      ["forward", "back", "strafeLeft", "strafeRight", "sprint", "jump", "crouch", "use", "vehicle", "leanLeft", "leanRight", "ptt", "fire", "aim", "lethal", "tactical"]
        .map((id) => b[id]).filter(Boolean),
    );
    this.fireCode = b.fire ?? "mouse0";
    this.aimCode = b.aim ?? "mouse2";
    this.sprintCode = b.sprint ?? "ShiftLeft";
    this.sprintAltCode = this.sprintAltOf(this.sprintCode);
    this.heldCodes.add(this.sprintAltCode);
    this.proneCode = b.prone ?? "ControlLeft";
    this.leanLeftCode = b.leanLeft ?? "AltLeft";
    this.leanRightCode = b.leanRight ?? "KeyE";
    this.crouchCode = b.crouch ?? "KeyC";
    this.jumpCode = b.jump ?? "Space";
    this.useCode = b.use ?? "KeyF";
    this.pttCode = b.ptt ?? "KeyZ";
    // drop held state for codes no longer bound to anything
    for (const code of [...this.keys]) if (!this.heldCodes.has(code) && !this.codeToAction.has(code)) this.keys.delete(code);
  }

  attach(el: HTMLElement) {
    this.el = el;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("mousemove", this.onMouseMove);
    window.addEventListener("mouseup", this.onMouseUp);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("wheel", this.onWheel, { passive: true });
    el.addEventListener("mousedown", this.onMouseDown);
    el.addEventListener("contextmenu", this.onContext);
    document.addEventListener("pointerlockchange", this.onLockChange);
    document.addEventListener("pointerlockerror", this.onLockError);
  }

  detach() {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("mousemove", this.onMouseMove);
    window.removeEventListener("mouseup", this.onMouseUp);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("wheel", this.onWheel);
    this.el?.removeEventListener("mousedown", this.onMouseDown);
    this.el?.removeEventListener("contextmenu", this.onContext);
    document.removeEventListener("pointerlockchange", this.onLockChange);
    document.removeEventListener("pointerlockerror", this.onLockError);
    this.exitLock();
    this.el = null;
  }

  requestLock() {
    if (!this.el || this.locked) return;
    // respect the browser's post-exit cooldown, then always allow a fresh attempt —
    // a single denial (iframe policy, ESC spam) must never brick mouse look for the session
    if (this.lockBlocked && performance.now() < this.lockRetryAt) return;
    this.lockBlocked = false;
    if (!this.el.requestPointerLock) {
      this.onLockError();
      return;
    }
    try {
      const result = this.el.requestPointerLock() as unknown as Promise<void> | undefined;
      result?.catch?.(() => this.onLockError());
    } catch {
      this.onLockError();
    }
  }

  exitLock() {
    if (document.pointerLockElement) {
      this.expectUnlock = true;
      document.exitPointerLock();
    }
  }

  private onLockChange = () => {
    const locked = !!this.el && document.pointerLockElement === this.el;
    const was = this.locked;
    this.locked = locked;
    if (locked) {
      this.expectUnlock = false;
    } else if (was) {
      this.mouseFire = this.mouseAim = false;
      this.mouseHeld.clear();
      if (!this.expectUnlock && this.active) this.onLockLost?.();
      this.expectUnlock = false;
    }
  };

  private onLockError = () => {
    // Denied (iframe without pointer-lock permission, or the ~1.3 s cooldown
    // after ESC): block briefly, retry on the next click, and free-look meanwhile.
    this.lockBlocked = true;
    this.lockRetryAt = performance.now() + 1400;
  };

  setAutoTacEnabled(enabled: boolean) {
    this.autoTacEnabled = enabled;
  }

  /** Is the crouch key currently held? Used for hold-to-dolphin-dive. */
  crouchHeld() {
    return this.has(this.crouchCode);
  }

  /** Jump key physically held — the vehicle handbrake while driving */
  jumpHeld() {
    return this.has(this.jumpCode);
  }

  /** Aim key held (lean-out while riding as a cabin passenger) */
  rmbHeld() {
    return this.mouseAim || this.has(this.aimCode);
  }

  /** Use key physically held — for hold-to-self-revive while downed */
  useHeld() {
    return this.has(this.useCode);
  }

  /** Push-to-talk held? (bound key — the Warzone default is Z — or the touch Talk pad) */
  pttHeld() {
    return this.has(this.pttCode) || this.touch.ptt;
  }

  setSprintLockEnabled(enabled: boolean) {
    this.sprintLockEnabled = enabled;
    if (!enabled) this.sprintLocked = false;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return;
    const code = e.code;
    // Ctrl+1..4 jump straight to a vehicle seat; plain 1/2 stay weapon slots.
    // (preventDefault swallows the browser's own tab-number shortcuts)
    if (e.ctrlKey || e.metaKey) {
      this.keys.add(code);
      const m = /^Digit([1-4])$/.exec(code);
      if (m && !e.repeat) {
        e.preventDefault();
        this.queue.add(`seat${m[1]}` as Action);
      }
      // prone bound to Ctrl (either side) queues here; a non-Ctrl prone
      // binding queues through the normal path below
      const proneIsCtrl = this.proneCode === "ControlLeft" || this.proneCode === "ControlRight";
      if (!e.repeat && (code === this.proneCode || (proneIsCtrl && (code === "ControlLeft" || code === "ControlRight")))) {
        this.queue.add("prone");
      }
      return;
    }
    if (e.code === "F3" && e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) this.queue.add("perfAudit");
      return;
    }
    // lean-left peek key (hold, remappable) — reads from the held set even as a modifier
    if (code === this.leanLeftCode) {
      e.preventDefault();
      this.keys.add(code);
      return;
    }
    if (e.altKey) {
      this.keys.add(code);
      return;
    }
    // tap sprint key to lock/unlock sprint; pressing the alternate sprint
    // key while the first is held (or key repeat) must not flip it twice
    if (
      (code === this.sprintCode || code === this.sprintAltCode) &&
      !e.repeat &&
      this.sprintLockEnabled &&
      !this.keys.has(this.sprintCode) &&
      !this.keys.has(this.sprintAltCode)
    ) {
      const now = performance.now();
      if (now - this.lastShiftAt <= 280) {
        // double-tap: engage tactical sprint right away and keep the lock on
        this.doubleTapSprint = true;
        this.sprintLocked = true;
      } else this.sprintLocked = !this.sprintLocked;
      this.lastShiftAt = now;
      this.sprintEdge = true;
    }
    const action = this.codeToAction.get(code);
    if (action) {
      e.preventDefault();
      if (!e.repeat) this.queue.add(action);
    }
    if (this.heldCodes.has(code) || action) e.preventDefault();
    this.keys.add(code);
    if (code.startsWith("Arrow") || code.endsWith("Enter") || code === "KeyJ" || code === "KeyK") this.lookSource = "keys";
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onMouseDown = (e: MouseEvent) => {
    if (!this.active) return;
    e.preventDefault();
    if (!this.locked && e.button === 0) {
      this.requestLock();
      if (!this.lockBlocked) return; // lock engaging — swallow this click so it doesn't fire
      // lock denied/cooldown: fall through — the click fires and free-look takes over
    }
    this.lookSource = "mouse";
    const code = `mouse${e.button}`;
    this.mouseHeld.add(code);
    if (code === this.fireCode) this.mouseFire = true;
    if (code === this.aimCode) this.mouseAim = true;
    const act = this.codeToAction.get(code);
    if (act) this.queue.add(act);
    // legacy hardware fallbacks (queue is a set, so double-queue is harmless)
    if (e.button === 1) this.queue.add("opticToggle"); // middle mouse: optic mode while ADS, else ping (local decides)
    if (e.button === 3 || e.button === 4) this.queue.add("melee"); // side mouse buttons = melee
  };

  private onMouseUp = (e: MouseEvent) => {
    const code = `mouse${e.button}`;
    this.mouseHeld.delete(code);
    if (code === this.fireCode) this.mouseFire = false;
    if (code === this.aimCode) this.mouseAim = false;
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.active) return;
    // locked: capture look. Denied (lockBlocked): free-look from raw deltas so the
    // game stays fully playable in iframes that refuse pointer lock. Engaging: wait.
    if (!this.locked && !this.lockBlocked) return;
    // clamp the occasional huge delta some browsers report on lock
    this.lookX += Math.max(-250, Math.min(250, e.movementX));
    this.lookY += Math.max(-250, Math.min(250, e.movementY));
    if (e.movementX || e.movementY) this.lookSource = "mouse";
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.active || !e.deltaY) return;
    this.queue.add(e.deltaY > 0 ? "next" : "prev");
  };

  private onContext = (e: Event) => e.preventDefault();

  private onBlur = () => this.reset();

  addTouchLook(dx: number, dy: number) {
    this.lookX += dx * 1.7;
    this.lookY += dy * 1.7;
    this.lookSource = "touch";
  }

  /** True once when Shift was double-tapped within 280ms (tactical sprint engage). */
  takeDoubleTapSprint() {
    const v = this.doubleTapSprint;
    this.doubleTapSprint = false;
    return v;
  }

  /** True once per fresh Shift press (used to slide-cancel into a sprint). */
  takeSprintEdge() {
    const v = this.sprintEdge;
    this.sprintEdge = false;
    return v;
  }

  press(action: Action) {
    if (this.active) this.queue.add(action);
  }

  consume(action: Action) {
    return this.queue.delete(action);
  }

  /** Is any physical key bound to this action held right now (throw hold-to-aim)? */
  actionDown(action: Action) {
    const code = getBinding(action);
    return this.keys.has(code) || this.mouseHeld.has(code);
  }

  endFrame() {
    this.queue.clear();
  }

  takeLook() {
    const out = { x: this.lookX, y: this.lookY };
    this.lookX = this.lookY = 0;
    return out;
  }

  private has(...codes: string[]) {
    return codes.some((c) => this.keys.has(c));
  }

  keyLook() {
    return {
      x: (this.has("ArrowRight") ? 1 : 0) - (this.has("ArrowLeft") ? 1 : 0),
      y: (this.has("ArrowUp") ? 1 : 0) - (this.has("ArrowDown") ? 1 : 0),
    };
  }

  move() {
    const b = getBindings();
    let x = (this.has(b.strafeRight) ? 1 : 0) - (this.has(b.strafeLeft) ? 1 : 0) + this.touch.mx;
    let y = (this.has(b.forward) ? 1 : 0) - (this.has(b.back) ? 1 : 0) + this.touch.my;
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y, sprint: this.has(this.sprintCode, this.sprintAltCode) || (this.sprintLockEnabled && this.sprintLocked) || this.touch.sprint };
  }

  /** -1 peek left, +1 peek right (bound lean keys; defaults: Alt / E). */
  lean() {
    return (this.has(this.leanRightCode) ? 1 : 0) - (this.has(this.leanLeftCode) ? 1 : 0) || this.touch.lean;
  }

  /** Sprint key physically held right now (ignores the sprint lock) — for hold-breath while scoped. */
  sprintHeld() {
    return this.has(this.sprintCode, this.sprintAltCode);
  }

  firing() {
    return this.mouseFire || this.touch.fire || this.has(this.fireCode, "KeyJ", "Enter", "NumpadEnter");
  }

  aiming() {
    return this.mouseAim || this.aimToggle || this.has(this.aimCode, "KeyK");
  }

  reset() {
    this.keys.clear();
    this.queue.clear();
    this.lookX = this.lookY = 0;
    this.mouseFire = this.mouseAim = false;
    this.sprintLocked = false;
    // stale Shift-tap state must not leak across matches/blur: a latched
    // double-tap or sprint edge would fire on the first frames of the next
    // match, and an old timestamp could fake a fresh double-tap window
    this.doubleTapSprint = false;
    this.sprintEdge = false;
    this.lastShiftAt = -1e9;
    this.touch.mx = this.touch.my = 0;
    this.touch.fire = this.touch.sprint = false;
    this.touch.lean = 0;
  }
}
