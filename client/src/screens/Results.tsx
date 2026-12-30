import type { ChatMessage, RoomView } from "@gc/shared";
import { useState } from "react";
import { Avatar } from "../components/Avatar";
import { EditableAvatar } from "../components/EditableAvatar";
import { RoomChat, RowBubble, useSideChat } from "../components/RoomChat";
import { TrophyIcon } from "../components/ui";
import { type Bubble, errorMessage, getNet } from "../lib/net";

export function Results({
  view,
  onBackToLobby,
  onHome,
  chat,
  bubbles,
  chatOpen,
  onToggleChat,
  wide,
  onEditAvatar,
}: {
  view: RoomView;
  onBackToLobby: () => void;
  /** Leave the room for the main home screen (the round is over, so no bot is needed). */
  onHome: () => void;
  chat: ChatMessage[];
  bubbles: Bubble[];
  chatOpen: boolean;
  onToggleChat: () => void;
  wide: boolean;
  /** Opens the avatar editor from your own row. */
  onEditAvatar?: () => void;
}) {
  const net = getNet();
  const winnerId = view.session.game?.winnerId ?? null;
  const winner = view.members.find((m) => m.id === winnerId);
  const isHost = view.hostId === view.you;
  const me = view.members.find((m) => m.id === view.you);
  const [error, setError] = useState<string | null>(null);

  // Session wins, most first; ties keep seat order. Late arrivals aren't ranked yet.
  const standings = view.members
    .filter((m) => !m.waiting)
    .map((m, i) => ({ m, i }))
    .sort((a, b) => b.m.wins - a.m.wins || a.i - b.i)
    .map(({ m }) => m);

  const playAgain = async () => {
    const reply = isHost ? await net.start() : await net.ready(!me?.ready);
    setError(reply.ok ? null : errorMessage(reply.error));
  };

  // On phones the expanded history opens above the input: the leaderboard shrinks and
  // scrolls above it instead of being covered.
  const side = useSideChat(wide, 420);
  return (
    <div className={`results-backdrop ${chatOpen && side === null ? "results-backdrop--chat-open" : ""}`}>
      <section className="results" role="dialog" aria-modal="true" aria-labelledby="results-title">
        <div className="results__trophy" aria-hidden="true">
          <TrophyIcon size={64} />
        </div>
        <h2 id="results-title" className="results__title">
          {winnerId === view.you ? "You win!" : `${winner?.name ?? "Someone"} wins!`}
        </h2>
        <p className="muted results__subtitle">Round {view.session.round} complete</p>

        <div className="results__head">
          <h3 className="section-title">Session wins</h3>
          <span className="results__wins-label">WINS</span>
        </div>
        <ul className="results__list">
          {standings.map((m) => (
            <li key={m.id} className={`results__row ${m.id === winnerId ? "results__row--winner" : ""}`}>
              {m.id === view.you && onEditAvatar ? (
                <EditableAvatar avatar={m.avatar} size={52} onEdit={onEditAvatar} className="results__avatar-edit" />
              ) : (
                <Avatar avatar={m.avatar} size={52} />
              )}
              <span className="results__name">
                {m.name}
                {m.id === view.you && " (you)"}
                {m.id === winnerId && <small>Round winner</small>}
                <RowBubble bubble={bubbles.find((b) => b.playerId === m.id)} />
              </span>
              <span className="results__score">
                <TrophyIcon size={20} />
                {m.wins}
              </span>
            </li>
          ))}
        </ul>

        {error && <p className="field-error">{error}</p>}
        <button type="button" className="button button--primary button--tall" onClick={playAgain}>
          {isHost ? "Play again" : me?.ready ? "Ready ✓" : "Play again"}
        </button>
        <button type="button" className="button button--outline" onClick={onBackToLobby}>
          Back to lobby
        </button>
        <button type="button" className="button button--ghost results__home" onClick={onHome}>
          Return home
        </button>
      </section>
      <RoomChat view={view} chat={chat} open={chatOpen} onToggle={onToggleChat} wide={wide} column={420} className="room-chat--results" />
    </div>
  );
}
