import { type Avatar, normalizeRoomCode } from "@gc/shared";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Sheet } from "./components/ui";
import { getNet, useNet } from "./lib/net";
import { type Profile, loadProfile, loadSeat, saveProfile } from "./lib/storage";
import { AvatarPanel } from "./screens/AvatarEditor";
import { Home } from "./screens/Home";
import { HowToPlay } from "./screens/HowToPlay";
import { Lobby } from "./screens/Lobby";
import { Results } from "./screens/Results";
import { Table } from "./screens/Table";

type Overlay = "help" | null;

/** Laptops and desktops get a wider table and a side chat panel. */
const WIDE_QUERY = "(min-width: 900px) and (min-height: 540px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(WIDE_QUERY);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => matchMedia(WIDE_QUERY).matches,
  );
}
type SheetKind = "menu" | null;

/** /r/K4P9XQ invite links prefill the room code. */
/**
 * The invite code in the address, unless it is just the room this browser already has a
 * seat in (a refresh while playing): then it is not an invitation, and leaving or a closed
 * room must lead to the main home screen rather than back to that room's invite page.
 */
function initialInviteCode(): string | null {
  const code = inviteCodeFromPath();
  return code && loadSeat()?.code === code ? null : code;
}

function inviteCodeFromPath(): string | null {
  const match = location.pathname.match(/^\/r\/([^/]+)/);
  return match ? normalizeRoomCode(decodeURIComponent(match[1]!)) : null;
}

function Menu({
  onChat,
  onHelp,
  onAvatar,
  inGame,
}: {
  onChat?: () => void;
  onHelp: () => void;
  onAvatar: () => void;
  /** A round is running and you are dealt in: leaving hands your seat to a bot. */
  inGame: boolean;
}) {
  const [confirmLeave, setConfirmLeave] = useState(false);
  return (
    <div className="menu">
      {onChat && (
        <button type="button" className="button button--secondary" onClick={onChat}>
          Room chat
        </button>
      )}
      <button type="button" className="button button--secondary" onClick={onHelp}>
        How to play
      </button>
      <button type="button" className="button button--secondary" onClick={onAvatar}>
        Edit avatar
      </button>
      {confirmLeave && (
        <p className="menu__confirm" role="alert">
          {inGame
            ? "Leave this game? A bot will take over your cards so the others can keep playing."
            : "Leave this room?"}
        </p>
      )}
      <button
        type="button"
        className="button button--danger"
        onClick={() => (confirmLeave ? void getNet().leave() : setConfirmLeave(true))}
      >
        {confirmLeave ? (inGame ? "Yes, leave game" : "Yes, leave room") : inGame ? "Leave game" : "Leave room"}
      </button>
      {confirmLeave && (
        <button type="button" className="button button--secondary" onClick={() => setConfirmLeave(false)}>
          Stay
        </button>
      )}
    </div>
  );
}

