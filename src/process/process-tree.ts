import { execFile } from 'node:child_process';

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (_error, stdout) => {
      resolve(stdout);
    });
  });
}

/** Descendants of `root`, deepest first, from `pid ppid` lines as printed by ps. */
export function findDescendants(root: number, table: string): number[] {
  const children = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const parent = Number(match[2]);
    const siblings = children.get(parent);
    if (siblings) siblings.push(Number(match[1]));
    else children.set(parent, [Number(match[1])]);
  }
  const ordered: number[] = [];
  const seen = new Set([root]);
  let level = [root];
  while (level.length > 0) {
    const next = level.flatMap((pid) => children.get(pid) ?? []).filter((pid) => !seen.has(pid));
    next.forEach((pid) => seen.add(pid));
    ordered.unshift(...next);
    level = next;
  }
  return ordered;
}

function signalQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // The process has already exited.
  }
}

/**
 * Signals a process together with its descendants. Windows has no graceful equivalent
 * for console programs, so there the tree is always terminated forcefully.
 */
export async function signalTree(pid: number, signal: NodeJS.Signals): Promise<void> {
  if (process.platform === 'win32') {
    await run('taskkill', ['/pid', String(pid), '/T', '/F']);
    return;
  }
  const descendants = findDescendants(pid, await run('ps', ['-A', '-o', 'pid=,ppid=']));
  signalQuietly(pid, signal);
  for (const descendant of descendants) signalQuietly(descendant, signal);
}
