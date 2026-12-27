import type { Avatar as AvatarData } from "@gc/shared";
import { useId } from "react";
import { BACKGROUNDS, HAIR_COLORS, OUTFIT_COLORS, darker, shadedSkin } from "../lib/palette";

const INK = "#2a2730";
const MOUTH = "#7a3b3b";

function FaceShape({ shape, fill }: { shape: AvatarData["faceShape"]; fill: string }) {
  switch (shape) {
    case "oval":
      return <ellipse cx="50" cy="47" rx="18.5" ry="23" fill={fill} />;
    case "square":
      return <rect x="29" y="25" width="42" height="44" rx="11" fill={fill} />;
    case "heart":
      return <path d="M29 40C29 28 38 24 50 24S71 28 71 40C71 56 60 68 50 70 40 68 29 56 29 40Z" fill={fill} />;
    default:
      return <circle cx="50" cy="47" r="21" fill={fill} />;
  }
}

/** Hair drawn behind the face (only long hair has any). */
function HairBack({ style, fill }: { style: AvatarData["hairStyle"]; fill: string }) {
  if (style !== "long") return null;
  return <path d="M27 46C27 24 38 20 50 20S73 24 73 46L74 72H63V44H37V72H26Z" fill={fill} />;
}

function HairFront({ style, fill }: { style: AvatarData["hairStyle"]; fill: string }) {
  switch (style) {
    case "curly":
      return (
        <g fill={fill}>
          <path d="M29 38C30 28 39 25 50 25S70 28 71 38C62 34 38 34 29 38Z" />
          {[
            [31, 33, 7],
            [39, 26, 8],
            [50, 23, 8],
            [61, 26, 8],
            [69, 33, 7],
          ].map(([cx, cy, r]) => (
            <circle key={cx} cx={cx} cy={cy} r={r} />
          ))}
        </g>
      );
    case "long":
      return <path d="M30 39C32 27 40 22 50 22S68 27 70 39C62 33 38 33 30 39Z" fill={fill} />;
    case "buzz":
      return <rect x="31" y="23" width="38" height="9" rx="4.5" fill={fill} />;
    case "bun":
      return (
        <g fill={fill}>
          <circle cx="50" cy="16" r="7.5" />
          <path d="M29 38C30 27 39 23 50 23S70 27 71 38C62 33 38 33 29 38Z" />
        </g>
      );
    case "short":
      return (
        <path
          d="M30 37L32 27 37 30 41 22 46 28 50 21 54 28 59 22 63 29 68 26 70 37C60 32 40 32 30 37Z"
          fill={fill}
        />
      );
    default: // sweep
      return (
        <g fill={fill}>
          <path d="M28 42C26 26 38 20 52 21S74 27 73 40C66 34 56 32 46 34 40 35 34 38 28 42Z" />
          <circle cx="31" cy="39" r="5" />
        </g>
      );
  }
}

function Expression({ kind }: { kind: AvatarData["expression"] }) {
  const line = { stroke: MOUTH, strokeWidth: 2, strokeLinecap: "round" as const, fill: "none" };
  const lid = { stroke: INK, strokeWidth: 2, strokeLinecap: "round" as const, fill: "none" };
  const eyes = (r = 2.2) => (
    <>
      <circle cx="42" cy="47" r={r} fill={INK} />
      <circle cx="58" cy="47" r={r} fill={INK} />
    </>
  );
  switch (kind) {
    case "neutral":
      return (
        <>
          {eyes()}
          <path d="M45 57.5H55" {...line} />
        </>
      );
    case "surprised":
      return (
        <>
          {eyes(2.6)}
          <ellipse cx="50" cy="58" rx="3" ry="3.6" fill={MOUTH} />
        </>
      );
    case "wink":
      return (
        <>
          <circle cx="42" cy="47" r="2.2" fill={INK} />
          <path d="M55 47.5Q58 44.5 61 47.5" {...lid} />
          <path d="M44 56Q50 61 56 56" {...line} />
        </>
      );
    case "laughing":
      return (
        <>
          <path d="M39 47.5Q42 44 45 47.5" {...lid} />
          <path d="M55 47.5Q58 44 61 47.5" {...lid} />
          <path d="M43.5 55Q50 64 56.5 55Z" fill={MOUTH} />
        </>
      );
    case "serious":
      return (
        <>
          {eyes()}
          <path d="M38 42L46 43.5M54 43.5L62 42" {...lid} />
          <path d="M46 58H54" {...line} />
        </>
      );
    default: // happy
      return (
        <>
          {eyes()}
          <path d="M44 56Q50 61 56 56" {...line} />
        </>
      );
  }
}

