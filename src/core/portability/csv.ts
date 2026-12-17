/** Dependency-free RFC 4180 CSV parser/serializer. */

export function parse(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // strip BOM
  const n = text.length;
  let pending = false; // something started on current row
  for (; i < n; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') { inQuotes = true; pending = true; }
    else if (c === ',') { row.push(field); field = ''; pending = true; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = []; pending = false;
    } else { field += c; pending = true; }
  }
  if (pending || field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function esc(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function serialize(rows: string[][]): string {
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}
