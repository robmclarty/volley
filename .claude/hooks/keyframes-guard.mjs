// Asks before a Bash command that names keyframes.md, or that would get around
// the pre-commit gate guarding it (.githooks/pre-commit).
//
// Claude Code's Edit(...) permission rules only see its file tools, so a shell
// write (`sed -i`, `>`, `cp`, a `python -c`) reached keyframes.md unasked. This
// closes that for any command that names the file. A command that reaches it
// without naming it (a glob, a variable, a script) still gets through here, and
// the pre-commit gate is what stops that change from landing.
//
// A command that is plainly read-only (cat, grep, git log, ...) passes without
// asking: AGENTS.md tells every agent to read keyframes.md, and asking on each
// read buried the asks that matter. "Plainly" is strict: anything the check
// can't parse as a read (quoting it can't follow, a redirect, a substitution,
// a command not on the list) falls back to asking.
//
// It asks rather than denies: a person can still approve the edit, which is
// what AGENTS.md's "unless a person asks you to" means.
//
// On by default. For an attended session, set KEYFRAMES_GUARD=off in Claude
// Code's environment: `"env": { "KEYFRAMES_GUARD": "off" }` in the gitignored
// .claude/settings.local.json (works from the CLI and from an ACP client like
// Zed), or `KEYFRAMES_GUARD=off claude` for one CLI session. The pre-commit
// gate still holds either way. The hook reads Claude Code's own environment,
// so an `export` inside a Bash command can't switch it off.
//
// Claude Code lets a command through when a hook crashes, so a payload this
// can't read asks instead of passing silently.
import { readFileSync } from 'node:fs';

if (process.env.KEYFRAMES_GUARD === 'off') process.exit(0);

function ask(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `keyframes.md guard: ${reason}`,
      },
    }),
  );
}

const CHECKS = [
  { pattern: /keyframes\.md/, reason: 'it names keyframes.md' },
  {
    pattern: /\bgit\b[^|;&]*\bcommit\b[^|;&]*(--no-verify|\s-[A-Za-z]*n)/,
    reason: 'it skips the pre-commit gate that guards keyframes.md',
  },
  {
    pattern: /core\.hooksPath|\.githooks/,
    reason: 'it touches the git hooks that guard keyframes.md',
  },
  {
    pattern: /\.claude\/(settings|hooks)/,
    reason: 'it touches the Claude Code settings that guard keyframes.md',
  },
];

// Commands that only read. Each entry returns true when a segment (already
// known to start with that command) stays read-only.
const READERS = {
  cat: () => true,
  head: () => true,
  tail: () => true,
  wc: () => true,
  ls: () => true,
  cd: () => true,
  pwd: () => true,
  grep: () => true,
  egrep: () => true,
  fgrep: () => true,
  diff: () => true,
  // rg --pre runs a program on each file.
  rg: (segment) => !/(^|\s)--pre(\s|=|$)/.test(segment),
  // Only line printing: sed's w/e commands write files and run programs.
  sed: (segment) => /^sed\s+-n\s+(['"]?)\d+(,\d+)?p\1(\s|$)/.test(segment),
  find: (segment) => !/(^|\s)-(exec|execdir|ok|okdir|delete|fprint\w*|fls)(\s|$)/.test(segment),
  git: (segment) =>
    /^git\s+(-C\s+\S+\s+)?(log|show|diff|grep|status|blame)(\s|$)/.test(segment) &&
    !/(^|\s)--(output|ext-diff)(\s|=|$)/.test(segment),
};

// Splits a command into its pipeline/list segments, following quotes. Returns
// null when the command does anything this check won't vouch for.
function splitSegments(command) {
  if (/`|\$\(|<\(|>\(|<</.test(command)) return null;
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"') {
        current += char + (command[i + 1] ?? '');
        i += 1;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
    } else if (char === '\\') {
      current += char + (command[i + 1] ?? '');
      i += 1;
    } else if ('|;&\n'.includes(char)) {
      segments.push(current);
      current = '';
    } else if (char === '>') {
      // Only discarding output or merging streams is allowed.
      const rest = command.slice(i);
      const allowed = rest.match(/^>\s*\/dev\/null|^>&[12]/);
      if (!allowed) return null;
      // Drop a leading fd digit (the "2" of 2>/dev/null) from the segment.
      current = current.replace(/\d$/, '');
      i += allowed[0].length - 1;
    } else if ('(){}'.includes(char)) {
      return null;
    } else {
      current += char;
    }
  }
  if (quote) return null;
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
}

function isReadOnly(command) {
  const segments = splitSegments(command);
  if (!segments || segments.length === 0) return false;
  return segments.every((segment) => {
    const name = segment.split(/\s+/)[0];
    const reader = Object.hasOwn(READERS, name) ? READERS[name] : null;
    return reader !== null && reader(segment);
  });
}

let command;
try {
  const payload = JSON.parse(readFileSync(0, 'utf8'));
  command = String(payload?.tool_input?.command ?? '');
} catch {
  ask("it couldn't read the command to check it");
  process.exit(0);
}
const reasons = CHECKS.filter((check) => check.pattern.test(command)).map((check) => check.reason);

if (reasons.length > 0 && !isReadOnly(command)) ask(reasons.join('; '));
