import { type ChatMessage, MAX_PLAYERS, type MemberView, type RoomView, TURN_TIMER_CHOICES } from "@gc/shared";
import { useState } from "react";
import { Avatar } from "../components/Avatar";
import { RoomChat, RowBubble, useSideChat } from "../components/RoomChat";
import { Header, Segmented } from "../components/ui";
import { type Bubble, errorMessage, getNet } from "../lib/net";

function inviteLink(code: string): string {
  return `${location.origin}/r/${code}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older Safari or an insecure origin: fall back to a temporary textarea.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

function badgeFor(member: MemberView): { text: string; tone: "host" | "ready" | "muted" } | null {
  if (member.isHost) return { text: "Host", tone: "host" };
  if (member.isBot) return { text: member.difficulty === "hard" ? "Hard" : "Easy", tone: "ready" };
  if (!member.connected) return { text: "Away", tone: "muted" };
  if (member.waiting) return { text: "Next round", tone: "muted" };
  if (member.ready) return { text: "Ready", tone: "ready" };
  return null;
}

export function Lobby({
  view,
  onEditAvatar,
  onHelp,
  chat,
  bubbles,
  chatOpen,
  onToggleChat,
  wide,
}: {
  view: RoomView;
  onEditAvatar: () => void;
  onHelp: () => void;
  chat: ChatMessage[];
  bubbles: Bubble[];
  chatOpen: boolean;
  onToggleChat: () => void;
  wide: boolean;
}) {
  const net = getNet();
  const me = view.members.find((m) => m.id === view.you);
  const isHost = view.hostId === view.you;
  const { settings } = view.session;
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const run = async (request: Promise<{ ok: boolean; error?: string }>) => {
    const reply = await request;
    setError(reply.ok ? null : errorMessage(reply.error ?? ""));
    return reply.ok;
  };

  const copy = async () => {
    const link = inviteLink(view.code);
    // On phones, the share sheet is the natural way to send a link to friends.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: "SpiteDeck", text: `Join my SpiteDeck room: ${view.code}`, url: link });
        return;
      } catch {
        // Cancelled: fall through to copying.
      }
    }
    if (await copyText(link)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const start = async () => {
    setStarting(true);
    await run(net.start());
    setStarting(false);
  };

  // Leaving returns you to the home screen (net.leave forgets the saved seat).
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    setLeaving(true);
    await net.leave();
  };

  const players = view.members.length;
  // On phones the expanded history opens above the input: leave room so Start and Leave
  // can still be scrolled into view above it.
  const side = useSideChat(wide, 480);
  const chatAbove = chatOpen && side === null;
  return (
    <div className={`screen lobby lobby--chat ${chatAbove ? "lobby--chat-open" : ""}`}>
      <Header icon="help" onIcon={onHelp} />
      <h1 className="title">Room lobby</h1>
      <p className="muted subtitle">Share the link and invite your friends.</p>

      <section className="code-card">
        <div>
          <p className="code-card__label">ROOM CODE</p>
          <p className="code-card__code" aria-label={`Room code ${view.code.split("").join(" ")}`}>
            {view.code}
          </p>
        </div>
        <button type="button" className="button button--primary code-card__button" onClick={copy}>
          {copied ? "Copied" : "Copy link"}
        </button>
      </section>

      <div className="section-head">
        <h2 className="section-title">Players</h2>
        <span className="muted count">
          {players} / {MAX_PLAYERS}
        </span>
      </div>

      <ul className="player-list">
        {view.members.map((member) => {
          const badge = badgeFor(member);
          const mine = member.id === view.you;
          return (
            <li key={member.id} className="player-row">
              {mine ? (
                <button type="button" className="player-row__avatar-button" onClick={onEditAvatar} aria-label="Edit avatar">
                  <Avatar avatar={member.avatar} size={56} />
                </button>
              ) : (
                <Avatar avatar={member.avatar} size={56} />
              )}
              <div className="player-row__text">
                <span className="player-row__name">
                  {member.name}
                  {mine && " (you)"}
                </span>
                {mine ? (
                  <button type="button" className="link-button" onClick={onEditAvatar}>
                    Edit avatar
                  </button>
                ) : (
                  <span className="player-row__role">{member.isBot ? "Bot" : "Player"}</span>
                )}
                <RowBubble bubble={bubbles.find((b) => b.playerId === member.id)} />
              </div>
              {badge && <span className={`badge badge--${badge.tone}`}>{badge.text}</span>}
              {isHost && member.isBot && (
                <button
                  type="button"
                  className="remove-button"
                  aria-label={`Remove ${member.name}`}
                  onClick={() => run(net.removeBot(member.id))}
                >
                  ×
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {isHost && players < MAX_PLAYERS && (
        <button type="button" className="button button--outline" onClick={() => run(net.addBot())}>
          + Add a bot
        </button>
      )}

      <h2 className="section-title section-title--spaced">{isHost ? "Host settings" : "Room settings"}</h2>
      <p className="field-label field-label--plain">Turn timer</p>
      <Segmented
        label="Turn timer"
        options={TURN_TIMER_CHOICES.map((t) => ({ value: t, label: t === 0 ? "Off" : `${t}s` }))}
        value={settings.turnTimer}
        disabled={!isHost}
        onChange={(turnTimer) => run(net.settings({ turnTimer }))}
      />
      <p className="field-label field-label--plain">Bot difficulty</p>
      <Segmented
        label="Bot difficulty"
        options={[
          { value: "easy", label: "Easy" },
          { value: "hard", label: "Hard" },
        ]}
        value={settings.botDifficulty}
        disabled={!isHost}
        onChange={(botDifficulty) => run(net.settings({ botDifficulty }))}
      />

      {error && <p className="field-error">{error}</p>}

      <div className="lobby__footer">
        {isHost ? (
          <button type="button" className="button button--primary button--tall" disabled={starting} onClick={start}>
            {view.session.round > 0 ? "Start next round" : "Start game"}
          </button>
        ) : (
          <button
            type="button"
            className={`button button--tall ${me?.ready ? "button--secondary" : "button--primary"}`}
            onClick={() => run(net.ready(!me?.ready))}
          >
            {me?.ready ? "Not ready" : "I'm ready"}
          </button>
        )}
        <button type="button" className="button button--danger button--tall lobby__leave" disabled={leaving} onClick={leave}>
          Leave lobby
        </button>
        <p className="footnote">Late arrivals can join the next round.</p>
      </div>
      <RoomChat view={view} chat={chat} open={chatOpen} onToggle={onToggleChat} wide={wide} column={480} />
    </div>
  );
}
