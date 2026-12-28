/**
 * Speech → text helpers for the microphone (descriptions, voice search; later spoken entries and
 * bills).
 *
 * The phone's speech recogniser writes Hindi / Urdu in Devanagari (रमेश) and Telugu in Telugu
 * letters (రమేష్), while customer, vendor and stock names are saved in English letters.
 *   toLatin()     writes spoken text in English letters: "रमेश" → "ramesh", "సుబ్బా రెడ్డి" → "subba reddi"
 *   soundKey()    folds spellings that sound the same: "Subba Reddy" and "suba redi" → "suba redi"
 *   nameScore()   how well a spoken name fits a saved name (0..1)
 */

export type VoiceLang = 'hi-IN' | 'te-IN' | 'en-IN' | 'mix';

export const VOICE_LANGS: { key: VoiceLang; label: string; name: string }[] = [
  { key: 'hi-IN', label: 'हिंदी / اردو', name: 'Hindi / Urdu' },
  { key: 'te-IN', label: 'తెలుగు', name: 'Telugu' },
  { key: 'en-IN', label: 'English', name: 'English' },
  { key: 'mix', label: 'Mix', name: 'Hindi + Telugu + English' },
];

/** Languages the phone may switch between in "Mix" (Android 14+, on-device recogniser) */
export const MIX_LOCALES = ['hi-IN', 'te-IN', 'en-IN'];

export const isVoiceLang = (value: unknown): value is VoiceLang =>
  VOICE_LANGS.some((lang) => lang.key === value);

export const voiceLangName = (lang: VoiceLang) => VOICE_LANGS.find((l) => l.key === lang)?.name ?? lang;

// ---------------------------------------------------------------------------------------------
// Devanagari / Telugu → English letters
// Both scripts keep each letter at the same place in their Unicode block (क U+0915, క U+0C15),
// so one table by place serves both.

const DEVANAGARI = 0x0900;
const TELUGU = 0x0c00;

const VOWELS: Record<number, string> = {
  0x05: 'a', 0x06: 'aa', 0x07: 'i', 0x08: 'ii', 0x09: 'u', 0x0a: 'uu', 0x0b: 'ri', 0x0c: 'li',
  0x0d: 'e', 0x0e: 'e', 0x0f: 'e', 0x10: 'ai', 0x11: 'o', 0x12: 'o', 0x13: 'o', 0x14: 'au',
  0x60: 'ri', 0x61: 'li', 0x72: 'e',
};

const CONSONANTS: Record<number, string> = {
  0x15: 'k', 0x16: 'kh', 0x17: 'g', 0x18: 'gh', 0x19: 'ng',
  0x1a: 'ch', 0x1b: 'chh', 0x1c: 'j', 0x1d: 'jh', 0x1e: 'ny',
  0x1f: 't', 0x20: 'th', 0x21: 'd', 0x22: 'dh', 0x23: 'n',
  0x24: 't', 0x25: 'th', 0x26: 'd', 0x27: 'dh', 0x28: 'n', 0x29: 'n',
  0x2a: 'p', 0x2b: 'ph', 0x2c: 'b', 0x2d: 'bh', 0x2e: 'm',
  0x2f: 'y', 0x30: 'r', 0x31: 'r', 0x32: 'l', 0x33: 'l', 0x34: 'l', 0x35: 'v',
  0x36: 'sh', 0x37: 'sh', 0x38: 's', 0x39: 'h',
};

/** Devanagari letters with a dot (क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़) */
const DEVANAGARI_DOTTED: Record<number, string> = {
  0x58: 'q', 0x59: 'kh', 0x5a: 'g', 0x5b: 'z', 0x5c: 'r', 0x5d: 'rh', 0x5e: 'f', 0x5f: 'y',
};

/** Telugu ౘ ౙ ౚ */
const TELUGU_EXTRA: Record<number, string> = { 0x58: 'ts', 0x59: 'dz', 0x5a: 'r' };

/** Vowel signs written after a consonant (ा ि ी … / ా ి ీ …) */
const VOWEL_SIGNS: Record<number, string> = {
  0x3e: 'aa', 0x3f: 'i', 0x40: 'ii', 0x41: 'u', 0x42: 'uu', 0x43: 'ri', 0x44: 'ri',
  0x45: 'e', 0x46: 'e', 0x47: 'e', 0x48: 'ai', 0x49: 'o', 0x4a: 'o', 0x4b: 'o', 0x4c: 'au',
  0x62: 'li', 0x63: 'li',
};

