export type Action =
  | "reload" | "jump" | "crouch" | "prone" | "heal" | "lethal" | "tactical" | "use" | "plate" | "melee" | "inventory" | "ping"
  | "slot1" | "slot2" | "slot3" | "slot4" | "next" | "prev" | "pause" | "map" | "inspect" | "stim" | "uav" | "voiceChannel" | "streak"
  | "seat1" | "seat2" | "seat3" | "seat4" | "trophy" | "vehicle" | "buy" | "buy7" | "buy8" | "buy9" | "mute" | "field" | "perf" | "perfAudit" | "opticToggle";

const KEY_ACTIONS: Record<string, Action> = {
  KeyR: "reload",
  Space: "jump",
  KeyC: "crouch",
  KeyH: "heal",
  KeyG: "lethal",
  KeyX: "field",
  F3: "perf",
  KeyB: "stim", // reachable from WASD like Warzone’s equipment cluster
  KeyU: "uav",
  KeyY: "voiceChannel",
  Digit5: "streak",
  KeyQ: "tactical", // Warzone default (lean-left moved to Alt)
  KeyN: "trophy",
  KeyF: "use",
  // E doubles as lean-right while held; the queued tap only enters a vehicle
  // when not ADS (local gates it), so leaning never climbs in by accident
  KeyE: "vehicle",
  Digit6: "buy",
  Digit7: "buy7",
  Digit8: "buy8",
  Digit9: "buy9",
  Digit0: "mute",
  Digit4: "plate",
  // V = melee (gun-butt / combat blade); B becomes push-to-talk (see HELD_KEYS)
  KeyV: "melee",
  Tab: "inventory",
  Digit1: "slot1",
  Digit2: "slot2",
  Digit3: "slot3",
  KeyP: "pause",
  Escape: "pause",
  KeyM: "map",
  KeyI: "inspect",
  KeyT: "opticToggle", // hybrid flip / cant roll / thermal / variable zoom / range zero (while ADS)
};

const HELD_KEYS = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD", "ShiftLeft", "ShiftRight", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "KeyJ", "KeyK", "Enter", "NumpadEnter", "KeyE", "KeyZ", "Space",
]);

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

  /** Is the crouch key (C) currently held? Used for hold-C dolphin dives. */
  crouchHeld() {
    return this.has("KeyC");
  }

  /** Space physically held — the vehicle handbrake while driving */
  jumpHeld() {
    return this.has("Space");
  }

  /** Right mouse button held (lean-out while riding as a cabin passenger) */
  rmbHeld() {
    return this.mouseAim;
  }

  /** F (use) physically held — for hold-to-self-revive while downed */
  useHeld() {
    return this.has("KeyF");
  }

  /** Push-to-talk held? (Z key — the Warzone default — or the touch Talk pad) */
  pttHeld() {
    return this.has("KeyZ") || this.touch.ptt;
  }

  setSprintLockEnabled(enabled: boolean) {
    this.sprintLockEnabled = enabled;
    if (!enabled) this.sprintLocked = false;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return;
    // Ctrl+1..4 jump straight to a vehicle seat; plain 1/2 stay weapon slots.
    // (preventDefault swallows the browser's own tab-number shortcuts)
    if (e.ctrlKey || e.metaKey) {
      const m = /^Digit([1-4])$/.exec(e.code);
      if (m && !e.repeat) {
        e.preventDefault();
        this.queue.add(`seat${m[1]}` as Action);
      }
      // Ctrl alone = prone (Warzone default); KEY_ACTIONS is unreachable
      // past this branch, so queue it here
      if ((e.code === "ControlLeft" || e.code === "ControlRight") && !e.repeat) {
        this.queue.add("prone");
      }
      return;
    }
    if (e.code === "F3" && e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) this.queue.add("perfAudit");
      return;
    }
    // Alt = hold to peek left (lean reads the held set); ping is middle
    // mouse now, the Warzone default. preventDefault swallows browser menus.
    if (e.altKey && (e.code === "AltLeft" || e.code === "AltRight")) {
      e.preventDefault();
      this.keys.add("AltLeft");
      return;
    }
    if (e.altKey) return;
    // tap Shift to lock/unlock sprint; pressing the second Shift key while the first is
    // held (or key repeat) must not flip it twice
    if (
      (e.code === "ShiftLeft" || e.code === "ShiftRight") &&
      !e.repeat &&
      this.sprintLockEnabled &&
      !this.keys.has("ShiftLeft") &&
      !this.keys.has("ShiftRight")
    ) {
      const now = performance.now();
      if (now - this.lastShiftAt <= 280) {
        // double-tap Shift: engage tactical sprint right away and keep the lock on
        this.doubleTapSprint = true;
        this.sprintLocked = true;
      } else this.sprintLocked = !this.sprintLocked;
      this.lastShiftAt = now;
      this.sprintEdge = true;
    }
    const action = KEY_ACTIONS[e.code];
    if (action) {
      e.preventDefault();
      if (!e.repeat) this.queue.add(action);
    }
    if (HELD_KEYS.has(e.code)) {
      e.preventDefault();
      this.keys.add(e.code);
      if (e.code.startsWith("Arrow") || e.code.endsWith("Enter") || e.code === "KeyJ" || e.code === "KeyK") this.lookSource = "keys";
    }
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
    if (e.button === 0) this.mouseFire = true;
    if (e.button === 2) this.mouseAim = true;
    if (e.button === 1) this.queue.add("opticToggle"); // middle mouse: optic mode while ADS, else ping (local decides)
    if (e.button === 3 || e.button === 4) this.queue.add("melee"); // side mouse buttons = melee
  };

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.mouseFire = false;
    if (e.button === 2) this.mouseAim = false;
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
    for (const code in KEY_ACTIONS) {
      if (KEY_ACTIONS[code] === action && this.keys.has(code)) return true;
    }
    return false;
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
    let x = (this.has("KeyD") ? 1 : 0) - (this.has("KeyA") ? 1 : 0) + this.touch.mx;
    let y = (this.has("KeyW") ? 1 : 0) - (this.has("KeyS") ? 1 : 0) + this.touch.my;
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y, sprint: this.has("ShiftLeft", "ShiftRight") || (this.sprintLockEnabled && this.sprintLocked) || this.touch.sprint };
  }

  /** -1 peek left (Alt), +1 peek right (E). Q is tactical now (Warzone). */
  lean() {
    return (this.has("KeyE") ? 1 : 0) - (this.has("AltLeft") ? 1 : 0) || this.touch.lean;
  }

  /** Shift physically held right now (ignores the sprint lock) — for hold-breath while scoped. */
  sprintHeld() {
    return this.has("ShiftLeft", "ShiftRight");
  }

  firing() {
    return this.mouseFire || this.touch.fire || this.has("KeyJ", "Enter", "NumpadEnter");
  }

  aiming() {
    return this.mouseAim || this.aimToggle || this.has("KeyK");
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
