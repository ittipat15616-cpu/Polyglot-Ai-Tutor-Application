export const TUTORIAL_CONTEXT_EVENT = 'tutorial-context-change';
export const OPEN_TUTORIAL_EVENT = 'open-tutorial-guide';

const VISITED_TABS_STORAGE_KEY = 'polyglot_tutorial_visited_tabs_v1';

export interface TutorialContextChangeDetail {
  tab: string;
  subContext: string | null;
}

export interface OpenTutorialGuideDetail {
  scriptKey: string;
  modalLayer?: boolean;
  topicKeys?: string[];
}

export function emitTutorialContext(tab: string, subContext: string | null): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<TutorialContextChangeDetail>(TUTORIAL_CONTEXT_EVENT, {
      detail: { tab, subContext },
    })
  );
}

export function openTutorialGuide(
  scriptKey: string,
  options?: { modalLayer?: boolean; topicKeys?: string[] }
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenTutorialGuideDetail>(OPEN_TUTORIAL_EVENT, {
      detail: {
        scriptKey,
        modalLayer: options?.modalLayer ?? false,
        topicKeys: options?.topicKeys,
      },
    })
  );
}

function readVisitedTabs(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(VISITED_TABS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return new Set();
}

export function hasVisitedTutorialTab(tabKey: string): boolean {
  return readVisitedTabs().has(tabKey);
}

export function markTutorialTabVisited(tabKey: string): void {
  if (typeof window === 'undefined' || !tabKey) return;
  try {
    const set = readVisitedTabs();
    set.add(tabKey);
    window.localStorage.setItem(VISITED_TABS_STORAGE_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage write errors in restricted environments
  }
}
