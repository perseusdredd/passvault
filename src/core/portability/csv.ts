/** Dependency-free RFC 4180 CSV parser/serializer. */

/** ',' unless the header row (outside quotes) holds more ';' or tabs: Excel with a Turkish/German locale writes ';'. */
export function separatorOf(text: string): ',' | ';' | '\t' {
  const n = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const c of text) {
    if (c === '"') inQuotes = !inQuotes;
    else if (inQuotes) continue;
    else if (c === '\n' || c === '\r') break;
    else if (c === ',' || c === ';' || c === '\t') n[c]++;
  }
  if (n[';'] > n[','] && n[';'] >= n['\t']) return ';';
  return n['\t'] > n[','] ? '\t' : ',';
}

export function parse(text: string): string[][] {
  const sep = separatorOf(text);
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
    else if (c === sep) { row.push(field); field = ''; pending = true; }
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
