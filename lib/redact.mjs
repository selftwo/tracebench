export const REDACTED = '[redacted]';

// Match structured field names separately from free-text credential assignments.
export function sensitiveField(key) {
  if (typeof key !== 'string') return false;
  const normalized = key.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
  return /(?:secret|token|password|passwd|passphrase|apikey|accesskey|privatekey|authorization|cookie|credential|signature|aadhaar|aadhar|bankaccount|accountnumber|acctno|pannumber|ifsc|routingnumber|socialsecurity)(?:s|no|number|value|header|id)?$/.test(normalized)
    || /^(?:auth|headers|env|environment|pan|ssn|pin|otp|thinking|reasoning)$/.test(normalized);
}

const assignment = String.raw`(?:[a-z0-9.-]*[_-])?(?:api[_ -]?key|(?:access|refresh|id|auth|session|bearer|csrf)[_ -]?token|access[_ -]?key(?:[_ -]?id)?|client[_ -]?secret|secret(?:[_ -]?access[_ -]?key)?|private[_ -]?key|(?:proxy-)?authorization|set-cookie|cookie|pass(?:word|phrase|wd)?|token|credential(?:s)?|(?:bank[_ -]?)?account[_ -]?(?:number|no)|(?:aadhaar|aadhar|pan|ifsc)(?:[_ -]?(?:number|no))?)`;
const encoded = /&(?:amp|quot|apos|colon|equals|lowbar|hyphen|NewLine|Tab);|&#(?:x[\da-f]{1,6}|\d{1,7});|%[a-f\d]{2}/gi;
const named = { amp: '&', quot: '"', apos: "'", colon: ':', equals: '=', lowbar: '_', hyphen: '-', newline: '\n', tab: '\t' };
function unpack(value) {
  // Decode common encodings for matching, without decoding ordinary external link paths.
  const matches = value.match(encoded) ?? [];
  if (!matches.length) return value;
  let s = value;
  for (let i = 0; i < 3; i++) {
    const next = s.replace(encoded, (part) => {
      if (part.startsWith('%')) {
        const num = parseInt(part.slice(1), 16);
        return num < 128 ? String.fromCharCode(num) : part;
      }
      if (!part.startsWith('&#')) return named[part.slice(1, -1).toLowerCase()] ?? part;
      const raw = part.slice(2, -1);
      const n = raw.toLowerCase().startsWith('x') ? parseInt(raw.slice(1), 16) : Number(raw);
      return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : part;
    });
    if (s === next) break;
    s = next;
  }
  return s;
}

const assignments = new RegExp(String.raw`\b(${assignment}|headers|env(?:ironment)?)\b["'\x60]?[ \t]*([:=])[ \t]*`, 'gi');
const queryCredentials = new RegExp(String.raw`([?&]${assignment}(?:=|%3d))[^\s#\])>"'\x60]+`, 'gi');
const closing = { '{': '}', '[': ']' };

function quotedEnd(s, from) {
  for (let i = from + 1; i < s.length; i++) {
    if (s[i] === s[from]) return i + 1;
    if (s[i] === '\\') i++;
  }
  return s.length;
}

function structuredEnd(s, from) {
  const expected = [];
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (closing[c]) expected.push(closing[c]);
    else if (c === '}' || c === ']') {
      if (expected.pop() !== c) return s.length;
      if (!expected.length) return i + 1;
    } else if (c === '"' || c === "'" || c === '`') i = quotedEnd(s, i) - 1;
  }
  return s.length;
}

function scrubAssignments(s) {
  const pattern = new RegExp(assignments);
  let out = '', offset = 0;
  for (let m; (m = pattern.exec(s));) {
    const start = pattern.lastIndex;
    const c = s[start];
    const key = m[1].toLowerCase();
    const container = /^(?:headers|env(?:ironment)?)$/.test(key);
    if (container && !closing[c] && !/[|>\n]/.test(c ?? '')) continue;
    if (s.startsWith(REDACTED, start)) { pattern.lastIndex = start + REDACTED.length; continue; }
    let end;
    if (key === 'authorization' || key === 'proxy-authorization' || /^(?:set-)?cookie$/.test(key)) {
      const tail = /(?:\n|$)/.exec(s.slice(start));
      end = start + tail.index;
    } else if (closing[c]) end = structuredEnd(s, start);
    else if (c === '"' || c === "'" || c === '`') end = quotedEnd(s, start);
    else if (c === '\n' || c === '|' || c === '>') {
      const block = /^(?:[|>][-+]?[^\n]*)?\n(?:[ \t]+[^\n]*(?:\n|$))+/.exec(s.slice(start));
      end = block ? start + block[0].trimEnd().length : start;
    } else {
      const token = /(?:account|aadhaar|aadhar)/i.test(key)
        ? /^(?:\d[ \t-]?){6,}\d|^[^\s&,;)}\]<>"'\x60]+/.exec(s.slice(start))
        : /^(?:(?:bearer|basic|digest)\s+)?[^\s&,;)}\]<>"'\x60]+/i.exec(s.slice(start));
      end = start + (token?.[0].length ?? 0);
    }
    if (end <= start) continue;
    out += `${s.slice(offset, start)}${REDACTED}`;
    offset = pattern.lastIndex = end;
  }
  return out + s.slice(offset);
}

function scrub(s) {
  return scrubAssignments(s
    .replace(/\b(?:[A-Z]{5}\d{4}[A-Z]|[A-Z]{4}0[A-Z0-9]{6}|[2-9]\d{3}[ -]?\d{4}[ -]?\d{4})\b/g, REDACTED)
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY(?: BLOCK)?-----|$)/gi, REDACTED)
    .replace(queryCredentials, `$1${REDACTED}`))
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9+/_=.-]{8,}/gi, REDACTED)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@/gi, `${REDACTED}@`)
    .replace(/\b(?:eyJ[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:sk-(?:proj-|ant-|svcacct-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza|npm_|pypi-|hf_|gsk_|glpat-|sb_secret_|[sr]k_live_)[A-Za-z0-9_-]{8,})\b/g, REDACTED)
    .replace(/\b(?:[\da-f]{48,}|[a-z0-9+_/-]{80,}={0,2})\b/gi, REDACTED)
    .replace(/(?:\/private)?\/(?:Users|home)\/[^\s/\\)'"<>]+|[A-Z]:\\Users\\[^\s/\\)'"<>]+/gi, '~')
    .replace(/^\s*(?:\/\/|#)?\s*["']?(?:secret|password|token|api_key|private_key)["']?\s*[:=]\s*$/gim, REDACTED);
}

export function redactText(value) {
  if (typeof value !== 'string') return '';
  const normalized = value.normalize('NFKC').replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => ['\n', '\t', '\u200c', '\u200d'].includes(c) ? c : '');
  const preflight = normalized.replace(queryCredentials, `$1${REDACTED}`);
  const unpacked = unpack(preflight);
  const cleaned = scrub(unpacked);
  // Preserve Markdown entity escapes if analyzing a decoded form found nothing to redact.
  return unpacked === cleaned ? preflight : cleaned;
}
