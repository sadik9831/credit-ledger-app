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
