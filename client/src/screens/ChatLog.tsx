import type { ChatMessage, RoomView } from "@gc/shared";
import { useEffect, useRef } from "react";
import { Avatar } from "../components/Avatar";

export function ChatLog({ view, chat }: { view: RoomView; chat: ChatMessage[] }) {
  const listRef = useRef<HTMLOListElement>(null);
  const members = new Map(view.members.map((m) => [m.id, m]));

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [chat.length]);

  return (
    <ol className="chat-list" ref={listRef} aria-live="polite">
      {chat.length === 0 && <li className="muted chat-list__empty">No messages yet.</li>}
      {chat.map((message) => {
        const member = members.get(message.playerId);
        const mine = message.playerId === view.you;
        return (
          <li key={message.id} className="chat-message">
            {member ? <Avatar avatar={member.avatar} size={40} /> : <span className="chat-message__dot" />}
            <div>
              <p className="chat-message__name">
                {message.name}
                {mine && " (you)"}
              </p>
              <p className={`chat-message__text ${mine ? "chat-message__text--mine" : ""}`}>{message.text}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