function Outfit({ kind, fill, skin }: { kind: AvatarData["outfit"]; fill: string; skin: string }) {
  const body = "M16 104C16 82 30 72 50 72S84 82 84 104Z";
  const shade = darker(fill, 0.3);
  switch (kind) {
    case "collared":
      return (
        <>
          <path d={body} fill={fill} />
          <path d="M41 72L50 80 45 85 38 75ZM59 72L50 80 55 85 62 75Z" fill="#f4f1ec" />
        </>
      );
    case "hoodie":
      return (
        <>
          <path d={body} fill={fill} />
          <path d="M35 76Q50 90 65 76" stroke={shade} strokeWidth="3.5" fill="none" strokeLinecap="round" />
          <path d="M46 82V93M54 82V93" stroke="#f4f1ec" strokeWidth="1.6" strokeLinecap="round" />
        </>
      );
    case "jacket":
      return (
        <>
          <path d={body} fill={fill} />
          <path d="M42 73L50 86 58 73" fill={shade} />
          <path d="M50 84V104" stroke="#f4f1ec" strokeWidth="1.6" />
        </>
      );
    case "tank":
      return (
        <>
          <path d={body} fill={skin} />
          <path d="M33 104V84C33 80 36 76 40 75L43 83H57L60 75C64 76 67 80 67 84V104Z" fill={fill} />
        </>
      );
    case "sweater":
      return (
        <>
          <path d={body} fill={fill} />
          <path d="M22 89H78M19 96H81" stroke="#f4f1ec" strokeWidth="2.4" opacity="0.85" />
          <path d="M43 73Q50 79 57 73" stroke={shade} strokeWidth="2.5" fill="none" />
        </>
      );
    default: // tee
      return (
        <>
          <path d={body} fill={fill} />
          <path d="M42 73Q50 80 58 73" stroke={shade} strokeWidth="2" fill="none" />
        </>
      );
  }
}

function Extra({ kind }: { kind: AvatarData["extra"] }) {
  const frame = { stroke: "#2b2f3a", strokeWidth: 1.8 };
  switch (kind) {
    case "round":
      return (
        <g {...frame} fill="rgba(255,255,255,0.18)">
          <circle cx="42" cy="47" r="5.6" />
          <circle cx="58" cy="47" r="5.6" />
          <path d="M47.6 47H52.4" fill="none" />
        </g>
      );
    case "shades":
      return (
        <g fill="#1d2230">
          <rect x="35" y="43" width="13" height="8.5" rx="3" />
          <rect x="52" y="43" width="13" height="8.5" rx="3" />
          <path d="M48 46H52" stroke="#1d2230" strokeWidth="1.8" />
        </g>
      );
    case "square":
      return (
        <g {...frame} fill="rgba(255,255,255,0.18)">
          <rect x="36" y="42.5" width="11.5" height="9" rx="1.5" />
          <rect x="52.5" y="42.5" width="11.5" height="9" rx="1.5" />
          <path d="M47.5 46.5H52.5" fill="none" />
        </g>
      );
    case "cap":
      return (
        <g>
          <path d="M28 35C28 22 38 18 50 18S72 22 72 35Z" fill="#3e5a8c" />
          <path d="M58 33L81 33.5Q82.5 37 79 37.5L58 37Z" fill="#30476f" />
        </g>
      );
    case "beanie":
      return (
        <g>
          <path d="M28 36C28 20 38 15 50 15S72 20 72 36Z" fill="#c9505f" />
          <rect x="27" y="30" width="46" height="8" rx="3.5" fill="#a63e4c" />
        </g>
      );
    default:
      return null;
  }
}

/** Original avatar artwork, composed from the player's saved choices. */
export function Avatar({ avatar, size = 48, className }: { avatar: AvatarData; size?: number; className?: string }) {
  const clip = useId();
  const skin = shadedSkin(avatar);
  const hair = HAIR_COLORS[avatar.hairColor];
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0 }}
    >
      <defs>
        <clipPath id={clip}>
          <circle cx="50" cy="50" r="50" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="100" height="100" fill={BACKGROUNDS[avatar.background]} />
        <HairBack style={avatar.hairStyle} fill={hair} />
        <rect x="44" y="60" width="12" height="15" rx="3" fill={darker(skin, 0.08)} />
        <Outfit kind={avatar.outfit} fill={OUTFIT_COLORS[avatar.outfitColor]} skin={skin} />
        <circle cx="29.5" cy="49" r="4" fill={skin} />
        <circle cx="70.5" cy="49" r="4" fill={skin} />
        <FaceShape shape={avatar.faceShape} fill={skin} />
        <Expression kind={avatar.expression} />
        <HairFront style={avatar.hairStyle} fill={hair} />
        <Extra kind={avatar.extra} />
      </g>
    </svg>
  );
}
