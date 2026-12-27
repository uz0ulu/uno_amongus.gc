import { COLORS, type Color, type MemberView, type SeatView } from "@gc/shared";
import { CARD_COLORS, COLOR_LABELS } from "../lib/palette";
import { Avatar } from "./Avatar";
import { Sheet } from "./ui";

export function ColorPicker({ onPick, onClose }: { onPick: (color: Color) => void; onClose: () => void }) {
  return (
    <Sheet title="Choose a color" onClose={onClose} className="sheet--compact">
      <div className="color-grid">
        {COLORS.map((color) => (
          <button
            key={color}
            type="button"
            className="color-swatch"
            style={{ background: CARD_COLORS[color] }}
            aria-label={COLOR_LABELS[color]}
            onClick={() => onPick(color)}
          />
        ))}
      </div>
    </Sheet>
  );
}

export function TargetPicker({
  seats,
  members,
  you,
  onPick,
  onClose,
}: {
  seats: SeatView[];
  members: Map<string, MemberView>;
  you: string;
  onPick: (playerId: string) => void;
  onClose: () => void;
}) {
  const targets = seats.filter((s) => s.id !== you && !s.eliminated);
  return (
    <Sheet title="Swap a card with…" subtitle="One random card from each hand changes places." onClose={onClose} className="sheet--compact">
      <ul className="target-list">
        {targets.map((seat) => {
          const member = members.get(seat.id);
          return (
            <li key={seat.id}>
              <button type="button" className="target-row" onClick={() => onPick(seat.id)}>
                {member && <Avatar avatar={member.avatar} size={44} />}
                <span className="target-row__name">{member?.name ?? "Player"}</span>
                <span className="muted">{seat.cardCount} cards</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
