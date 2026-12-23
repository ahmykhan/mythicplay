import type { WeaponId } from "../game/config";

const WEAPON_PATHS: Record<WeaponId, string> = {
  rifle: "M1 9h9l3-2h8V4h9v3h8V6h4v2h14v2h7v2H51v2h-9l3 8h-6l-3-8h-6l-1 5h-5l-1-5h-7l-7 4H1z",
  smg: "M8 8h8V6h4v2h22v2h12v3H42v2h-6l-1 8h-6l1-8h-6l-3 6h-6l3-6h-4l-3-2-9 3V8l6-1z",
  shotgun: "M1 11l11-4h27v1h23v4H40v2h-7a6 6 0 1 1-11 1l-1-1h-3l-3 7h-6l3-7H1z",
  sniper: "M1 14l13-5h8V8h-2V3h3v2h12V3h3v5h-2v1h8v1h20v2H46v2H31l-2 3h-4v-3h-8L3 20z",
  ak762: "M1 8h10l4-3h7l1 4h6v2h29v2H44l-4 7h-7l2-7h-9v5h-6v-5H9l-1 6H2l1-6-2-3z",
  st77: "M1 9h14V6h16v2h12v2h16v3h3v3H52v3h-8l-2-3h-5l-1 5h-6l1-5h-9l-2 4h-6l2-4H4L1 12z",
  mcx13: "M2 10h8l3-3h9V5h10v2h9v2h15v2H42v3h-7l-1 5h-6l1-5H16l-1 4h-6l1-4H3l-2-2z",
  vx45: "M10 7h9V5h12v3h14v2h8v3H43v2h-6l2 7h-7l-2-7h-5l-1 6h-6l2-7H8L6 9z",
  pp41: "M1 10h12l5-3h6v2h10v2h24v3H45v2h-7a7 7 0 1 1-14 0v-1h-6l-2 5h-6l2-5H3L1 12z",
  mp46: "M6 8h10V6h12l2 2h12v2h10v3H40v2h-7l1 6H27l-1-6H12l-2 3H4l2-4H6V8z",
  mk14: "M1 11l12-4h9V6h12V3h6v4h10v2h12v2H49v3H31l-2 4h-6l2-4H14l-1 5H7l1-5H1z",
  hdr50: "M1 13l10-4h7V7H16V2h8v4h15V2h4v5h-1v2h20v3H48v2H34l-3 5h-6l2-5H14l-2 4H5l2-4H1z",
  m870: "M1 12l10-3h16v1h30v4H38v5a6 6 0 1 1-12 0v-5h-9l-3 6h-6l3-6H1z",
  pk249: "M1 8h13l3-3h8v2h33v3H44v3h-9l-2 6h-7l2-6H17l-1 5h-5l1-5H2L1 8zm6 13h18v2H7z",
  p9x: "M6 6h11l6 1v3h24v2H38l1 4h-6l-2-4H20l-1 8h-7l2-8H7L6 6z",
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
  knife: "M12 1c1.8 2.6 2.6 5.4 2.4 8.2l-.2 2.8H9.8L9.6 9.2C9.4 6.4 10.2 3.6 12 1zM8 14h8v2H8zM9.5 17h5v3.5a1.5 1.5 0 0 1-1.5 1.5h-2A1.5 1.5 0 0 1 9.5 20.5z",
  car: "M5 5h14l3 6v8h-3v-2H5v2H2v-8zm1.500 2l-1.800 4h14.600l-1.800-4zM6 13a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zm12 0a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z",
  cart: "M3 2h2.2l2.3 11.2A2 2 0 0 0 9.5 15h8.9a2 2 0 0 0 2-1.6L22 6H6.2L5.4 2.6A1 1 0 0 0 4.4 2H3v2zm2 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm14 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  peekL: "M10 4L2 12l8 8v-5h4a5 5 0 0 1 5 5h3a8 8 0 0 0-8-8h-4z",
  peekR: "M14 4l8 8-8 8v-5h-4a5 5 0 0 0-5 5H2a8 8 0 0 1 8-8h4z",
  door: "M5 2h14v20H5zM7 4h10v16H7zM15 11.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  vest: "M7 2h3a2 2 0 0 0 4 0h3l1 6 3 2v12H3V10l3-2z",
  mic: "M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.91-3c-.49 0-.9.36-.98.85C16.52 14.2 14.47 16 12 16s-4.52-1.8-4.93-4.15c-.08-.49-.49-.85-.98-.85-.55 0-1 .45-1 1 0 3.04 2.14 5.63 5 6.41V22h4v-3.59c2.86-.78 5-3.37 5-6.41 0-.55-.45-1-.99-1z",
  speaker: "M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z",
  speakerOff: "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z",
};

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d={ICONS[name]} fillRule="evenodd" />
    </svg>
  );
}
