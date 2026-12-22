import { useEffect, useRef, useState } from "react";

/**
 * Full-screen intro cinematic shown once per session at launch.
 *
 * Plays `public/intro.mp4` (replace that file with your own video — MP4/WebM,
 * same name — and it will be used instead). Starts muted so browsers allow
 * autoplay; click anywhere (or SKIP / Esc / Space / Enter) to jump straight
 * to the menu, and the speaker button unmutes. If the file is missing or
 * fails to load, the overlay removes itself so the game never gets stuck.
 */
export default function IntroVideo({ onDone }: { onDone: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const doneRef = useRef(false);
  const [muted, setMuted] = useState(true);

  const finish = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  };

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.muted = true;
      video.play().catch(() => finish());
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape" || e.code === "Space" || e.code === "Enter") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    const next = !muted;
    video.muted = next;
    setMuted(next);
  };

  return (
    <div
      className="absolute inset-0 z-50 cursor-pointer bg-black"
      onClick={finish}
      role="button"
      aria-label="Skip intro"
      title="Click to skip"
    >
      <video
        ref={videoRef}
        className="h-full w-full object-cover"
        src="/intro.mp4"
        autoPlay
        muted
        playsInline
        preload="auto"
        onEnded={finish}
        onError={finish}
      />
      <div className="absolute bottom-5 right-5 flex items-center gap-2">
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? "Unmute intro" : "Mute intro"}
          className="pointer-events-auto rounded-sm border border-white/40 bg-black/60 px-3 py-1.5 text-xs font-bold tracking-wider text-white/90 backdrop-blur-sm transition hover:bg-black/85"
        >
          {muted ? "SOUND OFF" : "SOUND ON"}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            finish();
          }}
          className="pointer-events-auto rounded-sm border border-white/40 bg-black/60 px-3 py-1.5 text-xs font-bold tracking-wider text-white/90 backdrop-blur-sm transition hover:bg-pubg hover:text-neutral-900"
        >
          SKIP INTRO ▸▸
        </button>
      </div>
    </div>
  );
}
