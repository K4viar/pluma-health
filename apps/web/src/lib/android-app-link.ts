export function androidAppLink(action: "connect" | "capture", url: string): string {
  return `intent://${action}#Intent;scheme=plumahealth;package=br.com.plumahealth.alpha;S.plumaUrl=${encodeURIComponent(url)};end`;
}
