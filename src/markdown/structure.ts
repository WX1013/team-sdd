// Small structural reader for governed artifacts, not a general Markdown renderer.
export function visibleMarkdown(markdown: string): string {
  let fence: string | undefined;
  let inComment = false;
  let listIndent: number[] = [];
  return markdown.split(/\r?\n/).map((line) => {
    if (fence) {
      const closing = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      return '';
    }
    if (line.trim() && !inComment) {
      const indent = /^[ \t]*/.exec(line)![0].replaceAll('\t', '    ').length;
      listIndent = listIndent.filter((level) => level <= indent);
      const relativeIndent = indent - (listIndent.at(-1) ?? 0);
      const opening = relativeIndent < 4 ? /^\s*(`{3,}|~{3,})/.exec(line)?.[1] : undefined;
      if (opening) {
        fence = opening;
        return '';
      }
      if (relativeIndent >= 4) return '';
      const marker = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(line.trimStart())?.[0];
      if (marker && !/^[-*+]\s*<!--/.test(line.trimStart())) listIndent.push(indent + marker.length);
      // Only structural consumers see list indentation normalized; nested list items remain evidence.
      if (indent >= 4 && relativeIndent < 4 && !/^#{1,6}[ \t]/.test(line.trimStart())) line = line.trimStart();
    }
    let visible = '';
    let offset = 0;
    while (offset < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', offset);
        if (end === -1) break;
        inComment = false;
        offset = end + 3;
      } else {
        const start = line.indexOf('<!--', offset);
        if (start === -1) {
          visible += line.slice(offset);
          break;
        }
        visible += line.slice(offset, start);
        inComment = true;
        offset = start + 4;
      }
    }
    return visible;
  }).join('\n');
}

export function markdownSections(markdown: string, matchTitle: (title: string) => boolean, level = 2): { title: string; body: string }[] {
  const headings = [...markdown.matchAll(/^ {0,3}(#{1,6})[ \t]+(.+)$/gm)]
    .filter((match) => match[1]!.length <= level);
  return headings.flatMap((match, index) => {
    const title = match[2]!.trim().replace(/[ \t]+#+$/, '');
    if (match[1]!.length !== level || !matchTitle(title)) return [];
    const start = match.index! + match[0].length;
    return [{ title, body: markdown.slice(start, headings[index + 1]?.index ?? markdown.length) }];
  });
}