const VIRAMA = 0x4d; // ् / ్ : no vowel after the consonant
const NUKTA = 0x3c; // ़ : the dot that makes ज → ज़ (z), फ → फ़ (f)
/** A dot under these consonants changes their sound */
const NUKTA_SOUND: Record<string, string> = { k: 'q', j: 'z', ph: 'f', d: 'r', dh: 'rh' };

type Piece = { text: string; kind: 'C' | 'V' | 'A' };

function scriptOf(cp: number): { base: number; telugu: boolean } | null {
  if (cp >= DEVANAGARI && cp <= DEVANAGARI + 0x7f) return { base: DEVANAGARI, telugu: false };
  if (cp >= TELUGU && cp <= TELUGU + 0x7f) return { base: TELUGU, telugu: true };
  return null;
}

/**
 * Hindi drops the "a" after a consonant at the end of a word (रमेश → ramesh, not ramesha) and
 * in the middle when a vowel sound is on both sides (कमला → kamla). Telugu keeps every vowel.
 */
function dropSilentA(pieces: Piece[]): Piece[] {
  const kept = [...pieces];
  const vowelCount = kept.filter((p) => p.kind !== 'C').length;
  const last = kept[kept.length - 1];
  if (last && last.kind === 'A' && vowelCount > 1) kept.pop();
  for (let i = kept.length - 2; i >= 2; i--) {
    if (kept[i].kind !== 'A') continue;
    const before = kept[i - 2];
    const nextConsonant = kept[i + 1];
    const nextVowel = kept[i + 2];
    if (
      kept[i - 1].kind === 'C' &&
      before.kind !== 'C' &&
      nextConsonant?.kind === 'C' &&
      nextVowel &&
      nextVowel.kind !== 'C'
    ) {
      kept.splice(i, 1);
      i--; // never drop two in a row
    }
  }
  return kept;
}

/** Long vowels written the short way, as people write Hinglish: "subbaa" → "subba" */
const simpleVowels = (text: string) => text.replace(/aa/g, 'a').replace(/ii/g, 'i').replace(/uu/g, 'u');

/**
 * Spoken text in English letters. Hindi (Devanagari) and Telugu letters are written out;
 * English letters, digits and signs stay as they are. Hindi / Telugu digits become 0–9.
 */
export function toLatin(text: string): string {
  if (!text) return '';
  let out = '';
  let word: Piece[] = [];
  let wordTelugu = false;

  const flush = () => {
    if (!word.length) return;
    const pieces = wordTelugu ? word : dropSilentA(word);
    out += simpleVowels(pieces.map((p) => p.text).join(''));
    word = [];
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const script = scriptOf(cp);
    if (!script) {
      flush();
      out += ch;
      continue;
    }
    const place = cp - script.base;
    wordTelugu = script.telugu;
    // Digits
    if (place >= 0x66 && place <= 0x6f) {
      flush();
      out += String(place - 0x66);
      continue;
    }
    // Full stop (। ॥)
    if (place === 0x64 || place === 0x65) {
      flush();
      out += '.';
      continue;
    }
    const consonant =
      CONSONANTS[place] ?? (script.telugu ? TELUGU_EXTRA[place] : DEVANAGARI_DOTTED[place]);
    if (consonant) {
      word.push({ text: consonant, kind: 'C' }, { text: 'a', kind: 'A' });
      continue;
    }
    const sign = VOWEL_SIGNS[place];
    if (sign) {
      if (word[word.length - 1]?.kind === 'A') word.pop();
      word.push({ text: sign, kind: 'V' });
      continue;
    }
    if (place === VIRAMA) {
      if (word[word.length - 1]?.kind === 'A') word.pop();
      continue;
    }
    if (place === NUKTA) {
      const consonantIndex = word[word.length - 1]?.kind === 'A' ? word.length - 2 : word.length - 1;
      const piece = word[consonantIndex];
      if (piece?.kind === 'C' && NUKTA_SOUND[piece.text]) piece.text = NUKTA_SOUND[piece.text];
      continue;
    }
    // ं ँ (nasal) → n; ः → h
    if (place === 0x00 || place === 0x01 || place === 0x02) {
      word.push({ text: 'n', kind: 'C' });
      continue;
    }
    if (place === 0x03) {
      word.push({ text: 'h', kind: 'C' });
      continue;
    }
    const vowel = VOWELS[place];
    if (vowel) {
      word.push({ text: vowel, kind: 'V' });
      continue;
    }
    if (place === 0x50) {
      flush();
      out += 'om';
      continue;
    }
    // Length marks and other signs: nothing to write
  }
  flush();
  return out;
}

