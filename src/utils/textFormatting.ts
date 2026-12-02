/**
 * Text formatting utilities
 */

/**
 * Converts text to Title Case: "shaik sadik" → "Shaik Sadik"
 * Words deliberately typed in capitals inside a normal name are kept: "RSR Constructions",
 * "JCB Works" (a name typed all in capitals or all in small letters is title-cased as usual).
 * Handles multiple spaces and edge cases properly
 */
export function toTitleCase(text: string): string {
  if (!text) return '';

  const mixedCase = /[a-z]/.test(text) && /[A-Z]/.test(text);
  return text
    .trim()
    .split(/\s+/) // Split by one or more whitespace characters
    .filter(word => word.length > 0) // Remove empty strings
    .map(word => {
      if (mixedCase && word.length > 1 && /[A-Z]/.test(word) && word === word.toUpperCase()) return word;
      const lower = word.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/*
 * Note: don't rewrite a TextInput's value while the user types (e.g. to capitalise it).
 * On Android, keyboards like Gboard are still composing the current word, and changing the
 * text under them duplicates letters ("Shaik Sadik" → "Shaik Ssadik").
 * Instead use `autoCapitalize="words"` on the input and apply `toTitleCase` on blur / save.
 */

/**
 * An amount with Indian commas (lakhs, crores), the same on every phone:
 * 100000 → "1,00,000", 1234.5 → "1,234.50".
 */
export function formatIndianAmount(value: number): string {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  const [whole, paise] = Math.abs(n).toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+$)/g, ',')},${last3}` : last3;
  return `${n < 0 ? '-' : ''}${grouped}${paise === '00' ? '' : `.${paise}`}`;
}
