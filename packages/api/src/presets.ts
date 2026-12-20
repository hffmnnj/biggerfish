export const MUSE_REASONING = ["minimal", "low", "medium"] as const;
export type MuseReasoning = (typeof MUSE_REASONING)[number];

export type MuseSettings = {
  reasoning: MuseReasoning;
  contextChars: number;
  maxCandidates: number;
  maxOutputTokens: number;
  timeoutMs: number;
};

export const SEARCH_PRESETS = {
  fast: null,
  balanced: { reasoning: "minimal", contextChars: 3_600, maxCandidates: 10, maxOutputTokens: 384, timeoutMs: 2_300 },
  thorough: { reasoning: "low", contextChars: 6_400, maxCandidates: 12, maxOutputTokens: 1_024, timeoutMs: 3_600 },
  deep: { reasoning: "medium", contextChars: 11_000, maxCandidates: 12, maxOutputTokens: 2_048, timeoutMs: 7_000 },
} as const satisfies Record<string, MuseSettings | null>;

export type SearchProfile = keyof typeof SEARCH_PRESETS;
export const DEFAULT_SEARCH_PROFILE: SearchProfile = "balanced";
export const MIN_CONTEXT_CHARS = 1_500;
export const MAX_CONTEXT_CHARS = 14_000;

export function isSearchProfile(value: string): value is SearchProfile {
  return Object.hasOwn(SEARCH_PRESETS, value);
}