/** True when the text has Hindi or Telugu letters (so an English-letters copy is worth offering) */
export function hasIndianScript(text: string): boolean {
  for (const ch of text) {
    if (scriptOf(ch.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Matching names that sound alike

/** Words of a text in English letters, lower case (digits and / kept: "1/2", "r2") */
export function voiceWords(text: string): string[] {
  return toLatin(text)
    .toLowerCase()
    .replace(/[^a-z0-9/".\s]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
}

/**
 * One spelling for words that sound the same: ph/f, w/v, z/j, sh/s, th/t, ee/i, oo/u, ay/e,
 * doubled letters once. "Reddy" ~ "reddi" ~ "redi"; "Shafi" ~ "safi"; "Vijay" ~ "vijai".
 */
export function soundKey(word: string): string {
  let s = toLatin(word).toLowerCase().replace(/[^a-z0-9]/g, '');
  s = s
    .replace(/tch|chh|ch/g, 'C')
    .replace(/sh/g, 's')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/jh/g, 'j')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 'j')
    .replace(/w/g, 'v')
    .replace(/c/g, 'k')
    .replace(/y/g, 'i')
    .replace(/([^aeiou])h/g, '$1')
    .replace(/ee|ii/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/ai|ei|ae/g, 'e')
    .replace(/au|ou/g, 'o')
    .replace(/(.)\1+/g, '$1');
  return s;
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

/** How alike two words sound, 0..1 (1 = same) */
export function wordLikeness(a: string, b: string): number {
  const ka = soundKey(a);
  const kb = soundKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  // Short words must match exactly (else "ram" would match "rao")
  if (Math.min(ka.length, kb.length) <= 2) return 0;
  const consonantsA = ka.replace(/[aeiou]/g, '');
  const consonantsB = kb.replace(/[aeiou]/g, '');
  // Same consonants, other vowels: "Mohammed" / "muhammad", "hos" / "hose"
  if (consonantsA.length >= 2 && consonantsA === consonantsB) return 0.9;
  // A name said in part: "Ramesh" for "Rameshwar", "Subba" for "Subbarao"
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  if (short.length >= 4 && long.startsWith(short)) return 0.8;
  const likeness = 1 - editDistance(ka, kb) / Math.max(ka.length, kb.length);
  // A different consonant makes a different name (Ramesh / Rajesh), except in long words
  // where one sound was heard differently
  const consonantGap = editDistance(consonantsA, consonantsB);
  const longWord = Math.max(consonantsA.length, consonantsB.length) >= 5;
  if (consonantGap > 1 || (consonantGap === 1 && !longWord)) return Math.min(likeness, WORD_MATCH - 0.05);
  return likeness;
}

/** A word heard as the name's word when it is at least this alike */
export const WORD_MATCH = 0.75;

/**
 * How well spoken words fit a saved name and its place, 0..1. Counts both how much of the name
 * was heard and how many of the spoken words the name (or place) explains, so "Ramesh Kadapa"
 * picks the Ramesh from Kadapa. 0 when no word of the name itself was heard.
 */
export function nameScore(spoken: string, name: string, extra?: string): number {
  const heard = voiceWords(spoken).filter((w) => w.length >= 2);
  const nameWords = voiceWords(name).filter((w) => w.length >= 2);
  if (!heard.length || !nameWords.length) return 0;
  const placeWords = extra ? voiceWords(extra).filter((w) => w.length >= 3) : [];
  let nameTotal = 0;
  let nameMatched = 0;
  for (const word of nameWords) {
    const best = Math.max(...heard.map((h) => wordLikeness(word, h)));
    if (best >= WORD_MATCH) {
      nameMatched++;
      nameTotal += best;
    }
  }
  if (!nameMatched) return 0;
  const known = [...nameWords, ...placeWords];
  const explained = heard.filter((h) => known.some((word) => wordLikeness(word, h) >= WORD_MATCH)).length;
  return 0.4 * (nameTotal / nameWords.length) + 0.6 * (explained / heard.length);
}

/** Saved names in order of how well they fit what was said (only ones that fit) */
export function rankByName<T>(
  spoken: string,
  items: T[],
  nameOf: (item: T) => string,
  extraOf?: (item: T) => string | undefined
): T[] {
  return items
    .map((item, index) => ({ item, index, score: nameScore(spoken, nameOf(item), extraOf?.(item)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.item);
}

// ---------------------------------------------------------------------------------------------
// Stock: sizes said in words ("half inch R2 hose", "aadha inch", "ara inchi")

const SIZE_WORDS: [RegExp, string][] = [
  [/\b(one|ek|okati) (and )?(a )?half\b|\bdedh\b|\bdedha\b/g, '1.1/2'],
  [/\b(two|do|rendu) (and )?(a )?half\b|\bdhai\b|\bdhaai\b|\bdai\b/g, '2.1/2'],
  [/\bsawa\b|\bsava\b/g, '1.1/4'],
  [/\b(three|teen|mudu) quarters?\b|\bpauna\b|\bpona\b|\bmukkalu\b|\bmukkaalu\b/g, '3/4'],
  [/\bquarter\b|\bpav\b|\bpaav\b|\bpaavu\b|\bpavu\b/g, '1/4'],
  [/\bhalf\b|\baadha\b|\badha\b|\baadhaa\b|\bara\b|\baraa\b/g, '1/2'],
  [/\b(\d+(?:[./]\d+)*) ?(inches|inch|inchi|inc|in)\b/g, '$1"'],
  [/\b0\.5\b/g, '1/2'],
  [/\b0\.75\b/g, '3/4'],
  [/\b0\.25\b/g, '1/4'],
];

/** Words said around an item name that are not part of it */
const STOCK_FILLER = new Set([
  'ka', 'ki', 'ke', 'ko', 'hai', 'hain', 'wala', 'vala', 'wali', 'vali', 'dikhao', 'dikha', 'batao',
  'kitna', 'kitne', 'stock', 'search', 'show', 'me', 'the', 'a', 'of', 'how', 'many', 'much', 'find',
  'undi', 'unnayi', 'entha', 'enni', 'chupinchu', 'inch', 'inches', 'inchi', 'pipe', 'piece', 'pieces',
]);

/** "1-1/2", "1 1/2" and "1.1/2" are one size: written "1.1/2" */
const oneSizeStyle = (text: string) => text.replace(/\b(\d+)[-\s.](\d+\/\d+)/g, '$1.$2');

/** Spoken words for a stock search: English letters, sizes as 1/2", filler words left out */
export function stockSearchWords(spoken: string): string[] {
  let text = oneSizeStyle(voiceWords(spoken).join(' '));
  for (const [pattern, size] of SIZE_WORDS) text = text.replace(pattern, size);
  // A size said before "inch" was joined: '1/2"'; a size without inch stays "1/2"
  return text.split(/\s+/).filter((w) => w && !STOCK_FILLER.has(w));
}

/**
 * How well a stock item fits spoken words (0..1): the share of the words found in its name,
 * part no., size, brand, group or rack — sizes exactly, other words when they sound alike.
 */
export function stockVoiceScore(words: string[], itemText: string): number {
  if (!words.length) return 0;
  const itemWords = oneSizeStyle(itemText.toLowerCase().replace(/['’`]{2}|[”“″]/g, '"'))
    .split(/[\s|,()\-–]+/)
    .filter(Boolean);
  const bare = (w: string) => w.replace(/"/g, '');
  let found = 0;
  for (const word of words) {
    const isSize = /\d/.test(word);
    const hit = itemWords.some((iw) =>
      isSize ? bare(iw) === bare(word) || iw === word : wordLikeness(iw, word) >= WORD_MATCH
    );
    if (hit) found++;
  }
  return found / words.length;
}

/** Shop words the phone should expect in descriptions (helps it write them right) */
export const SHOP_WORDS = [
  'udhar', 'jama', 'baki', 'paid', 'payment', 'cash', 'PhonePe', 'GPay', 'Paytm', 'UPI', 'bill', 'advance',
  'hose', 'hose pipe', 'R1', 'R2', '2SN', '4SH', '4SP', 'ferrule', 'fitting', 'elbow', 'nipple', 'adapter',
  'coupling', 'JIC', 'BSP', 'ORFS', 'crimping', 'inch', 'feet', 'metre', 'hydraulic', 'oil', 'grease',
  'seal', 'seal kit', 'cylinder', 'pump', 'valve', 'JCB', 'tractor', 'repair', 'labour',
];
