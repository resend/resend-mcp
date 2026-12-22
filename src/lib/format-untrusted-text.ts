const ESCAPED_CHARACTERS: Readonly<Record<string, string>> = {
  '\\': '\\\\',
  '<': '\\u003c',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

const isControlCharacter = (codePoint: number) =>
  codePoint < 0x20 ||
  (codePoint >= 0x7f && codePoint <= 0x9f) ||
  codePoint === 0x2028 ||
  codePoint === 0x2029;

const escapeCharacter = (character: string) =>
  ESCAPED_CHARACTERS[character] ??
  (isControlCharacter(character.codePointAt(0) ?? 0) ? '' : character);

export const formatUntrustedText = (value: string) =>
  `<untrusted-data>${[...value].map(escapeCharacter).join('')}</untrusted-data>`;
