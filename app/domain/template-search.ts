/**
 * Whether a template has every word of a search in its name, its description
 * or the name of its kind. Case and accents are not minded.
 */
export function matchesTemplate(
  query: string,
  template: { name: string; description: string; kind: string },
): boolean {
  const text = plain(`${template.name} ${template.description} ${template.kind}`);
  return plain(query)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
