// Regression audit for two reported glitches:
//  1. Disconnected in-plane player stays alive: engine.playerLeft() forced
//     air=GROUND and called match.damage(), but actor.invulnerable (derived
//     from air===PLANE in animate()) was still true until the next tick, so
//     damage() swallowed the elimination.
//  2. Sprint state leaks across matches/blur: Input.reset() cleared keys and
//     sprintLocked but not doubleTapSprint / sprintEdge / lastShiftAt, so a
//     stale Shift tap could fire tactical-sprint behavior in the next match.
// Run: npx -y tsx scripts/audit-glitches.ts   (not part of the game bundle)

import { readFileSync } from "node:fs";

const { Input } = await import("../src/game/input");

const fail: string[] = [];
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) console.log(`  ok  ${name}`);
  else { fail.push(`${name} ${detail}`); console.log(`FAIL  ${name} ${detail}`); }
};

const ev = (code: string, repeat = false) =>
  ({ code, repeat, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} }) as unknown as KeyboardEvent;

const priv = (inp: InstanceType<typeof Input>) =>
  inp as unknown as {
    onKeyDown: (e: KeyboardEvent) => void;
    onKeyUp: (e: KeyboardEvent) => void;
    doubleTapSprint: boolean;
    sprintEdge: boolean;
    lastShiftAt: number;
  };

function tapShift(inp: InstanceType<typeof Input>) {
  const p = priv(inp);
  p.onKeyDown(ev("ShiftLeft"));
  p.onKeyUp(ev("ShiftLeft"));
}

// ---- 1. double-tap Shift engages tac-sprint + lock (baseline behavior) ----
{
  const inp = new Input();
  inp.active = true;
  tapShift(inp);
  check("first Shift tap locks sprint on", inp.sprintLocked === true);
  check("first tap does not fake a double-tap", inp.takeDoubleTapSprint() === false);
  check("first tap raises exactly one sprint edge", inp.takeSprintEdge() === true);
  tapShift(inp); // within 280 ms of the first tap
  check("second quick tap registers double-tap sprint", priv(inp).doubleTapSprint === true);
  check("double-tap keeps sprint locked", inp.sprintLocked === true);
}

// ---- 2. reset() clears latched double-tap / sprint edge / timestamp ----
{
  const inp = new Input();
  inp.active = true;
  tapShift(inp);
  tapShift(inp); // latched: doubleTapSprint=true, sprintEdge=true, lastShiftAt=now
  check("pre-reset state is latched (double-tap pending)", priv(inp).doubleTapSprint === true);
  inp.reset();
  check("reset clears doubleTapSprint (no tac-sprint leak)", inp.takeDoubleTapSprint() === false);
  check("reset clears sprintEdge (no stale edge leak)", inp.takeSprintEdge() === false);
  check("reset clears lastShiftAt", priv(inp).lastShiftAt === -1e9);
  check("reset clears sprintLocked", inp.sprintLocked === false);
}

// ---- 3. stale timestamp cannot fake a double-tap after reset ----
{
  const inp = new Input();
  inp.active = true;
  tapShift(inp); // lock on, timestamp = now
  inp.reset(); // quit-to-menu / blur — must forget the tap time
  tapShift(inp); // immediate tap in the "next match"
  check("post-reset tap is a plain lock toggle (locked on)", inp.sprintLocked === true);
  check("post-reset tap is NOT treated as double-tap", priv(inp).doubleTapSprint === false);
  check("post-reset tap still raises a fresh sprint edge", priv(inp).sprintEdge === true);
}

// ---- 4. disconnect elimination: invulnerable cleared before damage() ----
{
  const src = readFileSync("src/game/engine.ts", "utf8");
  const start = src.indexOf("private playerLeft(id: number)");
  check("playerLeft found in engine.ts", start >= 0);
  const body = src.slice(start, src.indexOf("private hostReceive", start));
  const iAir = body.indexOf("actor.air = GROUND");
  const iInv = body.indexOf("actor.invulnerable = false");
  const iDmg = body.indexOf('damage(actor, 1e6');
  check("playerLeft forces GROUND for in-plane actor", iAir >= 0);
  check("playerLeft clears invulnerable before the elimination damage", iInv >= 0 && iInv < iDmg, `inv@${iInv} dmg@${iDmg}`);
  check("invulnerable clear is paired with the air fix (same branch)", iInv > iAir && iAir >= 0);

  const actorSrc = readFileSync("src/game/actor.ts", "utf8");
  check("animate() re-derives invulnerable from air (clear is next-tick safe)",
    actorSrc.includes("this.invulnerable = this.air === PLANE"));
  const matchSrc = readFileSync("src/game/match.ts", "utf8");
  check("damage() gates on invulnerable (the swallowed-kill mechanism)",
    matchSrc.includes("target.invulnerable) return"));
}

console.log(fail.length ? `\nAUDIT-GLITCHES FAIL (${fail.length})` : "\nAUDIT-GLITCHES PASS");
if (fail.length) process.exit(1);
