/** On a Mac (or an iPad with a keyboard) shortcuts take Cmd where others take Ctrl. */
export function onMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}
