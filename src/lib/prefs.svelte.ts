// This device's preferences, set in Settings (the theme lives in theme.svelte.ts, which boot.js
// mirrors before first paint).

export type Language = 'system' | 'en' | 'de';
/** Which releases the list shows: the English sets or the Japanese ones. */
export type Region = 'en' | 'ja';

interface Prefs {
  language: Language;
  region: Region;
  /** Each row's most valuable cards beside it. */
  previews: boolean;
  /** The year rail: a column on desktop, the scrubber along the edge on a phone. */
  yearBar: boolean;
}

const KEY = 'tcgsl:prefs';
const DEFAULTS: Prefs = { language: 'system', region: 'en', previews: true, yearBar: true };

/** What's saved, entry by entry: one that isn't what it should be falls back on its own. */
function read(text: string | null): Prefs {
  let saved: Partial<Record<keyof Prefs, unknown>> = {};
  try {
    saved = JSON.parse(text ?? '{}') ?? {};
  } catch {}
  const { language, region, previews, yearBar } = saved;
  return {
    language: language === 'en' || language === 'de' ? language : DEFAULTS.language,
    region: region === 'en' || region === 'ja' ? region : DEFAULTS.region,
    previews: typeof previews === 'boolean' ? previews : DEFAULTS.previews,
    yearBar: typeof yearBar === 'boolean' ? yearBar : DEFAULTS.yearBar,
  };
}

function load(): Prefs {
  try {
    return read(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

export const prefs = $state<Prefs>(load());

/** What's open: the settings sheet. */
export const ui = $state({ settings: false });

// What another tab changes in Settings holds here too, or this tab's next save would undo it. Which
// releases it shows stays this tab's own, and what it only heard it doesn't write back.
let heard = '';
addEventListener('storage', (event) => {
  if (event.key !== KEY) return;
  const { language, previews, yearBar } = read(event.newValue);
  Object.assign(prefs, { language, previews, yearBar });
  heard = JSON.stringify(prefs);
});

$effect.root(() => {
  $effect(() => {
    const snapshot = JSON.stringify(prefs);
    if (snapshot === heard) return;
    heard = '';
    try {
      localStorage.setItem(KEY, snapshot);
    } catch {}
  });
});
