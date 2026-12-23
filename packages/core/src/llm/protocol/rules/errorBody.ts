const MAX_ERROR_BODY_SUMMARY_CHARS = 300;
const SDK_NO_BODY_TEXT = 'status code (no body)';

export function htmlTitle(text: string): string {
  return /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1]?.trim() ?? '';
}

export function isMarkup(text: string): boolean {
  return text.trimStart().startsWith('<');
}

export function summarizeErrorBody(body: string): string {
  const text = (isMarkup(body) ? htmlTitle(body) : body).replaceAll(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > MAX_ERROR_BODY_SUMMARY_CHARS
    ? `${chars.slice(0, MAX_ERROR_BODY_SUMMARY_CHARS - 1).join('')}…`
    : text;
}

export function summarizeUnparsedErrorBody(sdkMessage: string): string {
  const body = sdkMessage.replace(/^\d+ /, '');
  return body === SDK_NO_BODY_TEXT ? '' : summarizeErrorBody(body);
}
