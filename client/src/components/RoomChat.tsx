import type { ChatMessage, RoomView } from "@gc/shared";
import { type CSSProperties, type FormEvent, useState, useSyncExternalStore } from "react";
import { sideChatWidth } from "../lib/chatLayout";
import { type Bubble, getNet } from "../lib/net";
import { ChatLog } from "../screens/ChatLog";
import { ChatIcon, SendIcon } from "./ui";

/**
 * Room chat, shared by the lobby, the table and the results screen. One history for the
 * whole room session: it lives in the network state, never in a screen, so it carries on
 * between screens and rounds. The history is collapsed by default.
 */

export function ChatHistoryHead({ onClose }: { onClose: () => void }) {
  return (
    <header className="chat-history__head">
      <span>Room chat</span>
      <button type="button" className="card-help__close" onClick={onClose} aria-label="Collapse chat history">
        ×
      </button>
    </header>
  );
}

export function ChatHistory({
  view,
  chat,
  onClose,
  className = "",
  style,
}: {
  view: RoomView;
  chat: ChatMessage[];
  onClose: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <section className={`chat-history ${className}`} aria-label="Room chat history" style={style}>
      <ChatHistoryHead onClose={onClose} />
      <ChatLog view={view} chat={chat} />
    </section>
  );
}

/** The compact message input, with the button that expands or collapses the history. */
export function ChatBar({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  const [text, setText] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    setText("");
    const reply = await getNet().sendChat(message);
    if (!reply.ok) setText(message);
  };
  return (
    <form className="chat-bar" onSubmit={submit}>
      <button
        type="button"
        className={`chat-bar__open ${open ? "chat-bar__open--on" : ""}`}
        onClick={onToggle}
        aria-expanded={open}
        aria-label={open ? "Collapse chat history" : "Expand chat history"}
      >
        <ChatIcon />
        {count > 0 && <span className="chat-bar__count">{count > 99 ? "99+" : count}</span>}
      </button>
      <input
        className="chat-bar__input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Chat..."
        maxLength={200}
        enterKeyHint="send"
        aria-label="Chat message"
      />
      <button type="submit" className={`chat-bar__send ${text.trim() ? "chat-bar__send--on" : ""}`} aria-label="Send">
        <SendIcon />
      </button>
    </form>
  );
}

function useViewportWidth(): number {
  return useSyncExternalStore(
    (notify) => {
      addEventListener("resize", notify);
      return () => removeEventListener("resize", notify);
    },
    () => innerWidth,
  );
}

/**
 * Chat docked at the bottom of a screen with a centred column (lobby, results). On laptops,
 * the expanded history uses the empty space left of the column; on phones it opens as a
 * compact panel just above the input. Screens leave room for the dock, so it never covers
 * their controls.
 */
/** Whether the expanded history goes left of the column (laptops), and how wide. */
export function useSideChat(wide: boolean, column: number): number | null {
  const viewport = useViewportWidth();
  return wide ? sideChatWidth(viewport, column) : null;
}

export function RoomChat({
  view,
  chat,
  open,
  onToggle,
  wide,
  column,
  className = "",
}: {
  view: RoomView;
  chat: ChatMessage[];
  open: boolean;
  onToggle: () => void;
  wide: boolean;
  /** Width of the screen's centred column, in px. */
  column: number;
  className?: string;
}) {
  const side = useSideChat(wide, column);
  return (
    <>
      {open && side !== null && (
        <ChatHistory view={view} chat={chat} onClose={onToggle} className="chat-history--fixed-side" style={{ width: side }} />
      )}
      <div className={`room-chat ${className}`} style={{ "--chat-column": `${column}px` } as CSSProperties}>
        <div className="chat-dock">
          {open && side === null && <ChatHistory view={view} chat={chat} onClose={onToggle} className="chat-history--room" />}
          <ChatBar count={chat.length} open={open} onToggle={onToggle} />
        </div>
      </div>
    </>
  );
}

/**
 * A speech bubble beside a player's avatar in a list row (lobby, results). It sits over that
 * player's own name only, never another row or a control, and the message stays in the history.
 */
export function RowBubble({ bubble }: { bubble: Bubble | undefined }) {
  if (!bubble) return null;
  return (
    <span key={bubble.id} className="row-bubble" title={bubble.text}>
      <span className="row-bubble__text">{bubble.text}</span>
    </span>
  );
}
