const UPLOAD_REPORT = /^(?:\S+ (?:is|are) (?:complete|ready|packaged)|\S+ return\b|(?:I've|I have|Your|Completed|The completed)\b)/i;
export function typedWithUpload(text) {
  const m = /^@["“][^"”\n]*["”]\s*([\s\S]*)$/.exec(String(text || '').trim());
  if (!m) return '';
  const cut = m[1].search(/\n[ \t\r]*\n/), typed = cut > 0 ? m[1].slice(0, cut).trim() : '';
  return typed && typed.length <= 600 && !UPLOAD_REPORT.test(typed) ? typed : '';
}
