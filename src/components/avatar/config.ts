// AvatarConfig: everything about how the coded interviewer looks, in one place.
// Change DEFAULT_AVATAR (or pass a partial config to the stage) to restyle her; nothing else needs to move.
// Brand colors mirror the CSS tokens in src/app/globals.css (a test keeps them in sync).

export const BRAND = {
  paper: "#f5f3ee",
  ink: "#161614",
  coral: "#d9821f", // the accent (marigold) since phase 10A; the token keeps its old name
  sage: "#e1ece3",
  stone: "#8b877e",
  sageInk: "#2c6644",
  coralInk: "#8a4c0a",
} as const;

export type HairStyle = "bob" | "bun" | "ponytail";
export const HAIR_STYLES: readonly HairStyle[] = ["bob", "bun", "ponytail"];

export interface AvatarConfig {
  /** Base skin tone (lit side). Shading is derived from it. */
  skin: string;
  /** Hair (and brow) color. */
  hair: string;
  hairStyle: HairStyle;
  /** Iris color. */
  eyes: string;
  /** Lip / mouth line color. */
  lips: string;
  outfit: {
    /** Blazer body: the brand ink green. */
    blazer: string;
    /** Lapels: a lifted ink so they read against the blazer. */
    lapel: string;
    /** Blouse under the blazer. */
    blouse: string;
    /** The one small coral detail (pocket square). */
    accent: string;
  };
}

export const DEFAULT_AVATAR: AvatarConfig = {
  skin: "#f0c6a6",
  hair: "#3b2a24",
  hairStyle: "bob",
  eyes: "#4a3328",
  lips: "#b4544a",
  outfit: {
    blazer: BRAND.ink,
    lapel: BRAND.sageInk,
    blouse: BRAND.paper,
    accent: BRAND.coral,
  },
};

/** Merge a partial config over the defaults (outfit merged one level deep). */
export function resolveAvatarConfig(partial?: Partial<Omit<AvatarConfig, "outfit">> & { outfit?: Partial<AvatarConfig["outfit"]> }): AvatarConfig {
  if (!partial) return DEFAULT_AVATAR;
  return { ...DEFAULT_AVATAR, ...partial, outfit: { ...DEFAULT_AVATAR.outfit, ...partial.outfit } };
}
