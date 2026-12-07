export type CheckMode = 'spell' | 'complete' | 'all';

export interface MisspellingInfo {
  word: string;
  location: number;
  length: number;
  correction: string | null;
  guesses: string[];
}

export interface CheckRequest {
  requestId: string;
  text: string;
  mode?: CheckMode;
  language?: string;
  cursorOffset?: number;
}

export interface CheckResponse {
  requestId: string;
  text: string;
  language: string;
  misspellings: MisspellingInfo[];
  completions: string[];
  completionRangeLocation?: number | null;
  completionRangeLength?: number | null;
}

export interface ReadyPayload {
  id: string;
  pid: number;
  availableLanguages: string[];
}

export interface ErrorPayload {
  requestId?: string | null;
  message: string;
}
