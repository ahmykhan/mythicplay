import type { WeaponId } from "../game/config";

const WEAPON_PATHS: Record<WeaponId, string> = {
  rifle: "M1 9h9l3-2h8V4h9v3h8V6h4v2h14v2h7v2H51v2h-9l3 8h-6l-3-8h-6l-1 5h-5l-1-5h-7l-7 4H1z",
  smg: "M8 8h8V6h4v2h22v2h12v3H42v2h-6l-1 8h-6l1-8h-6l-3 6h-6l3-6h-4l-3-2-9 3V8l6-1z",
  shotgun: "M1 11l11-4h27v1h23v4H40v2h-7a6 6 0 1 1-11 1l-1-1h-3l-3 7h-6l3-7H1z",
  sniper: "M1 14l13-5h8V8h-2V3h3v2h12V3h3v5h-2v1h8v1h20v2H46v2H31l-2 3h-4v-3h-8L3 20z",
};

export function WeaponIcon({ id, className }: { id: WeaponId; className?: string }) {
  return (
    <svg viewBox="0 0 64 24" className={className} fill="currentColor" aria-hidden>
      <path d={WEAPON_PATHS[id]} />
    </svg>
  );
}

const ICONS = {
  bullet: "M12 1c2.8 2.3 4 5.2 4 8.5V16H8V9.500C8 6.2 9.2 3.3 12 1zM8 18h8v2H8zM7 21h10v2H7z",
  scope: "M11 1h2v3.100A8 8 0 0 1 19.900 11H23v2h-3.100A8 8 0 0 1 13 19.900V23h-2v-3.100A8 8 0 0 1 4.100 13H1v-2h3.100A8 8 0 0 1 11 4.100zm1 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm0 4.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3z",
  jump: "M12 2l8 8h-5v6H9v-6H4zM6 19h12v3H6z",
  crouch: "M13 3a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5zM8 9l5 .500 3 3 4 .500v2.500l-5-.500-2-1.500-1 3 4 2v4.500h-3V20l-5-2.500L4 22H1l4-7z",
  reload: "M12 4a8 8 0 0 1 6.900 4H15v3h8V3h-3v2.700A11 11 0 0 0 1.100 11h3A8 8 0 0 1 12 4zm7.900 9A8 8 0 0 1 5.100 16H9v-3H1v8h3v-2.700A11 11 0 0 0 22.900 13z",
  medkit: "M9 2h6a2 2 0 0 1 2 2v2h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4V4a2 2 0 0 1 2-2zm0 2v2h6V4zm1.500 6v2.500H8v3h2.500V18h3v-2.500H16v-3h-2.500V10z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  map: "M1 5l7-3 8 3 7-3v17l-7 3-8-3-7 3zm8-.600v13.200l6 2.200V6.600z",
  fullscreen: "M3 3h7v2H5v5H3zM14 3h7v7h-2V5h-5zM3 14h2v5h5v2H3zM19 14h2v7h-7v-2h5z",
  prone: "M19 9a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM1 15l7-1 3-2 5 1 1 3-6 .500-3 1.500-7 .500zM2 19h20v2H2z",
  grenade: "M10 2h6v3h-2v2.100A7.500 7.500 0 1 1 8 7.100V5h2zm6 1l4 2v5h-2V6.500L16 5z",
  car: "M5 5h14l3 6v8h-3v-2H5v2H2v-8zm1.500 2l-1.800 4h14.600l-1.800-4zM6 13a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zm12 0a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z",
  peekL: "M10 4L2 12l8 8v-5h4a5 5 0 0 1 5 5h3a8 8 0 0 0-8-8h-4z",
  peekR: "M14 4l8 8-8 8v-5h-4a5 5 0 0 0-5 5H2a8 8 0 0 1 8-8h4z",
  door: "M5 2h14v20H5zM7 4h10v16H7zM15 11.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  vest: "M7 2h3a2 2 0 0 0 4 0h3l1 6 3 2v12H3V10l3-2z",
};

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d={ICONS[name]} fillRule="evenodd" />
    </svg>
  );
}
