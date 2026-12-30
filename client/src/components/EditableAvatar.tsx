import type { Avatar as AvatarData } from "@gc/shared";
import { Avatar } from "./Avatar";

/**
 * The player's own avatar, as a button that opens the avatar editor. A small pencil badge
 * marks it as editable. Only ever rendered for the viewer's own avatar.
 */
export function EditableAvatar({
  avatar,
  size,
  onEdit,
  className = "",
}: {
  avatar: AvatarData;
  size: number;
  onEdit: () => void;
  className?: string;
}) {
  return (
    <button type="button" className={`avatar-edit ${className}`} onClick={onEdit} aria-label="Edit your avatar">
      <Avatar avatar={avatar} size={size} />
      {/* Drawn with CSS, not an <svg>, so screen rules that size avatar svgs never touch it. */}
      <span className="avatar-edit__pencil" aria-hidden="true">
        <span className="avatar-edit__pencil-icon" />
      </span>
    </button>
  );
}
