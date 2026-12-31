export type LineClass = 'blank' | 'progress' | 'status' | 'content';

/** Lines matching this are never treated as noise, whatever else they look like. */
const IMPORTANT =
  /\b(?:error|err!|fail(?:ed|ure|s|ing)?|fatal|panic|exception|traceback|warn(?:ing)?|denied|refused|cannot|can't|unable|undefined|unresolved|missing|not found|killed|aborted|timed? ?out)\b/i;
/** The subset that marks a place in the output worth quoting with its surroundings. */
const FAILURE =
  /\b(?:error|err!|failed|failure|fatal|panic|exception|traceback|denied|refused|unable to|segmentation fault|killed)\b/i;
const HARMLESS_COUNT =
  /\b(?:0|no) (?:errors?|failed|failures?|warnings?)\b|\b(?:errors?|failed|failures?)[:=] ?0\b/i;

const BAR = /[█▉▊▋▌▍▎▏▓▒░━╸■□⣿]{3,}|\[[#=>.\s-]{4,}\]|[#=]{5,}>?/;
const PERCENT = /(?:^|\s|\[|\()\s*\d{1,3}(?:\.\d+)?\s?%/;
const TRANSFER =
  /^\s*(?:Downloading|Downloaded|Fetching|Fetched|Receiving objects|Resolving deltas|Counting objects|Compressing objects|Unpacking|Extracting|Pulling|Uploading|Progress:|Installing collected|npm http)\b/;
const SPINNER = /^\s*[\u2801-\u28ff]\s/;
const STATUS =
  /^\s*(?:(?:Compiling|Checking|Fresh|Building|Collecting|Obtaining|Preparing|Selecting previously|Setting up|Processing triggers|Requirement already satisfied:|Using cached|Resolving|Linking|Get:\d+|Hit:\d+|Ign:\d+)\s|(?:CC|CXX|LD|AR|AS|GEN|INSTALL)\s+\S+$|\[\s*\d+\/\d+\]\s|\[\s*\d{1,3}%\]\s)/;

export function classifyLine(text: string): LineClass {
  if (text.trim() === '') return 'blank';
  if (SPINNER.test(text)) return IMPORTANT.test(text) ? 'content' : 'progress';
  if (TRANSFER.test(text) || (PERCENT.test(text) && BAR.test(text))) {
    return IMPORTANT.test(text) ? 'content' : 'progress';
  }
  if (STATUS.test(text)) return IMPORTANT.test(text) ? 'content' : 'status';
  return 'content';
}

export function looksLikeFailure(text: string): boolean {
  return FAILURE.test(text) && !HARMLESS_COUNT.test(text);
}
