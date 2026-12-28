# Detailed model swaps — drop-in GLB files

The game can replace its procedural placeholder bodies with ready-made,
textured GLB models. **This folder is empty by default:** each slot that has
no file here simply keeps its original placeholder, so the game looks and
plays exactly as before. Drop a file in (exact name below), and that object
swaps to the detailed model — same position, same forward direction, same
colliders, movement and behaviour; only the visible mesh changes. Original
model textures/proportions are kept (uniform scaling only, to the
placeholder's real-world size).

Toggle in **Settings → Detailed 3D models** (default ON). OFF restores the
original procedural look everywhere. Files load lazily, only when the toggle
is on, and only once per session.

## Files to drop in (approved picks)

| File                  | Slot (file name)      | Source | License |
|-----------------------|-----------------------|--------|---------|
| Green Utility ATV     | `atv.glb`             | https://mint.gg/free-3d-models/green-utility-atv | CC0 1.0 |
| Cargo Transport Plane | `plane.glb`           | https://mint.gg/free-3d-models/cargo-transport-plane | CC0 1.0 |
| Blue Freight Locomotive | `locomotive.glb`    | https://mint.gg/free-3d-models/blue-freight-diesel-locomotive | CC0 1.0 |

| Pine Tree             | `pine.glb`            | https://mint.gg/free-3d-models/pine-tree | CC0 1.0 |
| Basalt Column Rock    | `rock.glb`            | https://mint.gg/free-3d-models/basalt-column-rock | CC0 1.0 |

All five slots are populated. (A higher-fidelity plane alternative exists —
Sketchfab "FAB 2471 C-130 Hercules-Free" by KOG_THORNS, CC BY 4.0 — same
slot/fit if a Sketchfab login is available later.)

Per-slot notes:

- **`atv.glb`** — use Mint's **drivable** variant (separate steer pivots +
  wheel nodes): the game wires them to the placeholder's spin/steer/flat-tire
  rig, so wheels roll, front wheels turn, and burst tires squash visually.
  (The static single-mesh variant also works, with fixed wheels.) Scaled to
  the placeholder's 2.3 m length; model's nose is +Z as authored (yaw 0).
- **`plane.glb`** — replaces only the drop plane's exterior; the enterable
  cargo-bay interior, ramp and jump sequence are untouched. Scaled to the
  placeholder's 22.6 m length (a real C-130 is larger; the flight path and
  bay alignment are preserved instead). Spinning prop overlays (discs +
  crossed blades at the measured hub positions) turn over the static
  modelled props. The exit pull-out camera may briefly clip the tail cone.
  Nose is
  +Z as authored (tail fin at −Z), so yaw 0. The model's bbox center is
  skewed by its tall tail fin, so the fit uses `yOffset: 2.02` to put the
  *fuselage* centerline on the bay axis (measured from the mesh:
  fuselage center −0.16 raw vs bbox center −0.003, ×12.86 scale). The bay
  also scales to 0.82 inside the slimmer GLB rear fuselage (crew keep
  full size via counter-scale), and the skin gets a polygon-offset bias
  so the bay cannot z-fight through.
- **`locomotive.glb`** — solid exterior shell over the existing loco (whose
  cab interior, levers, colliders and exhaust/headlight beam stay). The
  model is authored taller than the placeholder, so the height cap
  (4.05 m = placeholder horn line) binds: ~10.4 m long, 2.8 m wide.
  Nose (low tapered hood end) is +Z as authored, so yaw 0 — if it runs
  cab-first in game, set yaw: Math.PI in train.ts.
- **`pine.glb` / `rock.glb`** — a handful of showcase accents near the
  Sector 04 crossroads (−14, −30), scaled to match the existing vegetation
  size band. They have **no colliders** (walk-through) in this first slice.
- The drivable SUV, soldiers and buildings are deliberately **not** swapped
  yet (later phase — needs part-separated/rigged models).

## Format requirements

- **`.glb`** (binary glTF) with embedded textures, as downloaded.
- Uncompressed or meshopt-compressed only — **Draco-compressed files are not
  supported** (the decoder would bloat the single-file build); a Draco file
  just falls back to the placeholder. Mint downloads are uncompressed.
- Static pose is fine. For the ATV note the single-mesh caveat above.

## Orientation (if a model faces the wrong way)

Each slot has a `yaw` in its fit options — `vehicles.ts` (ATV), `engine.ts`
(plane), `train.ts` (locomotive), `world.ts` (accents). Placeholder forward
is **+Z**. If the nose points backward/sideways, add `Math.PI` (or
`±Math.PI / 2`) to that slot's `yaw`. Ground contact and centering are
automatic (bounding-box fit); the plane additionally uses `centerY` +
`zOffset: -0.8` to align with the cargo bay.

## Credits

- ATV (drivable variant), plane, locomotive, pine, rock: Mint (mint.gg),
  CC0 1.0 — no attribution required, credited here anyway.
- Soldier: Grab3D (grab3d.com), CC0 1.0 — no attribution required. Its
  LICENSE.txt discloses AI-assisted origin (Meshy-generated base mesh,
  cleaned up in Blender); this counts as AI-assisted content where a
  platform asks.
