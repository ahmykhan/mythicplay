import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { Game } from "../game/engine";
import type { HudState } from "../game/store";
import { cn } from "../utils/cn";
import { Icon } from "./Icons";

const RADIUS = 54;

interface PadProps {
  label: string;
  className: string;
  active?: boolean;
  onPress?: () => void;
  onRelease?: () => void;
  onDrag?: (dx: number, dy: number) => void;
  children: ReactNode;
}

/** A multi-touch friendly round button. */
function Pad({ label, className, active, onPress, onRelease, onDrag, children }: PadProps) {
  const pointer = useRef<number | null>(null);
  const last = useRef({ x: 0, y: 0 });
  const [down, setDown] = useState(false);

  const release = (e: PointerEvent) => {
    if (e.pointerId !== pointer.current) return;
    pointer.current = null;
    setDown(false);
    onRelease?.();
  };

  return (
    <button
      type="button"
      aria-label={label}
      className={cn("pad absolute", (active || down) && "pad-active", className)}
      onPointerDown={(e) => {
        e.preventDefault();
        if (pointer.current !== null) return;
        pointer.current = e.pointerId;
        last.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDown(true);
        onPress?.();
      }}
      onPointerMove={(e) => {
        if (e.pointerId !== pointer.current || !onDrag) return;
        onDrag(e.clientX - last.current.x, e.clientY - last.current.y);
        last.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      {children}
    </button>
  );
}

export default function TouchControls({ game, hud }: { game: Game; hud: HudState }) {
  const input = game.input;
  const [stick, setStick] = useState<{ x: number; y: number; dx: number; dy: number; sprint: boolean } | null>(null);
  const stickPointer = useRef<number | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const looks = useRef(new Map<number, { x: number; y: number }>());
  const [aim, setAim] = useState(false);

  useEffect(
    () => () => {
      input.touch.mx = input.touch.my = 0;
      input.touch.fire = input.touch.sprint = false;
      input.touch.lean = 0;
    },
    [input],
  );

  // the engine drops the aim toggle on weapon swaps / death
  useEffect(() => setAim(input.aimToggle), [input, hud.weapon, hud.phase, hud.dying]);

  const look = (dx: number, dy: number) => input.addTouchLook(dx, dy);
  const fireDown = () => {
    input.lookSource = "touch";
    input.touch.fire = true;
  };
  const fireUp = () => {
    input.touch.fire = false;
  };

  const endStick = (e: PointerEvent) => {
    if (e.pointerId !== stickPointer.current) return;
    stickPointer.current = null;
    input.touch.mx = input.touch.my = 0;
    input.touch.sprint = false;
    setStick(null);
  };

  const peek = (side: number) => {
    input.touch.lean = input.touch.lean === side ? 0 : side;
  };

  const endLook = (e: PointerEvent) => looks.current.delete(e.pointerId);

  return (
    <div className="absolute inset-0 touch-none select-none">
      {/* drag anywhere to look */}
      <div
        className="absolute inset-0"
        onPointerDown={(e) => {
          looks.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const last = looks.current.get(e.pointerId);
          if (!last) return;
          look(e.clientX - last.x, e.clientY - last.y);
          looks.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerUp={endLook}
        onPointerCancel={endLook}
      />

      {/* floating joystick */}
      <div
        className="absolute bottom-0 left-0 h-[68%] w-[36%] portrait:h-[45%] portrait:w-[55%]"
        onPointerDown={(e) => {
          if (stickPointer.current !== null) return;
          stickPointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          origin.current = { x: e.clientX, y: e.clientY };
          setStick({ x: e.clientX - rect.left, y: e.clientY - rect.top, dx: 0, dy: 0, sprint: false });
        }}
        onPointerMove={(e) => {
          if (e.pointerId !== stickPointer.current) return;
          let dx = e.clientX - origin.current.x;
          let dy = e.clientY - origin.current.y;
          // push well past the ring to sprint
          const sprint = -dy > RADIUS * 1.35;
          const len = Math.hypot(dx, dy);
          if (len > RADIUS) {
            dx *= RADIUS / len;
            dy *= RADIUS / len;
          }
          const dead = len < 7;
          input.touch.mx = dead ? 0 : dx / RADIUS;
          input.touch.my = dead ? 0 : -dy / RADIUS;
          input.touch.sprint = sprint;
          setStick((s) => (s ? { ...s, dx, dy, sprint } : s));
        }}
        onPointerUp={endStick}
        onPointerCancel={endStick}
        onLostPointerCapture={endStick}
      >
        {stick ? (
          <div className="pointer-events-none absolute" style={{ left: stick.x, top: stick.y }}>
            <div className="absolute -left-[54px] -top-[54px] h-[108px] w-[108px] rounded-full border-2 border-white/35 bg-black/25" />
            <div
              className={cn("absolute -left-6 -top-6 h-12 w-12 rounded-full border-2", stick.sprint ? "border-pubg bg-pubg/70" : "border-white/80 bg-white/40")}
              style={{ transform: `translate(${stick.dx}px, ${stick.dy}px)` }}
            />
            {stick.sprint && <span className="text-shadow absolute -left-10 -top-24 w-20 text-center text-xs font-bold tracking-widest text-pubg">SPRINT</span>}
          </div>
        ) : (
          <div className="pointer-events-none absolute bottom-10 left-10 flex h-24 w-24 items-center justify-center rounded-full border-2 border-white/20 bg-black/15 portrait:bottom-32 portrait:left-7">
            <span className="h-10 w-10 rounded-full bg-white/25" />
          </div>
        )}
      </div>

      {/* right thumb cluster */}
      <div className="pointer-events-none absolute bottom-0 right-0 [&>*]:pointer-events-auto portrait:bottom-[112px]">
        <Pad label="Fire" className="bottom-[84px] right-[84px] h-20 w-20" onPress={fireDown} onRelease={fireUp} onDrag={look}>
          <Icon name="bullet" className="h-9 w-9" />
        </Pad>
        <Pad
          label="Aim"
          active={aim}
          className="bottom-[150px] right-[16px] h-14 w-14"
          onPress={() => {
            input.aimToggle = !input.aimToggle;
            input.lookSource = "touch";
            setAim(input.aimToggle);
          }}
          onDrag={look}
        >
          <Icon name="scope" className="h-7 w-7" />
        </Pad>
        <Pad label="Peek left" active={hud.lean < 0} className="bottom-[174px] right-[136px] h-11 w-11" onPress={() => peek(-1)}>
          <Icon name="peekL" className="h-5 w-5" />
        </Pad>
        <Pad label="Peek right" active={hud.lean > 0} className="bottom-[174px] right-[86px] h-11 w-11" onPress={() => peek(1)}>
          <Icon name="peekR" className="h-5 w-5" />
        </Pad>
        <Pad label="Jump" className="bottom-[82px] right-[14px] h-14 w-14" onPress={() => input.press("jump")}>
          <Icon name="jump" className="h-6 w-6" />
        </Pad>
        <Pad label="Crouch" active={hud.stance === 1} className="bottom-[14px] right-[28px] h-13 w-13" onPress={() => input.press("crouch")}>
          <Icon name="crouch" className="h-6 w-6" />
        </Pad>
        <Pad label="Prone" active={hud.stance === 2} className="bottom-[14px] right-[90px] h-13 w-13" onPress={() => input.press("prone")}>
          <Icon name="prone" className="h-7 w-7" />
        </Pad>
        <Pad label="Reload" active={hud.reload >= 0} className="bottom-[16px] right-[152px] h-12 w-12" onPress={() => input.press("reload")}>
          <Icon name="reload" className="h-6 w-6" />
        </Pad>
        <Pad label="Throw lethal" className="bottom-[84px] right-[176px] h-12 w-12" onPress={() => input.press("lethal")}>
          <Icon name="grenade" className="h-6 w-6 text-[#ffc27a]" />
        </Pad>
        <Pad label="Throw tactical" className="bottom-[146px] right-[128px] h-12 w-12" onPress={() => input.press("tactical")}>
          <Icon name="grenade" className="h-6 w-6 text-[#c9ced3]" />
        </Pad>
        <Pad label="Armor plate" className="bottom-[224px] right-[86px] h-12 w-12" onPress={() => input.press("plate")}>
          <Icon name="vest" className="h-6 w-6 text-[#6fb7ff]" />
        </Pad>
        <Pad label="Ping" className="bottom-[282px] right-[140px] h-12 w-12" onPress={() => input.press("ping")}>
          <span className="text-xs font-black tracking-wider text-[#ffc233]">PING</span>
        </Pad>
        <Pad label="Melee" className="bottom-[224px] right-[140px] h-12 w-12" onPress={() => input.press("melee")}>
          <Icon name="jump" className="h-6 w-6 rotate-45" />
        </Pad>
        <Pad label="Inventory" className="bottom-[224px] right-[194px] h-12 w-12" onPress={() => input.press("inventory")}>
          <Icon name="map" className="h-6 w-6" />
        </Pad>
        <Pad label="Heal" active={hud.heal >= 0} className="bottom-[146px] right-[190px] h-12 w-12" onPress={() => input.press("heal")}>
          <Icon name="medkit" className="h-6 w-6 text-[#ff8a8a]" />
        </Pad>
        <Pad label="Stim" active={hud.stimActive} className="bottom-[84px] right-[232px] h-12 w-12" onPress={() => input.press("stim")}>
          <span className="text-sm font-black text-[#4df3ff]">STIM</span>
        </Pad>
        <Pad label="UAV" active={hud.uavActive} className="bottom-[224px] right-[248px] h-12 w-12" onPress={() => input.press("uav")}>
          <span className="text-sm font-black text-[#7dffb0]">UAV</span>
        </Pad>
        <Pad
          label="Talk"
          active={hud.voiceTalking}
          className="bottom-[146px] right-[232px] h-12 w-12"
          onPress={() => {
            input.touch.ptt = true;
          }}
          onRelease={() => {
            input.touch.ptt = false;
          }}
        >
          <Icon name="mic" className="h-6 w-6 text-[#7dffb0]" />
        </Pad>
        {hud.doorPrompt && (
          <Pad
            label="Door"
            className={hud.vehicle ? "bottom-[292px] right-[18px] h-14 w-14" : "bottom-[224px] right-[18px] h-14 w-14"}
            onPress={() => input.press("use")}
          >
            <Icon name="door" className="h-7 w-7 text-pubg" />
          </Pad>
        )}
        {hud.vehicle && (
          <Pad label="Vehicle" active={hud.vehicle === "driving"} className="bottom-[224px] right-[18px] h-14 w-14" onPress={() => input.press("vehicle")}>
            <Icon name="car" className="h-7 w-7 text-pubg" />
          </Pad>
        )}
        {hud.buyPrompt && (
          <Pad label="Buy Station" className="bottom-[224px] right-[94px] h-14 w-14" onPress={() => input.press("buy")}>
            <Icon name="cart" className="h-7 w-7 text-pubg" />
          </Pad>
        )}
      </div>

      {/* left-hand fire button, like PUBG Mobile */}
      <Pad label="Fire (left)" className="left-4 top-[30%] h-14 w-14 portrait:top-[34%]" onPress={fireDown} onRelease={fireUp} onDrag={look}>
        <Icon name="bullet" className="h-6 w-6" />
      </Pad>
    </div>
  );
}
