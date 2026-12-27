export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Headings, lists, bold and links only. Everything else is shown as plain text. */
export function pageToHtml(body: string): string {
  const inline = (s: string) =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|tel:[+\d]+|\/[^\s)]*)\)/g, '<a href="$2">$1</a>');
  return body.trim().split(/\n{2,}/).map((block) => {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length > 0 && lines.every((l) => /^[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>`;
    const h = /^(#{1,3}) (.+)$/.exec(lines[0] ?? "");
    if (!h) return `<p>${lines.map(inline).join("<br>")}</p>`;
    const rest = lines.slice(1).join("\n");
    return `<h2>${inline(h[2]!)}</h2>${rest ? pageToHtml(rest) : ""}`;
  }).join("\n");
}
