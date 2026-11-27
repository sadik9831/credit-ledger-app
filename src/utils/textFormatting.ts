/**
 * Text formatting utilities
 */

/**
 * Converts text to Title Case: "shaik sadik" → "Shaik Sadik"
 * Handles multiple spaces and edge cases properly
 */
export function toTitleCase(text: string): string {
  if (!text) return '';

  return text
    .trim()
    .toLowerCase()
    .split(/\s+/) // Split by one or more whitespace characters
    .filter(word => word.length > 0) // Remove empty strings
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/*
 * Note: don't rewrite a TextInput's value while the user types (e.g. to capitalise it).
 * On Android, keyboards like Gboard are still composing the current word, and changing the
 * text under them duplicates letters ("Shaik Sadik" → "Shaik Ssadik").
 * Instead use `autoCapitalize="words"` on the input and apply `toTitleCase` on blur / save.
 */
