import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Hud from "./components/Hud";
import { AuthScreen, InvitePrompt, LobbyScreen, MainMenu, PauseMenu, ResultsScreen, Toast } from "./components/Screens";
import TouchControls from "./components/TouchControls";
import { Game } from "./game/engine";
import IntroVideo from "./components/IntroVideo";

function GameUI({ game }: { game: Game }) {
  const hud = useSyncExternalStore(game.store.subscribe, game.store.get);
  const playing = hud.phase === "playing";

  return (
    <>
      {/* touch layer sits under the HUD so weapon cards and the minimap stay tappable */}
      {playing && hud.touch && !hud.menuOpen && <TouchControls game={game} hud={hud} />}
      {(playing || hud.phase === "paused") && <Hud game={game} hud={hud} />}
      {hud.phase === "auth" && <AuthScreen game={game} hud={hud} />}
      {hud.phase === "menu" && <MainMenu game={game} hud={hud} />}
      {hud.phase === "lobby" && <LobbyScreen game={game} hud={hud} />}
      {hud.phase === "loading" && <LoadingScreen hud={hud} />}
      {(hud.phase === "paused" || hud.menuOpen) && <PauseMenu game={game} hud={hud} />}
      {hud.phase === "results" && hud.results && <ResultsScreen game={game} hud={hud} results={hud.results} />}
      {!playing && hud.toast && <Toast key={hud.toast.id} toast={hud.toast} />}
      <InvitePrompt game={game} hud={hud} />
    </>
  );
}

/** Full-screen overlay while the map build is time-sliced in the background. */
function LoadingScreen({ hud }: { hud: ReturnType<Game["store"]["get"]> }) {
  const pct = Math.min(100, Math.max(0, Math.round(hud.loadingFrac * 100)));
  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[#0d1117]/92 p-6 text-center">
      <div className="font-display text-5xl font-bold">
        MYTHIC <span className="text-pubg">PLAY</span>
      </div>
      <div className="text-sm font-bold tracking-[0.3em] text-white/70">{hud.loadingLabel || "DEPLOYING…"}</div>
      <div className="h-2.5 w-full max-w-md overflow-hidden rounded bg-white/10">
        <div className="h-full bg-amber-400 transition-[width] duration-150" style={{ width: `${pct}%` }} />
      </div>
      <div className="text-xs font-bold tracking-[0.25em] text-white/40">{pct}%</div>
    </div>
  );
}

export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [failed, setFailed] = useState(false);
  // intro cinematic plays once per browser session, before the menu
  const [showIntro, setShowIntro] = useState(() => {
    try {
      return sessionStorage.getItem("mythicplay.introSeen") !== "1";
    } catch {
      return true;
    }
  });
  const finishIntro = () => {
    try {
      sessionStorage.setItem("mythicplay.introSeen", "1");
    } catch {
      /* private mode: just close it for this mount */
    }
    setShowIntro(false);
  };

  useEffect(() => {
    let instance: Game | null = null;
    // give the loading screen a frame to paint before building the island
    const timer = window.setTimeout(() => {
      try {
        instance = new Game(mount.current!);
        setGame(instance);
      } catch (error) {
        console.error(error);
        setFailed(true);
      }
    }, 60);
    return () => {
      window.clearTimeout(timer);
      instance?.dispose();
      setGame(null);
    };
  }, []);

  return (
    <main className="fixed inset-0 select-none overflow-hidden bg-[#0d1117] font-hud text-white">
      <div ref={mount} className="absolute inset-0" />
      {showIntro && <IntroVideo onDone={finishIntro} />}
      {game ? (
        <GameUI game={game} />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="font-display text-6xl font-bold">
            MYTHIC <span className="text-pubg">PLAY</span>
          </div>
          <div className={failed ? "text-sm text-[#ff8a70]" : "animate-pulse text-sm font-bold tracking-[0.3em] text-white/60"}>
            {failed ? "This game needs WebGL. Please enable it or try another browser." : "BUILDING THE ISLAND…"}
          </div>
        </div>
      )}
    </main>
  );
}
