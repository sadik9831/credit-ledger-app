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

/**
 * Apply title case formatting as user types in a text input non-destructively
 * Capitalizes the first letter of each word as typed without forcing lowercase on subsequent letters,
 * preventing cursor jump and double-letter bugs (e.g. "Shaik Sadik").
 */
export function formatTextInputAsTyping(text: string): string {
  if (!text) return '';

  return text
    .split(' ')
    .map(word => {
      if (word.length === 0) return '';
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}