export function App() {
  const net = useNet();
  const [profile, setProfile] = useState<Profile>(loadProfile);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [inviteCode, setInviteCode] = useState(initialInviteCode);
  const [dismissedRound, setDismissedRound] = useState<number | null>(null);
  const view = net.view;
  const wide = useWide();
  // One chat for the whole room session: the history and whether it is expanded carry
  // over between the lobby, the table and the results screen, and across rounds.
  const [chatOpen, setChatOpen] = useState(false);
  const toggleChat = useCallback(() => setChatOpen((open) => !open), []);

  const updateProfile = useCallback((next: Profile) => {
    setProfile(next);
    saveProfile(next);
  }, []);

  // Keep the address bar on the room's invite link while in a room, and on / otherwise.
  // replaceState: going home never leaves the old invite route in the history.
  useEffect(() => {
    const path = view ? `/r/${view.code}` : inviteCode ? `/r/${inviteCode}` : "/";
    if (location.pathname !== path) history.replaceState(null, "", path);
  }, [view?.code, inviteCode, view]);

  // An invite is used up once you're in a room; leaving (or the room closing) goes
  // straight to the main home screen, with an empty code field, and closes room sheets.
  const inRoom = view !== null;
  const wasInRoom = useRef(inRoom);
  useEffect(() => {
    if (inRoom) setInviteCode(null);
    if (wasInRoom.current && !inRoom) {
      setSheet(null);
      setDismissedRound(null);
      setChatOpen(false);
    }
    wasInRoom.current = inRoom;
  }, [inRoom]);

  // ---- Avatar editor ------------------------------------------------------
  // Opens over whatever screen is showing, so the game keeps running underneath. The draft
  // is kept here: "Back to game" hides the editor without losing unsaved changes, and only
  // Save sends anything. The server applies it to this socket's own seat only.
  const mine = view?.members.find((m) => m.id === view.you);
  const currentAvatar = mine?.avatar ?? profile.avatar;
  const [avatarDraft, setAvatarDraft] = useState<Avatar | null>(null);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [avatarSaving, setAvatarSaving] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const currentRef = useRef(currentAvatar);
  currentRef.current = currentAvatar;
  const openAvatar = useCallback(() => {
    setAvatarDraft((draft) => draft ?? currentRef.current);
    setAvatarError(null);
    setAvatarOpen(true);
    setSheet(null);
  }, []);
  const cancelAvatar = useCallback(() => {
    setAvatarOpen(false);
    setAvatarDraft(null);
    setAvatarError(null);
  }, []);
  const minimizeAvatar = useCallback(() => setAvatarOpen(false), []);
  const saveAvatar = async () => {
    if (!avatarDraft || avatarSaving) return;
    const avatar = avatarDraft;
    if (view) {
      setAvatarSaving(true);
      const reply = await getNet().profile({ avatar });
      setAvatarSaving(false);
      if (!reply.ok) {
        setAvatarError("Couldn't save your avatar. Check your connection and try again.");
        return;
      }
    }
    // Saved on this device too, so the next room and future games start with it.
    updateProfile({ ...profile, avatar });
    cancelAvatar();
  };
  // Laptops: while the side panel is open the screen moves right by its width, so the
  // panel never covers the table, piles, hand, controls or chat (the table re-lays itself out).
  const sidePanel = wide && avatarOpen && avatarDraft !== null;
  useEffect(() => {
    document.documentElement.classList.toggle("avatar-side-open", sidePanel);
    return () => document.documentElement.classList.remove("avatar-side-open");
  }, [sidePanel]);

  const avatarPanel = avatarOpen && avatarDraft && (
    <AvatarPanel
      name={mine?.name ?? profile.name}
      avatar={avatarDraft}
      onChange={setAvatarDraft}
      onSave={() => void saveAvatar()}
      onCancel={cancelAvatar}
      onMinimize={minimizeAvatar}
      wide={wide}
      saving={avatarSaving}
      error={avatarError}
    />
  );

  if (net.resuming && !view) {
    return <div className="screen splash" aria-busy="true" />;
  }

  if (overlay === "help") return <HowToPlay onClose={() => setOverlay(null)} />;

  if (!view) {
    return (
      <>
        <Home
          profile={profile}
          onProfile={updateProfile}
          inviteCode={inviteCode}
          onHome={() => setInviteCode(null)}
          onHelp={() => setOverlay("help")}
          onAvatar={openAvatar}
        />
        {avatarPanel}
        {net.status === "offline" && <div className="offline">Reconnecting…</div>}
      </>
    );
  }

  const game = view.session.game;
  const roundOver = game?.winnerId != null;
  const showTable = game !== null && !(roundOver && dismissedRound === view.session.round);
  const showResults = showTable && roundOver;
  // Your turn came up while the editor is open: say so, with a way straight back to the game.
  const turnWhileEditing = avatarOpen && showTable && !roundOver && game?.turnPlayerId === view.you;

  return (
    <>
      {showTable ? (
        <Table
          view={view}
          bubbles={net.bubbles}
          clockOffset={net.clockOffset}
          chat={net.chat}
          chatOpen={chatOpen}
          onToggleChat={toggleChat}
          onMenu={() => setSheet("menu")}
          onEditAvatar={openAvatar}
          dimmed={showResults}
          wide={wide}
        />
      ) : (
        <Lobby
          view={view}
          onEditAvatar={openAvatar}
          onHelp={() => setOverlay("help")}
          chat={net.chat}
          bubbles={net.bubbles}
          chatOpen={chatOpen}
          onToggleChat={toggleChat}
          wide={wide}
        />
      )}

      {showResults && (
        <Results
          view={view}
          onBackToLobby={() => setDismissedRound(view.session.round)}
          onHome={() => void getNet().leave()}
          chat={net.chat}
          bubbles={net.bubbles}
          chatOpen={chatOpen}
          onToggleChat={toggleChat}
          onEditAvatar={openAvatar}
          wide={wide}
        />
      )}

      {sheet === "menu" && (
        <Sheet title="Menu" subtitle={`Room ${view.code}`} onClose={() => setSheet(null)} className="sheet--compact">
          <Menu
            onChat={() => {
              setSheet(null);
              setChatOpen(true);
            }}
            onHelp={() => {
              setSheet(null);
              setOverlay("help");
            }}
            onAvatar={openAvatar}
            inGame={Boolean(game && game.winnerId === null && game.seats.some((s) => s.id === view.you))}
          />
        </Sheet>
      )}
      {avatarPanel}
      {turnWhileEditing && (
        <div className="turn-toast" role="alert">
          <span className="turn-toast__text">It's your turn</span>
          <button type="button" className="button button--primary turn-toast__button" onClick={minimizeAvatar}>
            Back to Game
          </button>
        </div>
      )}
      {net.status === "offline" && <div className="offline">Reconnecting…</div>}
    </>
  );
}
