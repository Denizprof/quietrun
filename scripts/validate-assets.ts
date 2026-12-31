import { readdir, readFile } from 'node:fs/promises';

/** Checks that the SVG files are well-formed, self-contained and free of scripts. */
const directory = new URL('../docs/', import.meta.url);

function check(svg: string): string[] {
  const problems: string[] = [];
  const open: string[] = [];
  const markup = svg.replace(/<!--[\s\S]*?-->|<\?xml[^>]*\?>/g, '');
  for (const [token] of markup.matchAll(/<[^>]*>/g)) {
    const tag = /^<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>$/.exec(token);
    if (!tag) problems.push(`malformed tag: ${token.slice(0, 80)}`);
    else if (tag[1] === '/') {
      const expected = open.pop();
      if (expected !== tag[2])
        problems.push(`</${tag[2] ?? ''}> closes <${expected ?? 'nothing'}>`);
    } else if (tag[4] !== '/') open.push(tag[2] ?? '');
  }
  if (open.length > 0) problems.push(`unclosed: ${open.join(', ')}`);
  const text = markup.replace(/<[^>]*>/g, '');
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(text)) problems.push('unescaped "&"');
  if (!/^\s*<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(markup)) {
    problems.push('must start with <svg> and declare the SVG namespace');
  }
  if (!/<svg [^>]*viewBox="[\d. -]+"/.test(markup)) problems.push('has no viewBox');
  if (!markup.includes('<title>')) problems.push('has no <title> for screen readers');
  if (/<script|<foreignObject|\son\w+=/i.test(markup)) problems.push('contains active content');
  if (/(?:href|src)="(?!#)|url\((?!#)|@import/i.test(markup))
    problems.push('loads something external');
  return problems;
}

const files = (await readdir(directory)).filter((name) => name.endsWith('.svg'));
if (files.length === 0) throw new Error('No SVG files found');
for (const name of files) {
  const problems = check(await readFile(new URL(name, directory), 'utf8'));
  console.log(problems.length === 0 ? `valid    docs/${name}` : `INVALID  docs/${name}`);
  for (const problem of problems) console.log(`         - ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
}
